export function registerSoak(ctx,service){
  return ctx.tools.register({
    name:'run_poc_soak',description:'POC 裸机高并发长稳。plan 预览、start 确认执行、status 查看各节点最新采样及告警、attach 恢复跟踪、stop 确认停止。',
    parameters:{type:'object',additionalProperties:false,required:['action'],properties:{
      action:{type:'string',enum:['plan','start','status','attach','stop']},id:{type:'string'},
      planId:{type:'string'},confirmed:{type:'boolean'},config:{type:'object',additionalProperties:true,
        description:'plan 参数见 bare-metal-soak，含 target、nodes、url、model、file、parallel、output、seconds。'}
    }},
    output:{schema:{type:'object',additionalProperties:true},render:(_a,r)=>[{type:'text',text:JSON.stringify(r)}]},
    execute(input,{agent}){return service.action(agent?.session?.id,{...input,compact:true})}
  })
}
