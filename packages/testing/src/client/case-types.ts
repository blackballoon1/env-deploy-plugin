import type {PrefixLoad} from './dialogue-templates'
export type Threshold={metric:string;op:string;value:number}
type RuleBase={metrics:string[];modelConfig?:string;thresholds?:Threshold[];concurrency:number;numPrompts:number}
export type PerformanceRule=RuleBase & ({performanceMode?:undefined;dataset:string;inputLength:string}|(PrefixLoad & {performanceMode:'fixed_prefix';scenario:'none'|'single'|'multi';cardCount?:number}))
export type CaseState='pending'|'running'|'completed'|'error'|'unverified'|'blocked'|'excluded'
export type CaseMethod='automatic'|'manual'|'assisted'|'external'
export type CaseVerdict='passed'|'failed'|'measured'
export type Capability='supported'|'partial'|'unlinked'|'unsupported'
export interface CaseStatus {id:string;capability:Capability; state:CaseState;verdict:CaseVerdict|null;method:CaseMethod|null;latestMethod?:CaseMethod|null;runId?:string;at?:string;reason?:string}
export interface HistoryItem extends Omit<CaseStatus,'id'|'capability'>{note?:string;operator?:string;executedAt?:string;evidence?:string;metrics?:{metric:string;value:number;unit?:string}[];score?:number}
export interface Totals {total:number;covered:number;applicable?:number;automaticSupported?:number;automaticCovered?:number;passed?:number;failed?:number;measured?:number;excluded?:number}
export const states={pending:'未执行',running:'执行中',completed:'已完成',error:'执行异常',unverified:'待核验',blocked:'已阻塞',excluded:'不适用'}
export const methods={automatic:'自动执行',manual:'人工执行',assisted:'Agent 辅助',external:'外部报告'}
export const verdicts={passed:'通过',failed:'未通过',measured:'仅测量'}
export const capabilities={supported:'已支持',partial:'部分支持',unlinked:'待关联',unsupported:'暂未支持'}
export const scenarios={none:'无共享长前缀',single:'单前缀 90%',multi:'多前缀 90%'}
export const naturalUnits:Record<string,string>={request_throughput:'req/s',output_throughput:'token/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}
export const fixedUnits:Record<string,string>={cacheHitRate:'比例 0–1',ttftMeanMs:'ms',ttftP95Ms:'ms',tpotMeanMs:'ms/token',tpotP95Ms:'ms/token',outputTokensPerSecond:'token/s',logicalTokensPerSecond:'token/s',requestsPerSecond:'req/s',outputTokensPerSecondPerCard:'token/s/卡'}
export const rampUnits={highestPassingConcurrency:'并发'}
export const metricUnits:Record<string,string>={...naturalUnits,...fixedUnits,...rampUnits}
export type Prefill=(row:import('./CaseCatalogPanel').CaseRow,threshold?:number)=>void
