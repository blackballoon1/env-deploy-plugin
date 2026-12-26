import type {BatchRecord} from './accuracy-queue'
import {suiteItem} from './report-model'

export const taskCode=(id:string)=>'#'+id.slice(0,8)

export function batchDescription(batch:BatchRecord){
  const datasets=[...new Set(batch.items.map(i=>i.dataset.toUpperCase()))]
  const suite=suiteItem(batch.items[0])
  if(!suite)return datasets.slice(0,3).join('、')+(datasets.length>3?' 等 '+datasets.length+' 个数据集':'')
  const levels=batch.items.map(i=>suiteItem(i)?.plan.concurrency).filter(n=>n!=null)
  return [suite.title,levels.length?'并发 '+levels.slice(0,5).join('/')+(levels.length>5?'…':''):''].filter(Boolean).join(' · ')
}
