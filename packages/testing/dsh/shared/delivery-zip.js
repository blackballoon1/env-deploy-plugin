// Small, deterministic ZIP32 archives of generated documents. No file paths
// from imported workbooks, compression libraries, or OS-specific APIs.
const utf8=new TextEncoder()
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0)
  return n
})
function crc32(bytes){
  let sum=0xffffffff
  for(const byte of bytes)sum=(sum>>>8)^table[(sum^byte)&255]
  return (sum^0xffffffff)>>>0
}
/** @param {Record<string,string|Uint8Array>} files */
export function storeZip(files){
  const entries=Object.entries(files).map(([path,data])=>{
    const name=utf8.encode(path)
    if(name.length>65535||path.startsWith('/')||/[\x00-\x1f\x7f]/.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:]/.test(part)))throw Error('无效的归档路径。')
    if(typeof data==='string')data=utf8.encode(data)
    if(!(data instanceof Uint8Array)||data.length>0xffffffff)throw Error('无效的归档内容。')
    return {name,data,crc:crc32(data),offset:0}
  })
  const size=entries.reduce((sum,e)=>sum+76+2*e.name.length+e.data.length,22)
  if(entries.length>65535||size>96*1024*1024)throw Error('归档过大，请缩小筛选范围。')
  const out=new Uint8Array(size),view=new DataView(out.buffer)
  let pos=0
  const u16=n=>{view.setUint16(pos,n,true);pos+=2}
  const u32=n=>{view.setUint32(pos,n,true);pos+=4}
  const append=bytes=>{out.set(bytes,pos);pos+=bytes.length}
  function header(e){
    u16(20);u16(0x800);u16(0);u16(0);u16(33);u32(e.crc);u32(e.data.length);u32(e.data.length);u16(e.name.length);u16(0)
  }
  for(const e of entries){e.offset=pos;u32(0x04034b50);header(e);append(e.name);append(e.data)}
  const start=pos
  for(const e of entries){u32(0x02014b50);u16(20);header(e);u16(0);u16(0);u16(0);u32(0);u32(e.offset);append(e.name)}
  const length=pos-start
  u32(0x06054b50);u16(0);u16(0);u16(entries.length);u16(entries.length);u32(length);u32(start);u16(0)
  return out
}
