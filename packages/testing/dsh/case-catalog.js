import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile, rename, rm, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {deriveAccuracyCases,describeCatalog} from './domain/case-suggestions.js'
import {datasetConfigs} from './evaluation.js'
import {verifiedSplitLabel} from './case-coverage.js'
import {validatePerformanceRule} from './domain/performance-cases.js'
import {parseCaseWorkbook, resultWorkbook, maxWorkbookBytes} from './infrastructure/storage/case-workbook.js'

export const legacyBuiltinWorkbookPath = fileURLToPath(new URL('../resources/baselines/poc-offline-v1.xlsx', import.meta.url))
export const builtinWorkbookPath = fileURLToPath(new URL('../resources/baselines/poc-offline-v2.xlsx', import.meta.url))
export const templateWorkbookPath = builtinWorkbookPath
export {maxWorkbookBytes}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const workbookVersion = (bytes,mapping) => 'xlsx-'+(mapping?hash(JSON.stringify([hash(bytes),mapping])):hash(bytes))
const isVersion = value => typeof value === 'string' && /^(?:xlsx|rules)-[0-9a-f]{64}$/.test(value)
const absent = e => e.code === 'ENOENT'
// Administrator-authored execution contract. Never infer parameters or acceptance from
// cell prose. Editing ANY definition cell drops the binding, even in the builtin file.
const trustedCases = [
  [{id:'ACC-GSM8K',module:'精度',title:'GSM8K 全量精度验收（示例）',steps:'使用 AISBench 运行 GSM8K 标准 test 全量 1319 题，核对逐题样本完整度和准确率。',result:'示例预期：准确率不低于 80%，非客户验收标准。'}, {dataset:'gsm8k',scope:'full',threshold:80}],
  [{id:'ACC-AIME2024',module:'精度',title:'AIME 2024 全量精度测量',steps:'运行 AIME 2024 全量测试，核对题数，记录准确率。',result:''}, {dataset:'aime2024',scope:'full',threshold:null}],
]
function originalDefinition(row) {
  return [row.module,row.title,row.steps,row.schema==='poc-v2'?row.expectedResult:row.result]
}
export function builtinExecutionRow(row) {
  if(row.schema!=='poc-v1' && row.schema!=='poc-v2') return row
  const definition = row.schema==='poc-v2' ? {...row,result:row.expectedResult} : row
  const trusted = trustedCases.find(([expected]) => Object.entries(expected).every(([key,value]) => definition[key] === value))
  const isCleanBuiltin = row.schema!=='poc-v2' || (!row.preconditions && !row.result && !row.executedAt)
  return {...row,...(isCleanBuiltin && trusted ? trusted[1] : {dataset:'',scope:'unspecified',threshold:null})}
}
const oldModules = {accuracy:'精度',performance:'性能',stability:'长稳',reliability:'可靠性'}
function legacyManifest(catalog) {
  return {...catalog,cases:catalog.cases.map(c=>c.schema ? c : {...c,schema:'legacy-v1',module:c.module??oldModules[c.kind]??c.kind,steps:c.steps??'',result:c.result??''})}
}
const utf8 = 'utf8'
async function atomicJson(path, obj) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(obj), {mode:0o600, flag:'wx'})
    await rename(temporary,path)
  } finally {await rm(temporary,{force:true})}
}

