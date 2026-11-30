/**
 * Winch —— vLLM-Ascend 部署助手（DSH bundle 的 Host 半）。
 *
 * M0 骨架阶段只做一件事：注册 `winch_doctor` 自检工具。
 * 它用来验证四件事，其余能力都长在这个容器上：
 *   1. bundle 能被 profile 安装并激活；
 *   2. 展示元数据（标题/描述/图标/详情）取得到；
 *   3. 工具被模型看见且能调用（参数与输出 schema 被接受）；
 *   4. 后续要用的服务（存储、凭据、后台任务、skill）在当前 profile 里是否就位。
 *
 * 故意不引入任何 npm 依赖：先把「零依赖能不能装」这件事变成确定的事实，
 * 再逐个加上 storageDomain(zod) 与 ssh2。
 */

/** 插件标识，与 package.json 的 name 保持一致。 */
const PLUGIN = '@local/winch'

/** 与 package.json 的 version 保持一致；自检输出里用它判断加载的是哪一份。 */
const VERSION = '0.1.0'

/** 没有这些服务就去注册工具会直接抛错，因此放进 inject，让插件在缺失时保持不激活。 */
export const inject = ['tools']

/**
 * 后续里程碑依赖的可选服务。缺失不算错误，只是对应能力暂时不可用，
 * 自检里如实报出来，避免等到 M1/M4 才发现 profile 少了什么。
 */
const OPTIONAL_SERVICES = [
  { name: 'storageDomain', purpose: '部署记录、机器清单、资产的持久化' },
  { name: 'credentials', purpose: 'SSH 密码与私钥的存储' },
  { name: 'jobs', purpose: '镜像/权重下载与服务启动等长任务' },
  { name: 'skills', purpose: '随插件安装的部署 skill' },
  { name: 'subprocess', purpose: '本地进程（当前不使用）' },
]

/** 输出 schema：与 execute 的返回值一一对应，字段顺序即渲染顺序。 */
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
  },
  required: ['version', 'bundle', 'capabilities'],
}

/** 把自检结果渲染成模型可见的 Markdown 表。 */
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
      `bundle: ${value.bundle}`,
    ].join('\n'),
  }]
}

/**
 * 注册插件的工具。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文的服务视图。
 */
export function apply(ctx) {
  ctx.tools.register({
    name: 'winch_doctor',
    description:
      '检查 Winch 在当前 profile 中的就绪状态：插件版本、bundle 位置、后续能力所依赖的 DSH 服务是否可用。排障或首次使用时先调用它。',
    parameters: {
      type: 'object',
      properties: {},
    },
    output: {
      schema: DOCTOR_OUTPUT,
      render: renderDoctor,
    },
    async execute() {
      const capabilities = OPTIONAL_SERVICES.map((service) => ({
        name: service.name,
        present: ctx.get(service.name) !== undefined,
        purpose: service.purpose,
      }))
      return {
        version: VERSION,
        bundle: import.meta.url,
        capabilities,
      }
    },
  })

  // 插件卸载时随之释放的服务在这里登记；目前只有工具，由 ctx.tools.register 的返回值承担。
  ctx.logger?.debug?.(`[${PLUGIN}] ready v${VERSION}`)
}
