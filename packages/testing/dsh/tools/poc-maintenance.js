const text={type:'string',minLength:1,maxLength:1024}
const target={type:'string',pattern:'^ssh-[a-f0-9]{32}$',description:'当前会话已开启运维的 POC 评测机 target。'}
const output={schema:{type:'object',additionalProperties:true},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]}

export function registerMaintenanceTools(ctx,evaluator){
  function register(name,description,properties,required,execute,timeoutMs=30000){
    return ctx.tools.register({name,description,timeoutMs,output,
      parameters:{type:'object',properties:{target,...properties},required:['target',...required],additionalProperties:false},
      execute(args,{agent,signal}){
        const session=agent?.session
        const ops=evaluator.maintenance(session?.id,args.target)
        return execute(ops,args,signal,session)
      },
    })
  }
  const off=[
    register('poc_ssh_exec','在评测机执行短时非交互命令，补查 AISBench 环境；变更前须单独确认，禁止代跑正式评测。',{
      command:{...text,maxLength:16384},timeoutMs:{type:'integer',minimum:1000,maximum:120000},
    },['command'],(ops,args,signal)=>ops.exec(args,signal),135000),
    register('poc_ssh_scp','经确认用 SFTP 传输单个环境文件（≤64 GiB），父目录须存在，不覆盖。返回传输流 SHA-256，非远端回读。',{
      action:{type:'string',enum:['push','pull']},remotePath:{...text,description:'评测机绝对文件路径。'},
      localPath:{...text,description:'工作区内无链接的相对文件路径。pull 必填。'},
      body:{type:'string',maxLength:2097152,description:'push 时与 localPath 二选一，UTF-8 ≤2 MiB。'},
    },['action','remotePath'],(ops,args,signal,session)=>ops.transfer(args,session.header?.cwd||ctx.workingDirectory.get(session),signal),600000),
    register('run_poc_script','在评测机异步运行已审阅的 AISBench 环境准备脚本（工作目录为脚本所在目录）。start 需 path、sha256、confirmed:true；status 按 runId 查。跟踪中断不得盲目重跑。',{
      action:{type:'string',enum:['start','status']},path:{...text,description:'远端 .sh 绝对路径，脚本 ≤2 MiB。'},
      sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmed:{type:'boolean'},runId:text,
    },['action'],(ops,args,signal)=>ops.script(args,signal)),
  ]
  return ()=>{for(const dispose of off)dispose()}
}
