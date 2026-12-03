/**
 * Winch —— vLLM-Ascend 部署助手（DSH bundle 的 Host 半）。
 *
 * 当前里程碑：M0。已注册三个面：
 *   - `machine` 工具：agent 登记 / 列出 / 移除机器；
 *   - `winch_doctor` 工具：自检插件与依赖服务；
 *   - `GET|POST /winch/api/machines`：设置页 UI 用的同源路由。
 *
 * 工具与路由共用 `host/machines-ops.js` 里的同一套操作，避免两套逻辑漂移。
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assessDisk,
  buildImagePresenceCommand,
  buildPullCommand,
  buildWeightCommand,
  buildWeightSizeCommand,
  deriveImage,
  parseBytes,
  parseImageSize,
  parsePullProgress,
} from './host/assets.js'
import { readBody, createMachinesApi } from './host/api.js'
import { ASSET_PARAMETERS, createDeployments, DEPLOYMENT_PATH, deploymentApi, sessionId } from './host/deployment.js'
import { parseDocument } from './host/docs.js'
import { extractBlockText, renderBlocks, searchSections, selectBlocks } from './host/docs-search.js'
import { DocUnavailableError, KNOWN_DOCS, createDocSource, resolveDocFile } from './host/docs-source.js'
import { createSshExecutor, shellQuote, verifySshLogin } from './host/executor.js'
import { parseAddInput, renderTable } from './host/machines.js'
import { createMachineOps, withAddConnectionCheck } from './host/machines-ops.js'
import { createBashSyntaxChecker, renderPlan, validatePlan } from './host/plan.js'
import { assessConsistency, assessMachine, buildImageIdCommand, buildPathCommand, buildPeerCommand, buildPortCommand, gate as preflightGate, normalizePort, parseImageId, parsePortState } from './host/preflight.js'
import { panelHealth, parseDf, renderFindings, runProbe, summarize } from './host/probe.js'
import { createState, readSecret, saveHealth } from './host/state.js'

/** 插件标识，与 package.json 的 name 保持一致。 */
const PLUGIN = '@local/winch'

/** 与 package.json 的 version 保持一致；自检输出里用它判断加载的是哪一份。 */
const VERSION = '0.9.0'

/** 部署引导 skill 的名字（kebab-case，与 actionCards 无关）。 */
const SKILL_NAME = 'winch-deploy'
/** 正文放包内文件：改话术不用改代码，加载时现读。 */
const SKILL_FILE = new URL('./skills/winch/SKILL.md', import.meta.url)
/** 目录条目与加载结果共用的元数据；description/whenToUse 是模型可见的路由面。 */
const SKILL_SUMMARY = {
  name: SKILL_NAME,
  description: '把裸机变成 vLLM-Ascend 推理服务的引导流程：五个输入怎么收、方案怎么确认、失败怎么说。',
  whenToUse: '用户表达部署/拉起/起模型服务的意图，或部署中询问状态、报错与下一步时。',
  invocation: { modelInvocable: true, userInvocable: false },
  source: 'bundled',
  provider: 'winch',
}

/**
 * 注册部署引导 skill。skills 服务缺失时静默跳过（winch_doctor 会如实报告）。
 * provider 形态照抄官方 dsh-skill-badge：一个候选、按需读文件、无失效通知。
 * @param {object} ctx 插件上下文。
 * @returns {() => void} 注销函数。
 */
export function registerWinchSkill(ctx) {
  const facility = ctx.get('skills')
  if (facility === undefined || typeof facility.registerProvider !== 'function') return () => {}
  return facility.registerProvider(() => ({
    name: 'winch',
    async list() {
      return [{ ...SKILL_SUMMARY, path: fileURLToPath(SKILL_FILE), rank: 600, locator: null }]
    },
    async get(candidate) {
      if (candidate.name !== SKILL_NAME) return undefined
      try {
        const content = await readFile(SKILL_FILE, 'utf8')
        return { ...SKILL_SUMMARY, path: candidate.path, content }
      } catch {
        return undefined
      }
    },
  }))
}

/**
 * 用本机 `bash -n` 做语法检查：先把脚本写到临时文件再检查，避免 stdin 竞态。
 * `execFile` 的 ENOENT 走 callback，所以把 `code` 一并交出去，由检查器判定"没有 bash"。
 * Windows 上通常没有 bash，此时结果会标成 skipped 而不是失败。
 */
async function bashSyntaxRunner(code) {
  const dir = await mkdtemp(join(tmpdir(), 'winch-syntax-'))
  const file = join(dir, 'check.sh')
  try {
    await writeFile(file, code, 'utf8')
    return await new Promise((resolve) => {
      execFile('bash', ['-n', file], { timeout: 5_000 }, (error, _stdout, stderr) => {
        resolve({
          ok: error === null,
          code: error?.code,
          stderr: stderr ?? '',
          message: error?.message ?? '',
        })
      })
    })
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 设置页 UI 使用的同源路由。 */
export const API_PATH = '/winch/api/machines'

/** `machine` 与路由都依赖存储与凭据；资产准备需要 `jobs` 跑后台任务。 */
export const inject = ['tools', 'storageDomain', 'credentials', 'webServer', 'jobs', 'connection']

/** 自检要探测的可选服务。缺失不算错误，只是对应能力暂不可用。 */
const OPTIONAL_SERVICES = [
  { name: 'storageDomain', purpose: '部署记录、机器清单、资产的持久化' },
  { name: 'credentials', purpose: 'SSH 密码与私钥的存储' },
  { name: 'jobs', purpose: '镜像/权重下载与服务启动等长任务' },
  { name: 'skills', purpose: '随插件安装的部署 skill' },
  { name: 'subprocess', purpose: '本地进程（当前不使用）' },
]

const DOCTOR_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    version: { type: 'string' },
    bundle: { type: 'string' },
    capabilities: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          present: { type: 'boolean' },
          purpose: { type: 'string' },
        },
        required: ['name', 'present', 'purpose'],
      },
    },
    // 界面自查：客户端半是否已被 Host 收进模块图。
    uiRegistered: { type: 'boolean' },
    uiNote: { type: 'string' },
  },
  required: ['version', 'bundle', 'capabilities', 'uiRegistered', 'uiNote'],
}

