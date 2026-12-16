import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {build} from 'esbuild'

const chrome=[process.env.CHROME_BIN,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&existsSync(p))
test('AIME 2024 / 2026 capability links remain distinct; execution is only confirmed in preview', {skip:chrome?false:'Set CHROME_BIN to run browser test'},async()=>{
  const dir=await mkdtemp(path.resolve('.capability-browser-'))
  try{
    await build({entryPoints:['test/fixtures/case-capability-browser.tsx'],outfile:path.join(dir,'bundle.js'),bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}})
    const html=path.join(dir,'index.html');await writeFile(html,'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="bundle.css"><div id="root"></div><script src="bundle.js"></script>')
    const {stdout,stderr}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',`--user-data-dir=${path.join(dir,'profile')}`,'--virtual-time-budget=10000','--dump-dom',pathToFileURL(html).href],{timeout:30000,maxBuffer:2**20})
    assert.equal(stdout.match(/<title>(.*?)<\/title>/)?.[1],'CAPABILITY PASS')
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200})}
})
