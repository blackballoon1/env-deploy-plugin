/** Restricted SSH transport for the POC AISBench worker; no deployment SSH tools are exported. */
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
 function runWorker(target,{script,payload,interpreter='python3'},{signal}={}){signal?.throwIfAborted();if(typeof script!=='string'||script.length>2*1024*1024||!payload||typeof payload!=='object')throw Error('worker input invalid');if(interpreter!=='python3'&&(!interpreter.startsWith('/')||/[\x00-\x1f\x7f]/.test(interpreter)))throw Error('interpreter path invalid');const encoded=Buffer.from(JSON.stringify(payload)).toString('base64'),command=[interpreter,'-I','-c',script,encoded].map(shellQuote).join(' ');return execStream(channelFor(target,'normal'),command,{signal,openTimeout,closeTimeout})}
 return {enroll,runWorker,revoke(target){pool.close(sshConnectionKey(target),new Error('test target revoked'))},dispose(){pool.dispose()},stats:pool.stats}
}
