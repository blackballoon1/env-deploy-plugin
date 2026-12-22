/** POC workers and separately granted maintenance share the evaluator connection pool. */
import {execStream} from './ssh2-exec-channel.js'
import {createConnectionPool} from './ssh-connection-pool.js'
import {createSsh2ConnectionConfig} from './ssh2-connection-config.js'
import {waitFor} from './ssh2-operation.js'
async function loadSsh2(){const loaded=await import('ssh2'),Client=loaded.Client??loaded.default?.Client;if(typeof Client!=='function')throw Error('ssh2 Client unavailable');return{Client}}
const shellQuote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'"
export function sshConnectionKey({hostname,user,port,connectionId}){return JSON.stringify([user,hostname,port,connectionId])}
export function createSsh2Backend({quota={},createClient=async()=>new(await loadSsh2()).Client()}={}){
 const{openTimeout,closeTimeout,...admission}=quota,pool=createConnectionPool({...admission,createClient}),connectionConfig=createSsh2ConnectionConfig()
 function channelFor(target,purpose){const key=sshConnectionKey(target);return signal=>pool.acquireChannel(key,()=>connectionConfig(target),purpose,signal)}
 async function enroll(target,credential,{signal,commit=()=>({connection:target})}={}){signal?.throwIfAborted();const pending=Symbol(),config=connectionConfig(target,credential),lease=pool.acquire(pending,()=>config);try{await waitFor(lease.client,signal);signal?.throwIfAborted();const result=commit();pool.reuse(pending,sshConnectionKey(result.connection));return result.record}catch(error){pool.close(pending,error);throw error}finally{lease.release()}}
 function runWorker(target,{script,payload,interpreter='python3',inspectOnly=false},{signal}={}){signal?.throwIfAborted();if(typeof script!=='string'||script.length>2*1024*1024||!payload||typeof payload!=='object')throw Error('worker input invalid');if(interpreter!=='python3'&&(!interpreter.startsWith('/')||/[\x00-\x1f\x7f]/.test(interpreter)))throw Error('interpreter path invalid');const encoded=Buffer.from(JSON.stringify(payload)).toString('base64'),command=[interpreter,'-I',...(inspectOnly?['-B','-S']:[]),'-c',script,encoded].map(shellQuote).join(' ');return execStream(channelFor(target,'normal'),command,{signal,openTimeout,closeTimeout})}
 async function requestStabilityStop(target,{runId,sessionId,port,signal}={}){
  signal?.throwIfAborted()
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId??'')||typeof sessionId!=='string'||!Number.isSafeInteger(port)||port<1||port>65535)throw Error('长稳停止目标无效。')
  const script="import os,sys,uuid\nu=str(uuid.UUID(sys.argv[1]))\np='/tmp/dsh-stability-'+u+'.stop'\nfd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0),0o600)\nos.write(fd,b'stop')\nos.close(fd)\nprint('{\\\"accepted\\\":true}')"
  const lease=await channelFor(target,'normal')(signal)
  try{
   lease.checkOpen();const client=await lease.client;lease.checkOpen()
   const channel=await new Promise((resolve,reject)=>client.exec(['python3','-I','-c',script,runId].join(' '),(error,ch)=>error?reject(error):resolve(ch)))
   let output='',failure
   const finished=new Promise((resolve,reject)=>{
    channel.on('data',chunk=>{output+=String(chunk);if(output.length>512)channel.close()})
    channel.stderr.on('data',()=>{})
    channel.once('error',reject)
    channel.once('close',resolve)
   })
   channel.end()
   let timer
   try{await Promise.race([finished,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SSH stop request timed out')),10_000)})])}finally{clearTimeout(timer)}
   if(output.trim()!=='{"accepted":true}')failure=Error('SSH stop marker creation was not confirmed')
   if(failure)throw failure
  }finally{lease.release()}
  return {accepted:true}
 }
 return {enroll,runWorker,requestStabilityStop,maintenanceChannel:target=>channelFor(target,'normal'),revoke(target){pool.close(sshConnectionKey(target),new Error('test target revoked'))},dispose(){pool.dispose()},stats:pool.stats}
}
