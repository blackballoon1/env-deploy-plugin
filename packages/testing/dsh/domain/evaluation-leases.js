// Owned by one Host service. The batch holds both resources across item gaps.
export function createEvaluationLeases() {
  const held=new Set()
  return function reserve(scope, machine, model) {
    const host=scope.location==='local'?'local':`ssh:${(machine?.hostname||scope.target).toLowerCase().replace(/\.$/,'')}`
    const keys=[host,`model:${scope.modelConfig}`]
    if(scope.performance?.suite?.serviceUrl)keys.push('origin:'+scope.performance.suite.serviceUrl)
    if(model?.endpoint)keys.push(`origin:${model.endpoint}`)
    if(keys.some(key=>held.has(key)))throw Error('评测机或模型服务正在执行其他任务，请在任务结束后重新确认。')
    keys.forEach(key=>held.add(key))
    let released=false
    return ()=>{
      if(released)return
      released=true
      keys.forEach(key=>held.delete(key))
    }
  }
}
