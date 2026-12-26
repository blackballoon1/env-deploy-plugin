import {StrictMode,useEffect,useState} from 'react'
import {TestMachines} from './TestMachines'
import {createRoot} from 'react-dom/client'
import {TestingPanel} from './TestingPanel'
import {PluginUpdates} from '../../../shared/PluginUpdates'
import {version} from '../../package.json'
import {appendDraft} from './draft-bridge'
import type {TargetMachine} from './evaluator-machine'
import './styles.css'
import './app.css'

function Workspace({sessionId}:{sessionId:string}){
  const [machines,setMachines]=useState<TargetMachine[]>([])
  return <div className="testing-app"><TestingPanel sessionId={sessionId} machines={machines}
    machineSettings={<><TestMachines sessionId={sessionId} onMachines={setMachines}/>
      <PluginUpdates kind="testing" version={version} sessionId={sessionId} appendDraft={appendDraft}/></>}
    refreshKey={machines.map(m=>m.target).join('|')}/></div>
}
function App(){
  const [sessionId,setSessionId]=useState('')
  useEffect(()=>{
    const origin=location.origin
    const receive=(e:MessageEvent)=>{
      if(e.origin!==origin||e.source!==parent||e.data?.type!=='model-testing:session'||typeof e.data.sessionId!=='string'||e.data.sessionId.length<1||e.data.sessionId.length>160)return
      setSessionId(e.data.sessionId)
    }
    addEventListener('message',receive);parent.postMessage({type:'model-testing:ready'},origin)
    return()=>removeEventListener('message',receive)
  },[])
  return sessionId?<Workspace key={sessionId} sessionId={sessionId}/>:<main role="status">等待 DSH 会话连接…</main>
}
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>)
