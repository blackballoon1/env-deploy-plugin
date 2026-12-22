import type {EnvironmentSnapshot} from './EnvironmentCheck'

type Load={engine:string;testType:string;dataset?:string}
export function loadChecks(snapshot:EnvironmentSnapshot,load:Load){
  const row=snapshot.engines.find(r=>r.engine===load.engine)
  if(!row||row.unverified)return ['工具环境未核验']
  const issues:string[]=[]
  function check(label:string,value?:boolean|null){
    if(value!==true)issues.push(label+(value===false?'缺失或不符':'未核验'))
  }
  check('工作目录',row.cwd)
  check('模型配置',row.model)
  if(!row.version)issues.push(load.engine==='fixed'?'tokenizers 版本未确认':'工具版本未确认')
  if(load.engine==='fixed'){
    check('tokenizer.json',row.tokenizer)
    return issues
  }
  check('AISBench CLI',row.cli)
  for(const dep of row.dependencies??[])if(!dep.version)issues.push(dep.name+' 版本未确认')
  const item=row.datasets?.find(d=>d.id===load.dataset)
  if(!item)return [...issues,'题集未核验']
  const accuracy=load.testType==='accuracy',gsm=item.id==='gsm8k'
  if(!(accuracy?item.accuracy:item.performance))issues.push('该模式未启用')
  function split(label:string,state?:string){
    if(state!=='verified')issues.push(label+({missing:'缺失或不可读',mismatch:'版本或大小不符',present:'仅检查结构'}[state??'']??'未核验'))
  }
  if(accuracy||!gsm)check('题集模板',item.template)
  if(!accuracy||item.id==='aime2026')split('模板摘要',item.revision)
  if(item.parts?.some(p=>p.state!=='present'&&p.state!=='verified')){
    for(const p of item.parts)if(p.state!=='present')split(p.name,p.state)
  }else split('测试集',gsm&&accuracy?item.accuracyData:item.data)
  if(gsm&&!accuracy)split('训练集',item.train)
  return issues
}
