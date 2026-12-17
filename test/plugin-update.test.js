import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pluginUpdateResource} from '../packages/shared/plugin-update.js'

function release(version='0.1.2') {
  function pkg(name) {return {name,version,archive:`${name}-${version}.tgz`,sha256:'a'.repeat(64)}}
  return {version,tag:`ascend-v${version}`,plugins:{deployment:pkg('dsh-plugin-ascend-deploy'),testing:pkg('dsh-plugin-ascend-test')},changelog:['改进'],extra:true}
}
const origin='http://localhost:1234'
const get=(query='')=>new Request(origin+'/plugin-update'+query)
const post=(ignore,site=origin)=>new Request(get(),{method:'POST',headers:{origin:site,'content-type':'application/json'},body:JSON.stringify({ignore})})
async function profile(t){
  const dir=await mkdtemp(join(tmpdir(),'ascend-update-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

test('two Host bundles share a check; signed redirects and additional release fields are supported', async t=>{
  const dir=await profile(t)
  const deploy=pluginUpdateResource('0.1.0','deployment',dir)
  const other=await import('../packages/shared/plugin-update.js?second')
  const testing=other.pluginUpdateResource('0.1.1','testing',dir)
  const urls=['https://github.com/blackballoon1/env-deploy-plugin/releases/latest/download/latest.json','https://github.com/blackballoon1/env-deploy-plugin/releases/download/ascend-v0.1.2/latest.json','https://release-assets.githubusercontent.com/github-production-release-asset/abc?sig=secret']
  const mock=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.ok(options.signal)
    const index=urls.indexOf(url.href);assert.notEqual(index,-1)
    return index===2?Response.json(release()):Response.redirect(urls[index+1])
  })
  const [a,b]=await Promise.all([deploy(get('?url=http://example.org')),testing(get())])
  assert.deepEqual(await a.json(),{latest:'0.1.2',changelog:['改进'],version:'0.1.0'})
  assert.equal((await b.json()).version,'0.1.1')
  assert.equal(mock.mock.callCount(),3)
  assert.equal((await testing(post('0.1.2','https://example.org'))).status,403)
  assert.equal((await testing(post('0.1.3'))).status,400)
  assert.equal((await testing(post('x'.repeat(500)))).status,400)
  assert.deepEqual(await (await testing(post('0.1.2'))).json(),{ignored:'0.1.2'})
  globalThis[Symbol.for('ascend.plugin-update.v1')].clear()
  const reloaded=pluginUpdateResource('0.1.1','testing',dir)
  assert.equal((await (await reloaded(new Request('http://localhost:9876/plugin-update'))).json()).ignored,'0.1.2')
  assert.equal((await (await deploy(get())).json()).ignored,undefined)
  assert.equal(mock.mock.callCount(),3)
  mock.mock.mockImplementation(async()=>Response.json(release('0.1.3')))
  const latest=await (await reloaded(get('?manual=1'))).json()
  assert.equal(latest.latest,'0.1.3');assert.equal(latest.ignored,undefined)
})

test('automatic failures persist for 24h; manual check bypasses failure cache',async t=>{
  const dir=await profile(t)
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('secret')})
  let now=Date.now();t.mock.method(Date,'now',()=>now)
  const check=pluginUpdateResource('0.1.1','deployment',dir)
  assert.equal((await check(get())).status,503)
  globalThis[Symbol.for('ascend.plugin-update.v1')].clear()
  const next=pluginUpdateResource('0.1.1','testing',dir)
  now+=86400000-1
  assert.equal((await next(get())).status,503);assert.equal(mock.mock.callCount(),1)
  now++
  assert.equal((await next(get())).status,503);assert.equal(mock.mock.callCount(),2)
  mock.mock.mockImplementation(async()=>Response.json(release()))
  assert.equal((await next(get('?manual=1'))).status,200)
  assert.equal((await next(get())).status,200);assert.equal(mock.mock.callCount(),3)
})

test('reject offsite redirects, oversize bodies, invalid manifests and leaked diagnostics',async t=>{
  const check=pluginUpdateResource('0.1.1','testing',await profile(t))
  const mock=t.mock.method(globalThis,'fetch')
  const bad=release();bad.plugins.testing.sha256='secret'
  for(const response of [Response.redirect('https://release-assets.githubusercontent.com.example.org/secret'),new Response('x'.repeat(65537)),Response.json(bad),Response.json(release('1.0.1-rc')),Response.json({...release(),tag:'wrong'}),Response.json({...release(),changelog:[{}]})]){
    mock.mock.mockImplementation(async()=>response)
    const count=mock.mock.callCount()
    const result=await check(get('?manual=1'))
    assert.equal(result.status,503);assert.doesNotMatch(await result.text(),/secret/);assert.equal(mock.mock.callCount(),count+1)
  }
})