export function createCaseCatalog(rootDir) {
  let baseline, legacyBaseline
  const locks = new Map()
  function directory(owner) {
    if (typeof owner !== 'string' || !/^[a-zA-Z0-9][\w.:-]{0,199}$/.test(owner)) throw new Error('需要有效的当前会话')
    return join(rootDir,'case-catalogs',hash(owner))
  }
  async function legacyBuiltin() {
    if (!legacyBaseline) {
      const bytes = await readFile(legacyBuiltinWorkbookPath)
      const parsed = await parseCaseWorkbook(bytes)
      legacyBaseline = {version:'builtin-poc-v1-'+hash(bytes),source:'builtin',...parsed,cases:parsed.cases.map(builtinExecutionRow)}
    }
    return legacyBaseline
  }
  async function builtin() {
    if (!baseline) {
      const bytes = await readFile(builtinWorkbookPath)
      const parsed = await parseCaseWorkbook(bytes)
      const legacy = await legacyBuiltin()
      const legacyIds = new Map(legacy.cases.map(row=>[JSON.stringify(originalDefinition(row)),row.id]))
      const seen = new Set()
      const cases = parsed.cases.map(row=>{
        const id = legacyIds.get(JSON.stringify(originalDefinition(row))) ?? row.id
        if(seen.has(id)) throw new Error('内置基线用例定义重复')
        seen.add(id)
        return builtinExecutionRow({...row,id})
      })
      baseline = {version:'builtin-poc-v2-'+hash(bytes),source:'builtin',...parsed,cases}
    }
    return structuredClone(baseline)
  }
  async function getVersion(dir,version) {
    if (version === 'builtin' || version === (await builtin()).version) return builtin()
    if (!isVersion(version)) throw new Error('用例清单版本无效')
    try {return legacyManifest(JSON.parse(await readFile(join(dir,version+'.json'),utf8)))}
    catch(e) {if(absent(e)) throw new Error('当前会话没有此预览版本'); throw e}
  }
  async function previewRevision(dir,catalog) {
      const {version}=catalog
      const task=(locks.get(dir)||Promise.resolve()).catch(()=>{}).then(async()=>{
        await mkdir(dir,{recursive:true,mode:0o700})
        const names=await readdir(dir)
        if(!names.includes(version+'.json') && names.filter(n=>n.endsWith('.json') && isVersion(n.slice(0,-5))).length>=64)throw new Error('项目清单版本数达到上限（64）')
        await atomicJson(join(dir,version+'.json'),catalog)
        await atomicJson(join(dir,'preview.json'),version)
        return catalog
      })
      locks.set(dir,task)
      try{return await task}finally{if(locks.get(dir)===task)locks.delete(dir)}
  }
  return {
    async version(owner,version) { return getVersion(directory(owner),version) },
    async exportResults(owner,coverage){
      const dir=directory(owner),active=await this.active(owner)
      if(active.source!=='uploaded'||active.version!==coverage.catalogVersion)throw Error('请刷新当前上传的清单后再导出。')
      let source=active
      const seen=new Set()
      while(source.version.startsWith('rules-')){
        if(seen.has(source.version)||seen.size>=64||!isVersion(source.baseVersion))throw Error('无法追溯原始清单。')
        seen.add(source.version)
        source=await getVersion(dir,source.baseVersion)
      }
      if(!isVersion(source.version)||!source.version.startsWith('xlsx-'))throw Error('缺少上传的原始清单。')
      const bytes=await readFile(join(dir,source.version+'.xlsx')).catch(()=>{throw Error('无法读取原始清单。')})
      if(workbookVersion(bytes,source.columnMapping)!==source.version)throw Error('原始清单校验失败。')
      return resultWorkbook(bytes,active,coverage)
    },
    async active(owner) {
      const dir = directory(owner)
      let version
      try {version = JSON.parse(await readFile(join(dir,'active.json'),utf8))}
      catch(e) {if(absent(e)) return builtin(); throw e}
      if (typeof version==='string' && version.startsWith('builtin-poc-v1-') && version===(await legacyBuiltin()).version) return builtin()
      return getVersion(dir,version)
    },
    async pending(owner) {
      const dir=directory(owner)
      try { const v=JSON.parse(await readFile(join(dir,'preview.json'),utf8)); return v ? getVersion(dir,v) : null }
      catch(e) {if(absent(e)) return null; throw e}
    },
    async preview(owner,input,filename,mapping) {
      const dir = directory(owner)
      if (!(input instanceof Uint8Array) || !input.length || input.byteLength > maxWorkbookBytes) throw new Error('需要不超过 10 MiB 的 XLSX 文件')
      if(mapping!==undefined){
        if(!Array.isArray(mapping)||![1,8].includes(mapping.length)||!mapping.every(Number.isSafeInteger)||mapping[0]<1||mapping[0]>5001)
          throw Error('用例 Excel：表头行或列映射格式错误。')
        mapping=[...mapping]
      }
      const bytes = Buffer.from(input), version = workbookVersion(bytes,mapping)
      const previous = locks.get(dir) || Promise.resolve()
      const task = previous.catch(()=>{}).then(async()=>{
        await mkdir(dir,{recursive:true,mode:0o700})
        const existing = await readdir(dir)
        if(existing.includes(version+'.json')) {await atomicJson(join(dir,'preview.json'),version); return getVersion(dir,version)}
        if(existing.filter(n=>isVersion(n.slice(0,-5)) && n.endsWith('.json')).length >= 64) throw new Error('本会话清单版本数达到上限（64）')
        const parsed = await parseCaseWorkbook(bytes,mapping)
        const safeName = typeof filename === 'string' ? filename.split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f]/g,'').slice(0,120) : undefined
        const catalog = {version,source:'uploaded',...parsed,...(mapping&&{columnMapping:mapping}),...(safeName ? {name:safeName} : {})}
        // Immutable original bytes first; only a completed manifest makes the preview activatable.
        const enriched={...catalog,...describeCatalog(catalog,Object.keys(datasetConfigs),verifiedSplitLabel)}
        const original = join(dir,version+'.xlsx'), temp = original+'.'+randomUUID()+'.tmp'
        try {await writeFile(temp,bytes,{flag:'wx',mode:0o600}); await rename(temp,original)} finally {await rm(temp,{force:true})}
        await atomicJson(join(dir,version+'.json'),enriched)
        await atomicJson(join(dir,'preview.json'),version)
        return enriched
      })
      locks.set(dir,task)
      try {return await task} finally {if(locks.get(dir)===task) locks.delete(dir)}
    },
    async previewAccuracyRules(owner,baseVersion,rules) {
      const base=await this.active(owner)
      if(base.version!==baseVersion)throw Error('清单已变更，请重新查看用例。')
      const cases=deriveAccuracyCases(base,rules)
      const version='rules-'+hash(JSON.stringify([base.version,'accuracy',cases]))
      return previewRevision(directory(owner),{...base,version,baseVersion:base.version,cases})
    },
    // A rule proposal is a new, immutable catalog, not a mutation of an active
    // workbook. Existing runs remain bound to the version that was reviewed.
    async previewPerformanceRule(owner,baseVersion,caseId,rule) {
      validatePerformanceRule(rule)
      rule=structuredClone(rule)
      const base = await this.active(owner)
      if (base.version !== baseVersion) throw new Error('清单已变更，请重新查看用例。')
      const row = base.cases.find(c=>c.id===caseId)
      const customModule = base.source==='uploaded' && row?.kind==='other'
      if (!['uploaded','builtin'].includes(base.source) || (!customModule && row?.kind!=='performance') || !['poc-v1','poc-v2'].includes(row.schema)) throw new Error('只可为性能用例或上传清单中未分类的自定义模块预览性能规则。')
      const fixed=(await builtin()).cases.find(c=>c.id==='PERF-001')
      const matchesFixed=fixed && ['module','title','steps'].every(k=>row[k]===fixed[k])
      if(base.source==='builtin' && (row.id!=='PERF-001'||!matchesFixed||row.module!=='性能'||row.title!=='记录指定并发下的推理吞吐'||row.steps!=='固定模型、输入长度与并发，运行负载后记录吞吐和延迟。'||row.preconditions||row.expectedResult||row.result||row.executedAt)) throw new Error('没有与内置定义一致的性能执行契约。')
      if(matchesFixed){
        if(rule.performanceMode!=='fixed_prefix'||rule.ramp) throw new Error('这条用例要求固定输入长度和固定并发，不能绑定自然长度或摸高执行器。')
        if(!rule.metrics.some(k=>k.startsWith('ttft')||k.startsWith('tpot'))||!rule.metrics.some(k=>k.endsWith('PerSecond')||k==='outputTokensPerSecondPerCard')) throw new Error('此固定并发用例必须同时记录吞吐和延迟。')
      }
      const dir=directory(owner), cases=base.cases.map(c=>c.id===caseId?{...c,kind:'performance',performanceRule:structuredClone(rule)}:c)
      const version='rules-'+hash(JSON.stringify([base.version,caseId,rule]))
      const catalog={...base,version,baseVersion:base.version,cases}
      return previewRevision(dir,catalog)
    },
    async activate(owner,version) {
      const dir=directory(owner)
      const task=(locks.get(dir)||Promise.resolve()).catch(()=>{}).then(async()=>{
        const catalog=await getVersion(dir,version)
        if(catalog.baseVersion && catalog.baseVersion!==(await this.active(owner)).version) throw new Error('规则预览基于旧清单，请在当前版本重新预览。')
        await mkdir(dir,{recursive:true,mode:0o700})
        await atomicJson(join(dir,'active.json'),catalog.source === 'builtin' && !catalog.baseVersion ? 'builtin' : version)
        await atomicJson(join(dir,'preview.json'),null)
        return catalog
      })
      locks.set(dir,task)
      try{return await task}finally{if(locks.get(dir)===task)locks.delete(dir)}
    }
  }
}
