import { createHash } from 'node:crypto'
import { mkdir, readdir, writeFile, realpath, open } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute, extname, basename } from 'node:path'

export const workbookLimit = 10 * 1024 * 1024
const hash = text => createHash('sha256').update(text).digest('hex')
export function evaluationProjects(ctx, root) {
  return {
    async resolve(owner, agent) {
      const session = agent?.session ?? ctx.sessions.get(owner)
      if (!session || session.id !== owner) throw new Error('请在当前已打开的 DSH 会话内访问测试工作台。')
      const directory = await realpath(session.header?.cwd || ctx.workingDirectory.get(session))
      const key = hash(process.platform === 'win32' ? directory.toLowerCase() : directory)
      return {key,directory,session}
    },
    async remember(key, owner) {
      const dir = join(root, key); await mkdir(dir,{recursive:true,mode:0o700})
      await writeFile(join(dir,encodeURIComponent(owner)), '', {mode:0o600})
    },
    async members(key) {
      try { return (await readdir(join(root,key))).map(decodeURIComponent) } catch(e) { if(e.code==='ENOENT') return []; throw e }
    },
  }
}
export async function projectWorkbook(directory, file) {
  if(typeof file !== 'string' || extname(file).toLowerCase()!=='.xlsx') throw new Error('请提供当前项目中的 .xlsx 文件，或从测试工作台上传。')
  const root = await realpath(directory), path = await realpath(resolve(root,file)), rel=relative(root,path)
  if(!rel || isAbsolute(rel) || rel.split(/[\\/]/)[0]==='..') throw new Error('仅能导入当前项目内的工作簿；项目外附件请从工作台上传。')
  const handle=await open(path,'r'); try {
    const stat=await handle.stat(); if(!stat.isFile() || stat.size>workbookLimit) throw new Error('仅支持不超过 10 MiB 的 .xlsx 文件。')
    const bytes=Buffer.alloc(stat.size+1); const {bytesRead}=await handle.read(bytes); if(bytesRead!==stat.size) throw new Error('文件读取不完整，请重试。'); return bytes.subarray(0,bytesRead)
  } finally {await handle.close()}
}

// An external path is never opened. Only a committed, own-session human upload
// can authorize a store read; text which happens to mention an attachment is not a grant.
export async function chatWorkbook(projectDir,file,agent,ctx,signal) {
  signal?.throwIfAborted()
  if(typeof file !== 'string' || file.length>4096 || extname(file).toLowerCase()!=='.xlsx') throw new Error('请选择当前项目或本会话中已上传的 .xlsx 文件。')
  const rel=relative(projectDir,resolve(projectDir,file))
  const inside=rel && !isAbsolute(rel) && rel.split(/[\\/]/)[0]!=='..'
  const simple=basename(file)===file && !/[\\/]/.test(file)
  // Explicit project paths never fall back to a basename match. Bare names prefer
  // a real uploaded reference; no attachment service is needed for project files.
  if(inside && !simple) return projectWorkbook(projectDir,file)
  const current=agent?.session?.id, store=ctx?.attachments, matches=new Map()
  if(current && ctx?.sessionQuery?.observeSession && store?.readFileStream) {
    const observation=await ctx.sessionQuery.observeSession(current,{signal,projectionMode:'none'})
    try {
      signal?.throwIfAborted()
      const start=observation.inheritedEventCount
      if(!Number.isSafeInteger(start) || start<0) throw new Error('不能确定本会话附件边界。')
      for(const ev of observation.events) {
        if(!Number.isSafeInteger(ev.seq) || ev.seq<start || ev.type!=='user/message' || ev.data?.role!=='user' || ev.data.source?.kind!=='user') continue
        for(const part of ev.data.content) {
          const ref=part.attachment
          if(part.type!=='file' || !ref || typeof ref.name!=='string' || /[\\/]/.test(ref.name) || extname(ref.name).toLowerCase()!=='.xlsx' || !/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId)) continue
          if(simple ? ref.name===file : isAbsolute(file) && store.fileHostPath?.(ref)===file) matches.set(ref.attachmentId,ref)
        }
      }
    } finally {observation[Symbol.dispose]()}
  }
  if(matches.size>1) throw new Error('本会话有多个同名附件，请指定对应附件的完整路径。')
  if(!matches.size) {
    if(inside) return projectWorkbook(projectDir,file)
    throw new Error('只能导入当前项目文件或本会话真实上传的附件。')
  }
  const [ref]=matches.values()
  if(!Number.isSafeInteger(ref.bytes) || ref.bytes<1 || ref.bytes>workbookLimit) throw new Error('仅支持不超过 10 MiB 的 .xlsx 文件。')
  const chunks=[]; let count=0
  for await(const chunk of store.readFileStream(ref,signal)) {
    signal?.throwIfAborted(); count+=chunk.byteLength
    if(!(chunk instanceof Uint8Array) || count>ref.bytes) throw new Error('附件超出已登记大小。')
    chunks.push(Buffer.from(chunk))
  }
  signal?.throwIfAborted()
  if(count!==ref.bytes) throw new Error('附件读取不完整。')
  return Buffer.concat(chunks,count)
}