/** `machine` 的对外机器视图。刻意不含任何密钥字段。 */
const MACHINE_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    host: { type: 'string' },
    user: { type: 'string' },
    port: { type: 'number' },
    label: { type: 'string' },
    authMethod: { type: 'string' },
    addedAt: { type: 'number' },
    health: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string' },
        summary: { type: 'string' },
        at: { type: 'number' },
      },
      required: ['status', 'summary', 'at'],
    },
  },
  required: ['id', 'host', 'user', 'port', 'label', 'authMethod', 'addedAt'],
}


const MACHINE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string' },
    message: { type: 'string' },
    machines: { type: 'array', items: MACHINE_VIEW },
    connect: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        detail: { type: 'string' },
        hint: { type: 'string' },
      },
      required: ['ok', 'detail', 'hint'],
    },
  },
  required: ['action', 'message'],
}

/** 体检结论的对外形状。 */
const PROBE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    target: { type: 'string' },
    verdict: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          status: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['id', 'label', 'status', 'detail'],
      },
    },
  },
  required: ['id', 'target', 'verdict', 'findings'],
}

/** 自检结果渲染成模型可见的 Markdown 表。 */
function renderDoctor(_args, value) {
  const rows = value.capabilities
    .map((capability) => `| ${capability.name} | ${capability.present ? '✅' : '❌'} | ${capability.purpose} |`)
    .join('\n')
  const missing = value.capabilities.filter((capability) => !capability.present).map((capability) => capability.name)
  const footer = missing.length === 0
    ? '依赖服务齐全，可以继续后续里程碑。'
    : `缺少服务：${missing.join('、')}。对应能力在补齐前不可用。`
  return [{
    type: 'text',
    text: [
      `Winch ${value.version} 自检`,
      '',
      '| 服务 | 状态 | 用途 |',
      '|---|---|---|',
      rows,
      '',
      footer,
      `界面：${value.uiRegistered ? '✅ 已注册' : '❌ 未注册'} — ${value.uiNote}`,
      `bundle: ${value.bundle}`,
    ].join('\n'),
  }]
}

/** `machine` 结果渲染：一句话结论，列出时附机器表。 */
function renderMachine(_args, value) {
  const parts = [value.message]
  if (value.connect !== undefined) {
    parts.push('', value.connect.ok ? `✅ ${value.connect.detail}` : `⚠️ ${value.connect.detail}`)
    if (value.connect.hint.length > 0) parts.push(`   自己先验一次：\`${value.connect.hint}\``)
  }
  if (value.machines !== undefined) {
    parts.push('', renderTable(value.machines))
  }
  return [{ type: 'text', text: parts.join('\n') }]
}

/**
 * 登记后的连接验证适配：从 add 输入里取已校验过的认证信息，只连一次。
 * 输入此时已通过 ops.add 的校验，所以这里的解析不会再抛。
 */
async function verifyMachineLogin(input) {
  const { record, secret } = parseAddInput(input, Date.now())
  return verifySshLogin({ host: record.host, port: record.port, user: record.user, auth: secret })
}

/** 检索结果的对外形状。status 区分"匹配到""没这一节""拉不到文档"三种情况。 */
const SEARCH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string' },
    model: { type: 'string' },
    hardware: { type: 'string' },
    source: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file: { type: 'string' },
        title: { type: 'string' },
        tag: { type: 'string' },
        sha256: { type: 'string' },
        stale: { type: 'boolean' },
      },
      required: ['file', 'title', 'tag', 'sha256', 'stale'],
    },
    note: { type: 'string' },
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sectionId: { type: 'string' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          tab: { type: 'string' },
          blockCount: { type: 'number' },
          kind: { type: 'string' },
          scripts: { type: 'array', items: { type: 'string' } },
          blockIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['sectionId', 'title', 'subtitle', 'tab', 'blockCount', 'kind', 'scripts', 'blockIds'],
      },
    },
  },
  required: ['status', 'model', 'note', 'candidates'],
}

/** 取原文的对外形状。 */
const SECTION_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string' },
    blocks: { type: 'number' },
    truncated: { type: 'boolean' },
    text: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['status', 'blocks', 'truncated', 'text', 'note'],
}

/** 检索结果渲染：状态 + 候选表 + 结论。块 id 必须显式列出，否则下一步取不到原文。 */
function renderSearch(_args, value) {
  const head = value.source === undefined
    ? `文档：${value.model}（未取到）`
    : `文档：${value.source.file}${value.source.title ? `《${value.source.title}》` : ''} @ ${value.source.tag}（sha ${value.source.sha256}${value.source.stale ? '，缓存副本' : ''}）`
  const status = {
    ok: `状态：匹配到 ${value.candidates.length} 个候选`,
    'no-match': '状态：文档里没有精确匹配',
    unavailable: '状态：无法检索',
    'unknown-model': '状态：未收录该模型',
  }[value.status] ?? `状态：${value.status}`
  const rows = value.candidates.map((candidate) => {
    const ids = candidate.blockIds.length <= 3
      ? candidate.blockIds.join(' ')
      : `${candidate.blockIds.slice(0, 3).join(' ')} …（共 ${candidate.blockIds.length} 个）`
    return `| ${candidate.sectionId} | ${candidate.title} | ${candidate.tab || '—'} | ${candidate.blockCount} | ${candidate.kind === 'script' ? '脚本' : candidate.kind === 'mixed' ? '混合' : '命令'} | ${ids || '—'} |`
  })
  const table = value.candidates.length === 0
    ? ''
    : ['', '| 节 | 标题 | 硬件 | 块数 | 形态 | block id |', '|---|---|---|---|---|---|', ...rows].join('\n')
  return [{ type: 'text', text: [head, status, value.note, table].filter((part) => part.length > 0).join('\n') }]
}

