import {randomUUID} from 'node:crypto'
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'

const source = 'https://github.com/blackballoon1/env-deploy-plugin/releases/latest/download/latest.json'
const day = 24 * 60 * 60 * 1000
const limit = 64 * 1024
// Each independently installed bundle has its own copy of this module.
const profiles = globalThis[Symbol.for('ascend.plugin-update.v1')] ??= new Map()

function validSummary({latest, changelog}) {
  return typeof latest === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(latest) &&
    Array.isArray(changelog) && changelog.length <= 50 && changelog.every(line =>
      typeof line === 'string' && line.length <= 500 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(line))
}

function summary({version, tag, plugins, changelog}) {
  const result = {latest:version, changelog}
  if (!validSummary(result) || tag !== `ascend-v${version}`) throw Error('Invalid release')
  for (const [kind, suffix] of [['deployment','deploy'], ['testing','test']]) {
    const pkg = plugins?.[kind], name = `dsh-plugin-ascend-${suffix}`
    if (pkg?.name !== name || pkg.version !== version || pkg.archive !== `${name}-${version}.tgz` ||
        typeof pkg.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(pkg.sha256)) throw Error('Invalid archive')
  }
  return result
}

async function boundedJson(body, max) {
  let size = 0
  const chunks = []
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > max) throw Error('Payload too large')
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)))
}

async function fetchRelease() {
  const signal = AbortSignal.timeout(10_000)
  let url = new URL(source)
  for (let hop = 0; hop <= 4; hop++) {
    const response = await fetch(url, {signal, redirect:'manual', credentials:'omit', cache:'no-store'})
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel()
      const next = new URL(response.headers.get('location'), url)
      const tagged = next.hostname === 'github.com' && /^\/blackballoon1\/env-deploy-plugin\/releases\/download\/ascend-v\d+\.\d+\.\d+\/latest\.json$/.test(next.pathname)
      if (next.protocol !== 'https:' || next.username || next.password || next.port ||
          (!tagged && !['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.hostname))) throw Error('Unexpected redirect')
      url = next
      continue
    }
    if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      throw Error('Release unavailable')
    }
    return summary(await boundedJson(response.body, limit))
  }
  throw Error('Too many redirects')
}

async function save(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`
  await mkdir(dirname(file), {recursive:true, mode:0o700})
  await writeFile(tmp, data, {mode:0o600, flag:'wx'})
  try { await rename(tmp, file) }
  finally { await unlink(tmp).catch(() => {}) }
}

async function load(state, file) {
  if (!state.entry) {
    try {
      const entry = JSON.parse(await readFile(file, 'utf8'))
      if (Number.isSafeInteger(entry.time) && (entry.result === null || validSummary(entry.result))) state.entry ??= entry
    } catch { /* Missing or invalid cache: check the release instead. */ }
  }
}

async function check(state, file, manual) {
  if (!manual) await load(state, file)
  if (state.pending) return state.pending
  const age = Date.now() - state.entry?.time
  if (!manual && age >= 0 && age < day) return state.entry.result
  state.pending = (async () => {
    // Cache failures too, without retaining signed URLs or error messages.
    const result = await fetchRelease().catch(() => null)
    state.entry = {time: Date.now(), result}
    await save(file, JSON.stringify(state.entry)).catch(() => {}) // Read-only profile: keep the in-memory limit.
    return result
  })().finally(() => { state.pending = undefined })
  return state.pending
}

export function pluginUpdateResource(version, kind, profileDir = process.env.DSH_PROFILE_DIR || process.env.DSH_HOME || join(homedir(), '.dsh')) {
  const file = resolve(profileDir, 'ascend-plugin-update', 'v1.json')
  const preference = join(dirname(file), `ignored-${kind}`)
  if (!profiles.has(file)) profiles.set(file, {})
  const state = profiles.get(file)
  return async request => {
    const headers = {'cache-control':'no-store'}
    if (!['GET','POST'].includes(request.method)) return new Response(null, {status:405, headers:{...headers, allow:'GET, POST'}})
    const url = new URL(request.url)
    const site = request.headers.get('sec-fetch-site'), origin = request.headers.get('origin')
    if ((site && site !== 'same-origin') || (origin && origin !== url.origin)) return new Response(null, {status:403, headers})
    if (request.method === 'POST') {
      if (origin !== url.origin || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')) return new Response(null, {status:403, headers})
      const body = await boundedJson(request.body, 256).catch(() => null)
      await load(state, file)
      if (!body?.ignore || body.ignore !== state.entry?.result?.latest) return Response.json({error:'请先检查最新版本。'}, {status:400, headers})
      try { await save(preference, body.ignore) }
      catch { return Response.json({error:'无法保存忽略设置。'}, {status:500, headers}) }
      return Response.json({ignored:body.ignore}, {headers})
    }
    const result = await check(state, file, url.searchParams.get('manual') === '1')
    if (!result) return Response.json({error:'暂时无法获取正式版信息，请稍后重试。'}, {status:503, headers})
    const ignored = await readFile(preference, 'utf8').catch(() => undefined)
    return Response.json({version, latest:result.latest, changelog:result.changelog, ignored:ignored === result.latest ? ignored : undefined}, {headers})
  }
}
