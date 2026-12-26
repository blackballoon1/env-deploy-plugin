const CONNECT_TIMEOUT_MS=15000
export function createSsh2ConnectionConfig(){
  return (target,enrollmentCredential)=>{
    const {hostname:host,user,port}=target,credential=enrollmentCredential??target.readCredential?.()
    if(!credential)throw Error('Test evaluator requires an explicitly registered credential.')
    return {
      options:{host,port,username:user,readyTimeout:CONNECT_TIMEOUT_MS,keepaliveInterval:15000,keepaliveCountMax:3,
        ...(target.verifyHost&&{hostHash:'sha256',hostVerifier:target.verifyHost}),...credential},
      failure(error){return new Error(`Test SSH connection failed: ${host}:${port}`,{cause:error})}
    }
  }
}