/** 方案渲染的对外形状。 */
const PLAN_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string' },
    errors: { type: 'array', items: { type: 'string' } },
    warnings: { type: 'array', items: { type: 'string' } },
    missing: { type: 'array', items: { type: 'string' } },
    unusedBindings: { type: 'array', items: { type: 'string' } },
    syntax: { type: 'string' },
    syntaxDetail: { type: 'string' },
    source: { type: 'string' },
    scripts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          tab: { type: 'string' },
          lang: { type: 'string' },
          changed: { type: 'number' },
          code: { type: 'string' },
        },
        required: ['id', 'tab', 'lang', 'changed', 'code'],
      },
    },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          blockId: { type: 'string' },
          line: { type: 'number' },
          before: { type: 'string' },
          after: { type: 'string' },
        },
        required: ['blockId', 'line', 'before', 'after'],
      },
    },
  },
  required: ['status', 'errors', 'warnings', 'missing', 'unusedBindings', 'syntax', 'syntaxDetail', 'source', 'scripts', 'changes'],
}

/** 渲染方案：脚本正文 + 改动清单 + 校验结论。 */
function renderPlanOutput(_args, value) {
  const statusLine = {
    ok: '状态：可执行（占位符已全部绑定）',
    invalid: '状态：不可执行（见下面的错误）',
  }[value.status] ?? `状态：${value.status}`
  const parts = [`来源：${value.source}`, statusLine]

  if (value.errors.length > 0) parts.push(`❌ ${value.errors.join('\n❌ ')}`)
  if (value.warnings.length > 0) parts.push(`⚠️ ${value.warnings.join('\n⚠️ ')}`)
  parts.push(`语法检查：${{ ok: '通过', skipped: '跳过', failed: '失败' }[value.syntax] ?? value.syntax}${value.syntaxDetail ? `（${value.syntaxDetail}）` : ''}`)

  for (const script of value.scripts) {
    parts.push(`\n### ${script.id}${script.tab ? ` · ${script.tab}` : ''}（${script.lang || 'text'}，改动 ${script.changed} 行）\n\`\`\`${script.lang || ''}\n${script.code}\n\`\`\``)
  }

  if (value.changes.length > 0) {
    parts.push([
      '',
      '改动（只有这些行，其余与原文一致）：',
      '| 块 | 行 | 原文 | 渲染后 |',
      '|---|---|---|---|',
      ...value.changes.map((change) => `| ${change.blockId} | ${change.line} | ${change.before.trim()} | ${change.after.trim()} |`),
    ].join('\n'))
  }
  return [{ type: 'text', text: parts.join('\n') }]
}

/** 资产准备工具的对外形状：立即返回 job id，进度看后台任务。 */
const ASSETS_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    job_id: { type: 'string' },
    kind: { type: 'string' },
    message: { type: 'string' },
    image: { type: 'string' },
    machines: { type: 'array', items: { type: 'string' } },
  },
  required: ['job_id', 'kind', 'message', 'machines'],
}

/** 预检的对外形状。 */
const PREFLIGHT_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ready: { type: 'boolean' },
    verdict: { type: 'string' },
    image: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          status: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['id', 'label', 'status', 'detail'],
      },
    },
  },
  required: ['ready', 'verdict', 'image', 'findings'],
}

/**
 * 注册插件的能力。
 * @param {object} ctx 插件上下文的服务视图。
 */
