import {boundaryVariation} from '../../dsh/domain/evalscope-suite.js'

export type Stage={index:number;c:number;group:string;round:number;warm:boolean;count:number;warmupNum?:number}
type Stats=Record<string,number>
export type SuiteRow=Stage&{success:number;buckets:{tokens:number;n:number;ttft:Stats;tpot:Stats|null}[];input:number;output:number;ttft:Stats;tpot:Stats|null;e2e:Stats;throughput:number;totalRate:number;rps:number;cache:number|null;perCard:number|null;perDecode:number|null;pass:boolean|null;identity:string}

export const groups:Record<string,string>={natural:'自然',none:'无共享',single:'单前缀',multi:'多前缀'}
export const fmt=(n?:number|null)=>n==null?'—':String(+n.toFixed(3))
const stats=['avg','p50','p90','p95','p99']
export const headers=['并发','场景','轮次','成功/请求','判定','平均输入','平均输出','输出 tok/s','E2E 吞吐 (tok/s)','请求/s','缓存 %','单卡总 tok/s','单卡输出 tok/s',...['TTFT ms','TPOT ms/token','端到端 ms'].flatMap(k=>stats.map(s=>k+' '+s))]
export function cells(r:SuiteRow){
  return [String(r.c),groups[r.group],String(r.round),r.count+'/'+r.count,r.warm?'预热':r.pass===null?'测量':r.pass?'达标':'超限',
    ...[r.input,r.output,r.throughput,r.totalRate,r.rps,r.cache,r.perCard,r.perDecode].map(fmt),
    ...[r.ttft,r.tpot,r.e2e].flatMap(x=>stats.map(s=>fmt(x?.[s])))]
}

export const coreHeaders=['成功请求数','平均输入 (token)','平均输出 (token)','输出吞吐 (tok/s)','E2E 吞吐 (tok/s)','Avg TTFT (ms)','Avg TPOT (ms/token)']
export function suiteTable(rows:SuiteRow[],expanded=false){
  if(expanded)return {headers,rows:rows.map(cells)}
  const multiple=new Set(rows.map(r=>r.group)).size>1||rows.some(r=>r.round>1)
  return {headers:[multiple?'并发 / 场景 / 轮次':'并发',...coreHeaders],
    rows:rows.map(r=>[multiple?[r.c,groups[r.group],r.round].join(' / '):String(r.c),String(r.success),
      ...[r.input,r.output,r.throughput,r.totalRate,r.ttft.avg,r.tpot?.avg].map(fmt)])}
}

export function suiteCharts(s:Record<string,unknown>,expanded=false){
  if(!expanded)return [
    {title:'Avg TTFT (ms)',value:(r:SuiteRow)=>r.ttft.avg},
    {title:'Avg TPOT (ms/token)',value:(r:SuiteRow)=>r.tpot?.avg??null},
    {title:'输出吞吐 (tok/s)',value:(r:SuiteRow)=>r.throughput},
    {title:'E2E 吞吐 (tok/s)',value:(r:SuiteRow)=>r.totalRate},
  ]
  return [
    {title:'TTFT '+s.ttftStat+' (ms)',value:(r:SuiteRow)=>r.ttft[String(s.ttftStat)]},
    {title:'TPOT '+s.tpotStat+' (ms/token)',value:(r:SuiteRow)=>r.tpot?.[String(s.tpotStat)]??null},
    {title:'输出 tok/s',value:(r:SuiteRow)=>r.throughput},
    {title:'缓存 %',value:(r:SuiteRow)=>r.cache},
  ]
}

export function suiteTables(s:Record<string,unknown>,formal:SuiteRow[],highest?:number|null){
  const config=['E2E 吞吐为输入与输出合计的 token/s，输出吞吐仅统计生成的 token。',`EvalScope 1.16.0 · ${s.source} · ${s.strategy} · ${s.scenario}`,
    `输入 ${String(s.lengths)||'自然'} · 权重 ${String(s.weights)||'—'} · 输出${s.exact?'目标':'上限'} ${s.output} · 思考请求${s.thinking?'开启':'关闭'}`,
    [`TTFT ${s.ttftStat} ${s.ttft==null?'未设门槛':'≤ '+s.ttft+' ms'}`,`TPOT ${s.tpotStat} ${s.tpot==null?'未设门槛':'≤ '+s.tpot+' ms/token'}`].join(' · '),
    `总卡 ${s.cards??'未知'} · D 卡 ${s.decodeCards??'未单列'} · 预热 ${s.warmup??(formal[0]?.warmupNum!=null?'等于当前档并发':'随档位调整')} · 并发 ${s.levels}`]
  if(['single','multi','three'].includes(String(s.scenario)))config.push(`目标共享 ${s.share}% · 前缀数 ${s.scenario==='single'?1:s.prefixes}，实测以服务返回为准。`)
  const byLength={headers:['并发','场景','轮次','输入 token','样本数','实际占比 %','TTFT P95 ms','TPOT P95 ms/token'],
    rows:formal.flatMap(r=>r.buckets.map(b=>[String(r.c),groups[r.group],String(r.round),String(b.tokens),String(b.n),fmt(100*b.n/r.count),fmt(b.ttft.p95),fmt(b.tpot?.p95)]))}
  const variation={heading:'复测波动',notes:['同场景最高达标档与首轮相比的最大绝对偏差，单位 %。'],
    tables:[{headers:['场景','判定','TTFT '+s.ttftStat,'TPOT '+s.tpotStat,'端到端 P95','请求吞吐','输出吞吐','E2E 吞吐'],rows:[] as string[][]}]}
  if(highest!=null){
    for(const v of boundaryVariation({suite:s,groups:[...new Set(formal.map(r=>r.group))]},formal,highest)){
      variation.tables[0].rows.push([groups[v.group],v.verdict,...v.changes.map(fmt)])
    }
  }
  return {config,byLength,variation}
}

export function suiteCurves(config:Record<string,unknown>,rows:SuiteRow[],expanded=false){
  return [...new Set(rows.map(r=>r.group))].flatMap(group=>{
    const first=rows.filter(r=>r.group===group&&r.round===1)
    return suiteCharts(config,expanded).flatMap(({title,value})=>{
      const points=first.map(r=>({c:r.c,v:value(r)}))
      const peak=Math.max(...points.map(p=>p.v??0))
      return points.length>1&&peak>0?[{title:groups[group]+' · '+title+' · 峰值 '+fmt(peak),points}]:[]
    })
  })
}
