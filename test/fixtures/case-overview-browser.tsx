import {createRoot} from 'react-dom/client'
import {CaseCatalogPanel,type Catalog} from '../../packages/testing/src/client/CaseCatalogPanel'
const catalog:Catalog={name:'active.xlsx',version:'v1',source:'uploaded',cases:Array.from({length:5000},(_,i)=>({id:`POC-${i+1}`,schema:'poc-v2',title:`验证项 ${i+1}`,module:i%2?'精度':'性能',kind:i%2?'accuracy':'performance',steps:'按说明执行',expectedResult:`验收值-${i+1}。`}))}
const coverage={modelConfig:'__project__',total:5000,applicable:4999,covered:1,failed:1,coveredIds:['POC-1'],rows:catalog.cases.map((c,i)=>({id:c.id,capability:i===5?'unlinked':'supported',state:i===2?'excluded':i?'pending':'completed',verdict:i?null:'failed'}))}
const wait=()=>new Promise(r=>setTimeout(r,60))
function check(ok:unknown,msg:string){if(!ok)throw Error(msg)}
const get=(s:string)=>document.querySelector<HTMLElement>(s)!
async function click(name:string){const el=[...document.querySelectorAll('button')].find(b=>b.textContent===name&&b.getClientRects().length);check(el&&!el.disabled,name);el!.click();await wait()}
async function set(label:string,value:string){const el=get(`[aria-label="${label}"]`);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));await wait()}
async function run(){
 let requests=0
 window.fetch=async url=>{if(String(url)==='./write-token')return Response.json({writeToken:'mock'});requests++;check(String(url).includes('action=preview'),'not a preview');return Response.json({...catalog,name:'new.xlsx',version:'v2'})}
 const host=get('#root');host.style.width='1150px';const root=createRoot(host)
 root.render(<CaseCatalogPanel catalog={catalog} coverage={coverage as any} sessionId="s" configs={[]} config="" setConfig={()=>{}} modelLabel={x=>x} onChange={()=>{}} onPrefill={()=>{}}/>);await wait()
 const count=()=>document.querySelectorAll('.case-active tbody tr').length
 const input=get('.poc-baseline-bar input[type=file]') as HTMLInputElement
 check(input&&count()===20&&!get('.case-inspector'),'initial')
 await click('未覆盖4998');check(get('.case-pagination span').textContent?.includes('4998')&&!get('tr[data-case="POC-3"]'),'excluded')
 await click('未通过1');check(count()===1&&get('tr[data-case="POC-1"]'),'failed')
 await click('待关联1');check(count()===1&&get('tr[data-case="POC-6"]'),'unlinked')
 await click('全部5000');await click('精度2500');await set('用例每页条数','100');await set('用例页码','24');await click('跳转');check(count()===100&&get('tbody tr').dataset.case==='POC-4602','jump')
 get('tbody tr:last-child button').click();await wait();check(get('.case-inspector').dataset.case==='POC-4800'&&get('.case-main').offsetWidth,'wide')
 await click('下一条');check(get('.case-inspector').dataset.case==='POC-4802','cross-page');await click('上一条');await click('返回列表')
 await set('搜索用例','验收值-4920。');check(count()===1,'full text');host.style.width='380px';get('tbody button').click();await wait();check(!get('.case-main').offsetWidth&&get('.case-inspector').offsetWidth,'narrow');await click('返回列表')
 const files=new DataTransfer();files.items.add(new File(['fixture'],'new.xlsx'));input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));await wait()
 check(get('.case-active[hidden]')&&document.querySelectorAll('.poc-draft-panel tbody tr').length===20,'preview isolation')
 await click('下一页');check(get('.poc-draft-panel tbody tr').dataset.case==='POC-21','preview page')
 get('.poc-draft-panel tbody button').click();await wait();check(!get('.poc-draft-panel .case-actions'),'preview executed')
 await click('收起预览');check(count()===1&&requests===1&&!get('.case-active[hidden]'),'preserve active')
 document.title='OVERVIEW PASS'
}
run().catch(e=>document.title='FAIL: '+e.message)