export function apply(ctx) {
  const state = createState(ctx)
  // 登记即验连：工具与设置页共用同一层包装；验证失败不回滚登记，verify:false 可跳过。
  const ops = withAddConnectionCheck(createMachineOps(ctx, state), verifyMachineLogin)
  ctx.effect(() => () => { void state.close() })

  // 部署引导 skill：对话流程的"怎么问、怎么确认、失败怎么说"，正文在 skills/winch/SKILL.md。
  ctx.effect(() => registerWinchSkill(ctx))

  // 设置页的数据通道：同源 HTTP 路由。UI 不经过会话，也不需要 Typert 代码生成。
  const api = createMachinesApi(ops)
  const deployments = createDeployments()
  function registerApi(path, handle) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (path === DEPLOYMENT_PATH) {
          const connection = ctx.get('connection')
          const admission = connection?.admit(req)
          if (!admission?.peer || admission.peer.id !== connection.browserPeer?.id) {
            res.statusCode = admission?.rejection ?? (connection ? 403 : 503)
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.setHeader('cache-control', 'no-store')
            res.end(JSON.stringify({ error: '需要当前 DSH 页面已认证的浏览器会话' }))
            return
          }
        }
        let body = ''
        if (req.method === 'POST') {
          try {
            body = await readBody(req)
          } catch (error) {
            res.statusCode = 413
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
            return
          }
        }
        const result = await handle({ method: req.method, headers: req.headers, url: req.url, body })
        res.statusCode = result.status
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(JSON.stringify(result.json))
      },
    }))

  }
  registerApi(API_PATH, api)
  registerApi(DEPLOYMENT_PATH, request => deploymentApi(deployments, request))

  ctx.tools.register({
    name: 'winch_doctor',
    description:
      '检查 Winch 在当前 profile 中的就绪状态：插件版本、bundle 位置、后续能力所依赖的 DSH 服务是否可用。排障或首次使用时先调用它。',
    parameters: { type: 'object', properties: {} },
    output: { schema: DOCTOR_OUTPUT, render: renderDoctor },
    async execute() {
      const capabilities = OPTIONAL_SERVICES.map((service) => ({
        name: service.name,
        present: ctx.get(service.name) !== undefined,
        purpose: service.purpose,
      }))
      // 直接问 Host 的客户端模块图：界面到底注册上没有，不靠猜。
      let uiRegistered = false
      let uiNote = '当前 profile 没有 clientModules 服务'
      try {
        const graph = ctx.get('clientModules')?.graph?.()
        const serialized = graph === undefined ? '' : JSON.stringify(graph)
        uiRegistered = serialized.includes('@local/winch')
        uiNote = graph === undefined
          ? '读不到模块图'
          : uiRegistered
            ? `客户端半已在模块图中（${graph.entries?.length ?? 0} 个条目）`
            : '客户端半不在模块图里：检查 dsh.client 声明与 client.js 是否可加载'
      } catch (error) {
        uiNote = `读取模块图失败：${error instanceof Error ? error.message : String(error)}`
      }
      return { version: VERSION, bundle: import.meta.url, capabilities, uiRegistered, uiNote }
    },
  })

  ctx.tools.register({
    name: 'machine',
    description:
      '登记、列出或移除部署目标机器。登记后立即验证 SSH 连通与认证，结论附在返回里；验证失败不回滚登记，重新登记一次即可覆盖凭据。机器持久保存在当前 profile，重启 DSH 不丢。密码或私钥只写入凭据存储，不会出现在任何返回值里。与设置页的 Winch 机器管理页共享同一份数据。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'list', 'drop'],
          description: 'add 登记或更新一台机器；list 列出全部；drop 移除一台及其凭据。',
        },
        id: {
          type: 'string',
          description: 'add 与 drop 用。省略时由 host 与 port 推导（形如 m-10-0-0-5-22），重复登记同一台机器会覆盖。',
        },
        host: { type: 'string', description: 'add 必填。IP 或主机名，不接受空串与以连字符开头的值。' },
        user: { type: 'string', description: 'add 必填。SSH 登录用户，例如 root。' },
        port: { type: 'number', description: 'add 可选。SSH 端口，默认 22。' },
        label: { type: 'string', description: 'add 可选。人类可读的备注，例如「A3 节点1」。' },
        password: { type: 'string', description: 'add 可选。与 privateKey 二选一，且必须提供一个。' },
        privateKey: {
          type: 'string',
          description: 'add 可选。OpenSSH 私钥全文，含 BEGIN/END 行。与 password 二选一。',
        },
        verify: {
          type: 'boolean',
          description: '默认 true：登记后立即验证 SSH 连通与认证。目标机器暂时不可达时可传 false 先登记、稍后用 machine_probe 补验。',
        },
      },
      required: ['action'],
    },
    output: { schema: MACHINE_OUTPUT, render: renderMachine },
    async execute(args) {
      if (args.action === 'list') {
        const machines = await ops.list()
        return {
          action: 'list',
          message: machines.length === 0 ? '还没有登记机器。' : `共 ${machines.length} 台。`,
          machines,
        }
      }
      if (args.action === 'add') {
        const { created, machine, connect } = await ops.add(args)
        return {
          action: 'add',
          message: `${created ? '已登记' : '已更新'} ${machine.user}@${machine.host}:${machine.port}（id: ${machine.id}）。`,
          ...(connect === undefined ? {} : { connect }),
        }
      }
      if (args.action === 'drop') {
        if (args.id === undefined) throw new Error('drop 需要 id')
        const { existed, id } = await ops.drop(args.id)
        return {
          action: 'drop',
          message: existed ? `已移除 ${id} 及其凭据。` : `${id} 不在清单里，无需移除。`,
        }
      }
      throw new Error(`不支持的 action: ${String(args.action)}`)
    },
  })

  ctx.tools.register({
    name: 'machine_probe',
    description:
      '对一个已登记的机器做环境体检：系统内核、NPU 可见性、Docker 与 Ascend 运行时、存储路径可写性与剩余空间、出网。红项（❌）表示不能继续部署。只读，不修改目标机器。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '机器 id，先用 machine list 查。' },
        storage_path: {
          type: 'string',
          description: '要检查的权重存储路径，默认 /。共享盘模式下应是挂载后的路径。',
        },
        min_avail_gb: {
          type: 'number',
          description: '剩余空间下限（GB），低于它判红项。默认 100。',
        },
      },
      required: ['id'],
    },
    output: {
      schema: PROBE_OUTPUT,
      render: (_args, value) => {
        // renderFindings 会重算结论，所以摘要提示要单独补回来。
        const note = String(value.verdict ?? '').split(' · ').slice(1).join(' · ')
        const body = renderFindings(value.target, value.findings)
        return [{ type: 'text', text: note.length > 0 ? `${body}\n\n${note}` : body }]
      },
    },
    async execute(args) {
      if (args.id === undefined) throw new Error('需要 id')
      const machine = await ops.get(args.id)
      if (machine === undefined) {
        throw new Error(`没有 id 为 ${args.id} 的机器，先用 machine list 看清单`)
      }
      const secret = await readSecret(ctx, machine.id)
      if (secret === undefined) {
        throw new Error(`${machine.id} 没有可用凭据，请用 machine add 重新登记一次`)
      }

      const executor = await createSshExecutor({
        host: machine.host,
        port: machine.port,
        user: machine.user,
        auth: secret,
      })
      try {
        const findings = await runProbe(executor, {
          storagePath: args.storage_path,
          minAvailGb: args.min_avail_gb,
        })
        // 落一份摘要：面板与机器列表靠它显示"最近一次体检"。
        // 写失败不能影响体检本身的结论，但必须让人看见——否则面板会一直显示"未体检"。
        let healthNote = ''
        try {
          const health = panelHealth(findings)
          await saveHealth(state, { machineId: machine.id, status: health.status, summary: health.summary })
          healthNote = `已记录体检摘要（${health.status}）`
        } catch (error) {
          healthNote = `摘要未写入：${error instanceof Error ? error.message : String(error)}`
          ctx.logger?.warn?.(`[${PLUGIN}] ${healthNote}`)
        }
        return {
          id: machine.id,
          target: `${machine.user}@${machine.host}:${machine.port}`,
          verdict: `${summarize(findings).verdict} · ${healthNote}`,
          findings,
        }
      } finally {
        await executor.dispose().catch(() => {})
      }
    },
  })

  ctx.tools.register({
    name: 'docs_search',
    description:
      '在 vLLM-Ascend 社区部署文档里，按「模型 + 拓扑 + 台数 + 硬件」查候选章节。返回候选节、可用 block id、脚本清单与形态（命令/脚本）。文档里没有精确匹配时返回最接近的两个选项——此时不要把候选拼成一份"看起来像"的方案，交给用户选。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: { type: 'string', description: '模型名，例如 GLM-5.3、GLM-5.2、DeepSeek-V3.2。' },
        topology: {
          type: 'string',
          description: '部署方式：single（单机）、multi（多机/PP）、pd（Prefill-Decode 分离）、memcache（KV 缓存池）。',
        },
        nodes: { type: 'number', description: '机器台数；1 表示单机，大于 1 表示多机。' },
        hardware: { type: 'string', description: '硬件型号，例如 A3、950DT、A2，或文档里的 tab 名。' },
        tag: { type: 'string', description: '文档版本（git tag 或分支），默认 main。' },
      },
      required: ['model'],
    },
    output: { schema: SEARCH_OUTPUT, render: renderSearch },
    async execute(args) {
      const model = String(args.model ?? '').trim()
      if (model.length === 0) throw new Error('需要 model')
      const file = resolveDocFile(model)
      if (file === undefined) {
        return {
          status: 'unknown-model',
          model,
          note: `还没有收录「${model}」的部署文档。已收录：${[...new Set(KNOWN_DOCS.map((entry) => entry.file))].join('、')}。不要凭空编造方案。`,
          candidates: [],
        }
      }
      try {
        const source = createDocSource({ tag: args.tag })
        const doc = await source.load(file)
        const index = parseDocument(doc.text, { file, tag: doc.tag })
        const result = searchSections(index, {
          topology: args.topology,
          nodes: args.nodes,
          hardware: args.hardware,
        })
        return {
          status: result.matched ? 'ok' : 'no-match',
          model,
          hardware: result.hardware ?? '',
          source: {
            file,
            // 一份文档可能覆盖多个模型（GLM5.2.md 同时讲 5.2 与 5.3），把标题带出来省得误会。
            title: index.sections.find((section) => section.level === 1)?.title ?? '',
            tag: doc.tag,
            sha256: doc.sha256.slice(0, 12),
            stale: doc.stale,
          },
          note: result.note,
          candidates: result.candidates.map((candidate) => ({
            sectionId: candidate.sectionId,
            title: candidate.title,
            subtitle: candidate.subtitle,
            tab: candidate.tab,
            blockCount: candidate.blockCount,
            kind: candidate.kind,
            scripts: candidate.scripts,
            blockIds: candidate.blockIds,
          })),
        }
      } catch (error) {
        if (error instanceof DocUnavailableError) {
          return {
            status: 'unavailable',
            model,
            note: `无法检索：${error.message}。这不代表文档里没有这个组合——请先解决出网，或提供离线副本后再查。`,
            candidates: [],
          }
        }
        throw error
      }
    },
  })

  ctx.tools.register({
    name: 'docs_section',
    description:
      '按 block id（或按节 + 硬件）取部署文档里的代码原文，用于生成方案前的核对。返回的代码已去掉 tab 缩进，并标出仍需绑定的占位符。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: { type: 'string', description: '模型名，用于定位文档。' },
        block_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要取的块 id，来自 docs_search 的候选。与 section 二选一。',
        },
        section: { type: 'string', description: '节 id（例如 5.1.2），取该节全部代码块。与 block_ids 二选一。' },
        hardware: { type: 'string', description: '配合 section 使用，只取该硬件 tab 的块。' },
        tag: { type: 'string', description: '文档版本，默认 main。' },
        max_chars: { type: 'number', description: '返回文本上限，默认 24000 字符。' },
      },
      required: ['model'],
    },
    output: { schema: SECTION_OUTPUT, render: (_args, value) => [{ type: 'text', text: [value.text, value.note].filter((part) => part.length > 0).join('\n\n') }] },
    async execute(args) {
      const model = String(args.model ?? '').trim()
      const file = resolveDocFile(model)
      if (file === undefined) {
        return { status: 'unknown-model', blocks: 0, truncated: false, text: '', note: `还没有收录「${model}」的文档。` }
      }
      try {
        const source = createDocSource({ tag: args.tag })
        const doc = await source.load(file)
        const index = parseDocument(doc.text, { file, tag: doc.tag })

        const wanted = Array.isArray(args.block_ids) ? args.block_ids : []
        const sectionId = typeof args.section === 'string' && args.section.length > 0 ? args.section : undefined
        if (wanted.length === 0 && sectionId === undefined) {
          throw new Error('需要 block_ids 或 section 之一')
        }

        // 同时接受块 id 与节 id：模型常把候选表里的节 id 当块 id 传回来。
        const selection = selectBlocks(index, { blockIds: wanted, sectionId, hardware: args.hardware })
        if (selection.blocks.length === 0) {
          return {
            status: 'not-found',
            blocks: 0,
            truncated: false,
            text: '',
            note: `没有这些 id：${selection.missing.join('、')}。先用 docs_search 取候选（注意用表里 block id 那一列）。`,
          }
        }

        const rendered = renderBlocks(extractBlockText(doc.text, selection.blocks), { maxChars: args.max_chars })
        const partial = selection.missing.length > 0 ? `（未找到：${selection.missing.join('、')}）` : ''
        return {
          status: 'ok',
          blocks: selection.blocks.length,
          truncated: rendered.truncated,
          text: rendered.text,
          note: `来源：${file} @ ${doc.tag}（sha ${doc.sha256.slice(0, 12)}${doc.stale ? '，缓存副本' : ''}）${partial}`,
        }
      } catch (error) {
        if (error instanceof DocUnavailableError) {
          return { status: 'unavailable', blocks: 0, truncated: false, text: '', note: `无法检索：${error.message}` }
        }
        throw error
      }
    },
  })

  ctx.tools.register({
    name: 'plan_render',
    description:
      '用选中的文档块 + 参数绑定渲染出可执行脚本，并验证"只有参数行变了"：残留占位符直接判失败，语法用本机 bash -n 检查（没有 bash 时如实标为跳过）。渲染结果不会重新生成代码，只替换绑定。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        model: { type: 'string', description: '模型名，用于定位文档。' },
        block_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要渲染的块 id，来自 docs_search 的候选。',
        },
        bindings: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '参数绑定表：变量名 → 值。例如 {"MODEL_PATH":"/data/models/GLM-5.3-w8a8c8","P0_IP":"10.0.1.5","vllm_ascend_version":"0.30.0"}。',
        },
        hardware: { type: 'string', description: '配合节 id 使用时限定硬件 tab。' },
        tag: { type: 'string', description: '文档版本，默认 main。' },
        check_syntax: { type: 'boolean', description: '是否跑 bash -n，默认 true。' },
        assets: { type: 'array', items: ASSET_PARAMETERS, description: '部署时必填：逐项列出之后 assets_prepare 的完整参数，在右侧展示并等待用户确认；省略只预览脚本，不授权。' },
      },
      required: ['model', 'block_ids'],
    },
    output: { schema: PLAN_OUTPUT, render: renderPlanOutput },
    async execute(args, exec) {
      const sid = sessionId(exec?.agent?.id)
      const revision = deployments.invalidate(sid)
      const model = String(args.model ?? '').trim()
      const file = resolveDocFile(model)
      if (file === undefined) throw new Error(`还没有收录「${model}」的文档，先用 docs_search 确认`)

      const source = createDocSource({ tag: args.tag })
      const doc = await source.load(file)
      const index = parseDocument(doc.text, { file, tag: doc.tag })
      const ids = Array.isArray(args.block_ids) ? args.block_ids : []
      if (ids.length === 0) throw new Error('需要 block_ids')

      const selection = selectBlocks(index, { blockIds: ids, hardware: args.hardware })
      if (selection.blocks.length === 0) {
        throw new Error(`没有取到任何块（未找到：${selection.missing.join('、')}），先用 docs_search 取候选`)
      }

      const bindings = {}
      for (const [key, value] of Object.entries(args.bindings ?? {})) bindings[key] = String(value)

      const rendered = renderPlan(extractBlockText(doc.text, selection.blocks), bindings)
      const { errors, warnings } = validatePlan({ ...rendered, bindings })

      // 语法检查只在没有结构性错误时才有意义。
      let syntax = { status: 'skipped', detail: '' }
      if ((args.check_syntax ?? true) && errors.length === 0 && rendered.scripts.length > 0) {
        const check = createBashSyntaxChecker(bashSyntaxRunner)
        const results = []
        for (const script of rendered.scripts) results.push(await check(script.code))
        const failed = results.find((result) => result.status === 'failed')
        syntax = failed ?? (results.every((result) => result.status === 'skipped')
          ? { status: 'skipped', detail: results[0]?.detail ?? '' }
          : { status: 'ok', detail: '' })
        if (failed !== undefined) errors.push(`bash -n 不通过：${failed.detail}`)
      }

      const sourceLabel = `${file} @ ${doc.tag}（sha ${doc.sha256.slice(0, 12)}${doc.stale ? '，缓存副本' : ''}）`
      if (selection.missing.length) errors.push(`部分文档块未找到：${selection.missing.join('、')}`)
      if (args.assets !== undefined && !rendered.scripts.length) errors.push('没有可展示的方案脚本')
      if (errors.length === 0 && args.assets !== undefined) {
        deployments.propose(sid, revision, { model, assets: args.assets, source: sourceLabel, blockIds: ids,
          changes: rendered.changes.map(c => `${c.blockId}:${c.line} ${c.before} → ${c.after}`) })
        warnings.push('方案已提交右侧部署概览；请用户核对并点击确认，聊天回复不能放行。')
      }
      return {
        status: errors.length === 0 ? 'ok' : 'invalid',
        errors,
        warnings,
        missing: rendered.missing,
        unusedBindings: rendered.unusedBindings,
        syntax: syntax.status,
        syntaxDetail: syntax.detail,
        source: sourceLabel,
        scripts: rendered.scripts.map((script) => ({
          id: script.id,
          tab: script.tab,
          lang: script.lang,
          changed: script.changed,
          code: script.code,
        })),
        changes: rendered.changes,
      }
    },
  })

  ctx.tools.register({
    name: 'assets_prepare',
    description:
      '在多台机器上准备镜像或权重。立即返回后台任务 id（下载可能几十分钟），用 job_output 看进度：镜像走 docker pull（已存在则跳过），权重走 modelscope/hf 下载或自定义命令。失败会逐台报原因，不影响其他机器。',
    parameters: ASSET_PARAMETERS,
    output: {
      schema: ASSETS_OUTPUT,
      render: (_args, value) => [{
        type: 'text',
        text: [
          value.message,
          `任务 id：${value.job_id}（用 job_output 看进度）`,
          value.image ? `镜像：${value.image}` : '',
          `目标：${value.machines.join('、')}`,
        ].filter((line) => line.length > 0).join('\n'),
      }],
    },
    async execute(args, exec) {
      const ids = Array.isArray(args.machine_ids) ? args.machine_ids : []
      if (ids.length === 0) throw new Error('需要 machine_ids')
      if (args.action !== 'image' && args.action !== 'weights') throw new Error('action 只能是 image 或 weights')

      const task = deployments.startAsset(exec?.agent?.id, args)
      try {
        // 先把机器与凭据都取齐：缺一台就整体不启动，避免半途才发现。
        const targets = []
        for (const id of ids) {
          const machine = await ops.get(id)
          if (machine === undefined) throw new Error(`没有 id 为 ${id} 的机器`)
          const secret = await readSecret(ctx, machine.id)
          if (secret === undefined) throw new Error(`${machine.id} 没有可用凭据，请重新登记`)
          targets.push({ machine, secret })
        }

        let image
        if (args.action === 'image') {
          image = typeof args.image === 'string' && args.image.length > 0
            ? args.image
            : deriveImage({ version: args.version, hardware: args.hardware })
        }
        if (args.action === 'weights') {
          if (typeof args.repo !== 'string' || args.repo.length === 0) throw new Error('weights 需要 repo')
          if (typeof args.storage_path !== 'string' || args.storage_path.length === 0) throw new Error('weights 需要 storage_path')
        }

        const jobId = ctx.jobs.start({
          kind: 'winch/assets',
          label: `准备${args.action === 'image' ? '镜像' : '权重'}：${targets.map((item) => item.machine.id).join(', ')}`,
          owner: exec.agent?.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
          outputLimitBytes: 24 * 1024,
          run(job) {
            const controller = new AbortController()

            const prepareOne = async ({ machine, secret }) => {
              const executor = await createSshExecutor({
                host: machine.host,
                port: machine.port,
                user: machine.user,
                auth: secret,
              })
              try {
                // 磁盘余量：只在调用方给了预计大小时才判，凭空猜大小会误伤。
                if (typeof args.required_gb === 'number' && args.required_gb > 0) {
                  const path = args.storage_path ?? '/'
                  const df = await executor.exec(`df -P ${shellQuote(path)} 2>/dev/null | tail -1`, { timeoutMs: 20_000, signal: controller.signal })
                  const available = parseDf(df.stdout)?.avail ?? 0
                  const verdict = assessDisk({ availBytes: available, requiredBytes: args.required_gb * 1024 ** 3 })
                  job.append(`${machine.id}: ${verdict.reason}\n`)
                  if (!verdict.enough) return { machine: machine.id, ok: false, note: verdict.reason }
                }

                if (args.action === 'image') {
                  const presence = await executor.exec(buildImagePresenceCommand(image), { timeoutMs: 20_000, signal: controller.signal })
                  if (presence.stdout.trim() === 'yes') {
                    job.append(`${machine.id}: 镜像已存在，跳过\n`)
                    const size = await executor.exec(`docker images --format '{{.Size}}' ${shellQuote(image)} | head -1`, { timeoutMs: 20_000, signal: controller.signal })
                    return { machine: machine.id, ok: true, note: `已存在（${parseImageSize(size.stdout) > 0 ? size.stdout.trim() : '大小未知'}）` }
                  }
                  const pulled = await executor.exec(buildPullCommand(image), {
                    timeoutMs: 3_600_000,
                    signal: controller.signal,
                    onLine: (line) => {
                      job.append(`${machine.id}\t${line}\n`)
                      const progress = parsePullProgress(line)
                      if (progress !== undefined) job.updateProgress(`${machine.id}: ${progress}`)
                    },
                  })
                  if (!pulled.ok) {
                    const reason = pulled.stderr.trim().split('\n').pop() ?? `退出码 ${pulled.exitCode}`
                    return { machine: machine.id, ok: false, note: `docker pull 失败：${reason}` }
                  }
                  return { machine: machine.id, ok: true, note: '镜像已拉取' }
                }

                const command = buildWeightCommand({
                  repo: args.repo,
                  path: args.storage_path,
                  tool: args.download_tool,
                  template: args.download_command,
                })
                const downloaded = await executor.exec(command, {
                  timeoutMs: 21_600_000,
                  signal: controller.signal,
                  onLine: (line) => {
                    job.append(`${machine.id}\t${line}\n`)
                    const progress = parsePullProgress(line)
                    // 只有带百分比的行才进进度条，否则一行普通日志会把它冲掉。
                    if (progress !== undefined && /\d(?:\.\d+)?\s*%/.test(progress)) {
                      job.updateProgress(`${machine.id}: ${progress}`)
                    }
                  },
                })
                if (!downloaded.ok) {
                  const reason = downloaded.stderr.trim().split('\n').pop() ?? `退出码 ${downloaded.exitCode}`
                  return { machine: machine.id, ok: false, note: `下载失败：${reason}` }
                }
                const size = await executor.exec(buildWeightSizeCommand(args.storage_path), { timeoutMs: 60_000, signal: controller.signal })
                const bytes = parseBytes(size.stdout)
                return { machine: machine.id, ok: true, note: bytes > 0 ? `已下载 ${(bytes / 1024 ** 3).toFixed(1)} GB` : '命令成功，但读不到目录大小' }
              } finally {
                await executor.dispose().catch(() => {})
              }
            }

            const done = (async () => {
              const results = []
              for (const target of targets) {
                if (controller.signal.aborted) break
                try {
                  const result = await prepareOne(target)
                  results.push(result)
                  job.append(`${result.machine}: ${result.ok ? '✅' : '❌'} ${result.note}\n`)
                } catch (error) {
                  const note = error instanceof Error ? error.message : String(error)
                  results.push({ machine: target.machine.id, ok: false, note })
                  job.append(`${target.machine.id}: ❌ ${note}\n`)
                }
              }
              const failed = results.filter((result) => !result.ok).length
              const status = controller.signal.aborted
                ? 'killed'
                : failed > 0 || results.length !== targets.length ? 'failed' : 'completed'
              task.finish(status, results)
              return {
                status,
                detail: `${results.length - failed}/${results.length} 台完成`,
                result: JSON.stringify(results),
              }
            })().catch(error => {
              task.finish('failed', [{ machine: ids.join('、'), ok: false, note: String(error.message ?? error) }])
              throw error
            })

            return { cancel: () => controller.abort(), done }
          },
        })

        task.setJob(jobId)
        return {
          job_id: jobId,
          kind: args.action,
          message: `已在后台开始${args.action === 'image' ? '拉取镜像' : '下载权重'}，共 ${targets.length} 台。`,
          ...image === undefined ? {} : { image },
          machines: targets.map((item) => item.machine.id),
        }
      } catch (error) {
        task.finish('failed', [{ machine: ids.join('、'), ok: false, note: String(error.message ?? error) }])
        throw error
      }
    },
  })

  ctx.tools.register({
    name: 'plan_preflight',
    description:
      '启动前预检：同组机器镜像是否一致、权重路径是否可读、服务端口是否空闲、数据网是否可达。任何红项都不应进入启动阶段。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        machine_ids: { type: 'array', items: { type: 'string' }, description: '目标机器 id，先用 machine list 查。' },
        image: { type: 'string', description: '完整镜像名。与 version + hardware 二选一。' },
        version: { type: 'string', description: '版本号，例如 0.30.0；配合 hardware 推导镜像名。' },
        hardware: { type: 'string', description: '硬件型号：A3 / 950DT / A2。' },
        storage_path: {
          type: 'string',
          description: '权重目录在目标机上的路径，例如 /data/models/GLM-5.3-w8a8c8。共享盘模式下是挂载后的路径。',
        },
        port: { type: 'number', description: '服务端口，默认 8000。' },
        data_ips: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '机器 id → 数据网 IP，用于互通检查；不给就跳过这项。',
        },
      },
      required: ['machine_ids'],
    },
    output: {
      schema: PREFLIGHT_OUTPUT,
      render: (_args, value) => {
        const rows = value.findings.map((finding) => {
          const icon = finding.status === 'ok' ? '✅' : finding.status === 'warn' ? '⚠️' : '❌'
          return `| ${icon} | ${finding.label} | ${finding.detail} |`
        })
        return [{
          type: 'text',
          text: [
            `预检：${value.image || '(未指定镜像)'}`,
            value.verdict,
            '',
            '| 结果 | 检查项 | 说明 |',
            '|---|---|---|',
            ...rows,
          ].join('\n'),
        }]
      },
    },
    async execute(args, exec) {
      const ids = Array.isArray(args.machine_ids) ? args.machine_ids : []
      if (ids.length === 0) throw new Error('需要 machine_ids')
      const port = normalizePort(args.port)
      const image = typeof args.image === 'string' && args.image.length > 0
        ? args.image
        : deriveImage({ version: args.version, hardware: args.hardware })
      const finish = deployments.startPreflight(exec?.agent?.id, { ...args, image })
      try {
        const targets = []
        for (const id of ids) {
          const machine = await ops.get(id)
          if (machine === undefined) throw new Error(`没有 id 为 ${id} 的机器`)
          const secret = await readSecret(ctx, machine.id)
          if (secret === undefined) throw new Error(`${machine.id} 没有可用凭据，请重新登记`)
          targets.push({ machine, secret })
        }

        const dataIps = args.data_ips ?? {}
        const results = []

        for (const { machine, secret } of targets) {
          let executor
          try {
            executor = await createSshExecutor({ host: machine.host, port: machine.port, user: machine.user, auth: secret })
            const imageId = parseImageId((await executor.exec(buildImageIdCommand(image), { timeoutMs: 20_000 })).stdout)
            const pathOk = args.storage_path === undefined
              ? undefined
              : (await executor.exec(buildPathCommand(args.storage_path), { timeoutMs: 20_000 })).stdout.trim() === 'yes'
            const portState = parsePortState((await executor.exec(buildPortCommand(port), { timeoutMs: 20_000 })).stdout)

            const peers = []
            for (const [peerId, ip] of Object.entries(dataIps)) {
              if (peerId === machine.id) continue
              const ok = (await executor.exec(buildPeerCommand(ip), { timeoutMs: 15_000 })).stdout.trim() === 'ok'
              peers.push({ ip, ok })
            }

            results.push({ machineId: machine.id, image, imageId, pathOk, portState, peers, storagePath: args.storage_path })
          } catch (error) {
            results.push({ machineId: machine.id, error: error instanceof Error ? error.message : String(error) })
          } finally {
            await executor?.dispose().catch(() => {})
          }
        }

        const findings = []
        for (const result of results) {
          if (result.error !== undefined) {
            findings.push({ id: 'connect', label: `${result.machineId} 连接`, status: 'fail', detail: result.error })
            continue
          }
          findings.push(...assessMachine(result))
        }
        findings.push(...assessConsistency(results.filter((result) => result.error === undefined)))
        const verdict = preflightGate(findings)
        finish(verdict.ready, verdict.verdict, findings)
        return {
          ready: verdict.ready,
          verdict: verdict.verdict,
          image,
          findings,
        }
      } catch (error) {
        finish(false, String(error.message ?? error))
        throw error
      }
    },
  })

  ctx.logger?.debug?.(`[${PLUGIN}] ready v${VERSION}`)
}
