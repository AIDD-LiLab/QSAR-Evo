import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import test from 'node:test'
// No model/network access: this exercises installed native jobs using synthetic Python only.
// In the repository, defaults target its production module. External reviewers may
// point QSAR_NATIVE_REVIEW_REPO/MODULE at an isolated unapplied draft.
test('managed Python background lifecycle preserves ownership, cancellation and real terminal evidence', {skip:process.platform!=='win32',timeout:120000}, async t=>{
const REPO=process.env.QSAR_NATIVE_REVIEW_REPO??path.resolve(import.meta.dirname,'..')
const PYTHON=[process.env.QSAR_TEST_PYTHON,'C:/ProgramData/anaconda3/python.exe'].filter(Boolean).find(p=>fs.existsSync(p))
if(!PYTHON){t.skip('Set QSAR_TEST_PYTHON to a local Python interpreter for native background coverage.');return}
const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'qsar-python-background-native-'))
const originalEnvironment=new Map(['AUTOQSAR_SAFE_MODE','DSH_TELEMETRY_DISABLED','DSH_HOME','AUTOQSAR_HOME','AUTOQSAR_DESKTOP_PLUGIN','AUTOQSAR_CAPTURE_PLUGIN'].map(k=>[k,process.env[k]]))
const originalFetch=globalThis.fetch
const originalHttp={request:http.request,get:http.get},originalHttps={request:https.request,get:https.get},originalTls=tls.connect
const HOME=path.join(ROOT,'home'),WORK=path.join(ROOT,'workspace')
fs.mkdirSync(WORK)
const result={started_at:new Date().toISOString(),root:ROOT,home:HOME,workspace:WORK,network_attempts:0,model_requests:[],checks:[],pid_checks:[],errors:[]}
const save=()=>fs.writeFileSync(path.join(ROOT,'result.json'),JSON.stringify(result,null,2)+'\n')
const output=(name,detail={})=>{result.checks.push({name,...detail});t.diagnostic(JSON.stringify({check:name,...detail}));save()}
const pause=ms=>new Promise(r=>setTimeout(r,ms))
async function bounded(promise,label,ms=15000){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Timed out: '+label)),ms)})])}finally{clearTimeout(timer)}}
async function until(fn,label,ms=15000){const stop=Date.now()+ms;while(!fn()){if(Date.now()>stop)throw new Error('Timed out: '+label);await pause(20)}}
const live=pid=>{try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}}
const ownPids=new Set(), handles=[]
let runtime,ctx,call=0,childSerial=0
const provider='native-background-offline-fixture'
process.env.AUTOQSAR_SAFE_MODE='1'
process.env.DSH_TELEMETRY_DISABLED='1'
process.env.DSH_HOME=HOME;process.env.AUTOQSAR_HOME=HOME
for(const k of ['AUTOQSAR_DESKTOP_PLUGIN','AUTOQSAR_CAPTURE_PLUGIN'])delete process.env[k]
const denyNetwork=(kind)=>{result.network_attempts++;throw new Error('Network client forbidden in native fixture: '+kind)}
globalThis.fetch=async()=>denyNetwork('fetch')
for(const [kind,mod] of [['http',http],['https',https]])for(const method of ['request','get'])mod[method]=()=>denyNetwork(kind+'.'+method)
const originalSocketConnect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
 const normalized=Array.isArray(args[0])?args[0]:args
 const first=normalized[0]
 const ipcPath=typeof first==='string'?first:first?.path
 if(typeof ipcPath==='string'&&ipcPath.startsWith('\\\\.\\pipe\\'))return originalSocketConnect.apply(this,args)
 return denyNetwork('net.Socket.connect')
}
tls.connect=()=>denyNetwork('tls.connect')
syncBuiltinESMExports()
const {createPythonExecutionTool}=await import(pathToFileURL(process.env.QSAR_NATIVE_REVIEW_MODULE??path.join(REPO,'src/autoqsar/python-execution.js')))
const {runAutoqsar}=await import(pathToFileURL(path.join(REPO,'config/autoqsar-runtime.mjs')))
const {dispatchResearchRole}=await import(pathToFileURL(path.join(REPO,'src/autoqsar/role-runtime.js')))
const {getResearchStore}=await import(pathToFileURL(path.join(REPO,'src/autoqsar/research-store.js')))
const {getRecorder}=await import(pathToFileURL(path.join(REPO,'src/autoqsar/recorder.js')))
const {LlmAdapter,createUserMessage}=await import(pathToFileURL(path.join(REPO,'node_modules/@deepseek-ai/dsh-llm/lib/index.js')))
const nativeName='review_future_python_background'
let scriptedProjectMode=false, projectParentId=null, scriptedJobId=null
const steps=new Map()
class Offline extends LlmAdapter {
 async *stream(options){
  const entry={at:new Date().toISOString(),session:options.sessionId,purpose:options.purpose??null};result.model_requests.push(entry)
  let action='Offline fixture acknowledgement; no research action.'
  const agent=ctx.agents.get(options.sessionId)
  if(scriptedProjectMode&&!options.purpose){
   const step=steps.get(options.sessionId)??0;steps.set(options.sessionId,step+1)
   if(options.sessionId===projectParentId){
    if(step===0)action=['qsar_execute',{description:'Synthetic background lifecycle cancellation',prompt:'Synthetic lifecycle fixture only: run project-tree.py using the fixture managed Python tool, then collect that same job. This is not a modeling experiment.'}]
   } else if(agent?.session.header.parentSession===projectParentId){
    if(step===0)action=[nativeName,{executable:PYTHON,script:'project-tree.py',run_in_background:true}]
    else if(step===1){
     const job=ctx.jobs.list(agent).find(j=>j.status==='running');assert.ok(job,'project child has a real running job');scriptedJobId=job.id
     action=['job_output',{job_id:job.id,wait:true,timeout_ms:30000}]
    }
   }
  }
  if(Array.isArray(action)){
   const id='fixture-call-'+(++call)
   yield {type:'block-start',index:0,blockType:'tool-call',id,name:action[0]}
   yield {type:'block-end',index:0,block:{type:'tool-call',id,name:action[0],arguments:JSON.stringify(action[1])}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
  }else{
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'block-end',index:0,block:{type:'text',text:action}}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
}
const pythonArgs=script=>({executable:PYTHON,script,run_in_background:true})
async function tool(agent,name,args){return ctx.tools.execute({name,arguments:args,agent,callId:'manual-'+(++call),rootCallId:'manual-root-'+call,signal:new AbortController().signal})}
async function create(parent,id){
 const handle=await(parent?.ctx??ctx).agents.create({sessionId:id??'fixture-child-'+(++childSerial),meta:{cwd:WORK,agentPreset:'autoqsar-evo',...(parent?{parentSession:parent.id,origin:'subagent',delegationDepth:1}:{})},agentOptions:{provider,model:'local-scripted-only',maxTokens:1024},setup:agentCtx=>ctx.agentPresets.mount(agentCtx,'autoqsar-evo').then(()=>undefined)})
 handles.push(handle);return handle
}
async function child(parent){return dispatchResearchRole(parent.agent,'execute',()=>create(parent.agent))}
function watch(agent){
 const counts={followup:0,inject:0}
 for(const method of ['followup','inject']){const original=agent[method].bind(agent);agent[method]=(...args)=>{counts[method]++;return original(...args)}}
 return counts
}
function treeScript(name,pidFile){
 fs.writeFileSync(path.join(WORK,name),`import os,sys,time,json,subprocess\nfrom pathlib import Path\nready=Path(${JSON.stringify(pidFile+'.child.ready')})\nif len(sys.argv)>1 and sys.argv[1]=='--child':\n    ready.write_text(str(os.getpid()))\n    time.sleep(120)\nelse:\n    log=open(${JSON.stringify(pidFile+'.child.log')},'wb')\n    c=subprocess.Popen([sys.executable,__file__,'--child'],stdout=log,stderr=log)\n    deadline=time.monotonic()+5\n    while not ready.exists() and c.poll() is None and time.monotonic()<deadline: time.sleep(0.02)\n    Path(${JSON.stringify(pidFile)}).write_text(json.dumps({'parent':os.getpid(),'child':c.pid,'child_returncode':c.poll(),'child_ready':ready.exists()}))\n    print('SYNTHETIC_TREE_READY',flush=True)\n    time.sleep(120)\n`)
}
async function readPids(file){const p=path.join(WORK,file);await until(()=>fs.existsSync(p),'synthetic process pid receipt');const receipt=JSON.parse(fs.readFileSync(p));const ids={parent:receipt.parent,child:receipt.child};result.pid_checks.push({receipt,file});for(const id of Object.values(ids)){if(live(id))ownPids.add(id)}assert.equal(receipt.child_ready,true,JSON.stringify(receipt));assert.equal(receipt.child_returncode,null,JSON.stringify(receipt));for(const id of Object.values(ids))assert.ok(live(id),'pid must be alive: '+id);return ids}
async function gone(ids,label){await until(()=>Object.values(ids).every(id=>!live(id)),label,10000);result.pid_checks.push({label,pids:ids,all_terminated:true});for(const id of Object.values(ids))ownPids.delete(id)}
try{
 const fixtureRecorder=getRecorder({store:getResearchStore({home:HOME}),fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({choices:[{message:{content:'{"status":"skip","records":[]}'}}]})})})
 fixtureRecorder.configure({baseUrl:'http://fixture.invalid/v1',model:'local-memory-fixture',authMode:'none'})
 runtime=await runAutoqsar({home:HOME});ctx=runtime.ctx
 await ctx.plugin({inject:['llm'],apply(context){context.llm.registerAdapter([provider],new Offline())}})
 const original=createPythonExecutionTool(ctx);ctx.tools.register({...original,name:nativeName})
 const store=getResearchStore({home:HOME})
 const project=store.createProject({name:'Native background fixture only',workspace:WORK,metrics:[{name:'MAE',direction:'minimize',description:'No scientific measurement is made'}]})
 const parent=await create(null,'fixture-main')
 const one=await child(parent),two=await child(parent)
 const chain=[]
 ctx.tools.guard(exec=>{if(exec.name===nativeName||exec.name==='pwsh')chain.push({name:exec.name,callId:exec.callId,rootCallId:exec.rootCallId,agent:exec.agent?.id,parent:exec.parent,token:exec.token});return undefined})
 // Completed actual process, collected terminal code and exact unicode argv.
 fs.writeFileSync(path.join(WORK,'success.py'),'import time,sys,json\ntime.sleep(0.5)\nprint(json.dumps(sys.argv[1:],ensure_ascii=False))\nsys.exit(7)\n')
 const start=await tool(one.agent,nativeName,{...pythonArgs('success.py'),args:['','a b','\u4e2d\u6587',"x'quoted",'$()']})
 assert.equal(start.isError,false,JSON.stringify(start));assert.equal(start.value.status,'started');assert.ok(start.value.job_id);assert.equal(start.value.phases[1].exit_code,undefined)
 const final=await tool(one.agent,'job_output',{job_id:start.value.job_id,wait:true,timeout_ms:15000})
 assert.equal(final.isError,false,JSON.stringify(final));assert.equal(final.value.job.status,'completed');assert.equal(final.value.job.detail,'exit code: 7');assert.deepEqual(JSON.parse(final.value.text.trim()),['','a b','\u4e2d\u6587',"x'quoted",'$()'])
 const outer=chain.find(v=>v.name===nativeName),nested=chain.filter(v=>v.name==='pwsh')
 assert.equal(nested.length,2);for(const n of nested){assert.equal(n.agent,one.agent.id);assert.equal(n.rootCallId,outer.rootCallId);assert.equal(n.parent,outer.token)}
 output('native started acknowledgement, exact arguments and terminal exit preserved',{status:final.value.job.status,detail:final.value.job.detail,job:start.value.job_id,text:final.value.text})
 // Native ownership fences; no attempted process kill by other session.
 for(const name of ['job_output','job_kill']){const deny=await tool(two.agent,name,{job_id:start.value.job_id});assert.equal(deny.isError,true);assert.match(JSON.stringify(deny),/another session/)}
 output('native cross-owner output and kill rejected')
 // A malformed script cannot execute any of its body, or allocate a background job.
 fs.writeFileSync(path.join(WORK,'syntax-bad.py'),'from pathlib import Path\nPath("BAD_BODY_RAN").write_text("bad")\ns = "unterminated\n')
 const jobsBefore=ctx.jobs.list(one.agent).length
 const bad=await tool(one.agent,nativeName,pythonArgs('syntax-bad.py'))
 assert.equal(bad.isError,false);assert.equal(bad.value.status,'syntax_error');assert.equal(bad.value.ran_script,false);assert.equal(fs.existsSync(path.join(WORK,'BAD_BODY_RAN')),false);assert.equal(ctx.jobs.list(one.agent).length,jobsBefore)
 output('native syntax failure starts no body or job')
 // Positive control: no waiter, so native completion must actually wake idle owner.
 const positive=await child(parent);const notices=watch(positive.agent)
 fs.writeFileSync(path.join(WORK,'notice.py'),'import time\ntime.sleep(0.5)\nprint("POSITIVE_NOTICE")\n')
 const pos=await tool(positive.agent,nativeName,pythonArgs('notice.py'));assert.equal(pos.isError,false)
 await until(()=>notices.followup===1,'positive background completion wake')
 await positive.agent.whenIdle()
 assert.equal(notices.followup,1);assert.ok(result.model_requests.some(r=>r.session===positive.agent.id),'positive control ran a real local scripted model turn')
 output('positive control proves native unreported completion wake path is active',{notices,requests:result.model_requests.filter(r=>r.session===positive.agent.id).length})
 // job_kill, no pending wait: kill must suppress completion wake and kill descendants.
 const killer=await child(parent),killNotices=watch(killer.agent)
 treeScript('kill-tree.py','kill-pids.json')
 const k=await tool(killer.agent,nativeName,pythonArgs('kill-tree.py'));assert.equal(k.isError,false,JSON.stringify(k));const kp=await readPids('kill-pids.json')
 const killed=await tool(killer.agent,'job_kill',{job_id:k.value.job_id});assert.equal(killed.isError,false,JSON.stringify(killed))
 await until(()=>ctx.jobs.list(killer.agent).find(j=>j.id===k.value.job_id)?.status==='killed','native killed terminal state');await gone(kp,'job_kill process-tree exit')
 assert.deepEqual(killNotices,{followup:0,inject:0});assert.equal(result.model_requests.filter(r=>r.session===killer.agent.id).length,0)
 output('native job_kill terminates Python parent and child without completion wake',{notices:killNotices,pids:kp})
 // Owner lifecycle disposal, not just unregister or aborting a completed launch call.
 const disposed=await child(parent),disposeNotices=watch(disposed.agent)
 treeScript('dispose-tree.py','dispose-pids.json')
 const d=await tool(disposed.agent,nativeName,pythonArgs('dispose-tree.py'));assert.equal(d.isError,false,JSON.stringify(d));const dp=await readPids('dispose-pids.json')
 await bounded(disposed.dispose(),'owner disposal');await gone(dp,'owner-dispose process-tree exit')
 assert.equal(ctx.jobs.list(disposed.agent).length,0);assert.deepEqual(disposeNotices,{followup:0,inject:0});assert.equal(result.model_requests.filter(r=>r.session===disposed.agent.id).length,0)
 output('native owner disposal awaits process-tree termination and removes jobs without wake',{notices:disposeNotices,pids:dp})
 // Real project/role cancellation with an in-process free scripted provider.
 treeScript('project-tree.py','project-pids.json')
 const main=await create(null,'fixture-project-cancel-main');projectParentId=main.agent.id;scriptedProjectMode=true
 store.setLoop(project.id,{enabled:true,restart:true,max_rounds:1,max_dispatches:4,max_minutes:5,owner_session_id:main.agent.id,initial_prompt:'Run the synthetic lifecycle fixture only.'})
 main.agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Run the synthetic lifecycle fixture only.'}]}))
 const pp=await readPids('project-pids.json');await until(()=>scriptedJobId!==null,'project child waiting on owned job')
 const projectChild=ctx.agents.list().find(a=>a.session.header.parentSession===main.agent.id)
 assert.ok(projectChild,'actual application-dispatched specialist exists');const projectNotices=watch(projectChild)
 const requestCount=result.model_requests.length;result.project_stop={requests_before:requestCount}
 store.setLoop(project.id,{enabled:false})
 await bounded(main.agent.whenIdle(),'project stop');await gone(pp,'public project stop process-tree exit')
 await until(()=>ctx.jobs.list(projectChild).length===0,'cancelled specialist jobs removed')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(store.loopStatus(project.id).enabled,false);assert.equal(Boolean(store.loopStatus(project.id).should_continue),false)
 result.project_stop={...result.project_stop,requests_after:result.model_requests.length,notices:projectNotices,loop_status:store.loopStatus(project.id),remaining_owned_jobs:ctx.jobs.list(projectChild).length};assert.deepEqual(projectNotices,{followup:0,inject:0});assert.equal(result.model_requests.length,requestCount)
 output('public project stop cancels real dispatched child and owned job without restarting model',{notices:projectNotices,pids:pp,requests_before_stop:requestCount,requests_after_stop:result.model_requests.length})
 scriptedProjectMode=false
 assert.equal(result.network_attempts,0);result.status='passed';output('all network attempts zero; no paid model, training or research data accessed')
}catch(error){result.status='failed';result.errors.push({message:error.message,stack:error.stack});result.child_logs=Object.fromEntries(fs.readdirSync(WORK).filter(n=>n.endsWith('.child.log')).map(n=>[n,fs.readFileSync(path.join(WORK,n),'utf8')]));t.diagnostic(error.stack)}
finally{
 for(const handle of handles.reverse()){try{await bounded(handle.dispose(),'fixture cleanup')}catch(e){result.errors.push({cleanup:e.message})}}
 for(const pid of ownPids){try{if(live(pid))execFileSync('C:/Windows/System32/taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});result.pid_checks.push({cleanup_pid:pid,terminated:!live(pid)})}catch(e){result.errors.push({cleanup_pid:pid,message:e.message})}}
 try{await runtime?.shutdown.shutdown(result.status==='passed'?0:1)}catch(e){result.errors.push({shutdown:e.message})}
 if(result.errors.length||result.pid_checks.some(p=>p.terminated===false)){result.status='failed'}
 result.finished_at=new Date().toISOString();save()
 globalThis.fetch=originalFetch;Object.assign(http,originalHttp);Object.assign(https,originalHttps);net.Socket.prototype.connect=originalSocketConnect;tls.connect=originalTls;syncBuiltinESMExports()
 for(const [k,v] of originalEnvironment){if(v===undefined)delete process.env[k];else process.env[k]=v}
 t.diagnostic(JSON.stringify({status:result.status,checks:result.checks.length,network_attempts:result.network_attempts,project_stop:result.project_stop,errors:result.errors}))
 if(result.status==='passed')fs.rmSync(ROOT,{recursive:true,force:true});else t.diagnostic('Failed native fixture preserved at '+ROOT)
}

assert.equal(result.status,'passed',JSON.stringify(result.errors))
assert.equal(result.checks.length,8)
assert.equal(result.network_attempts,0)
})
