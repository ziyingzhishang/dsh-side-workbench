import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';

const DSH_APP = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const RUN = '/tmp/m2b-preflight-run';
const OUT = join(RUN, 'out');
const REPO = process.env.M2B_REPO || resolve(HERE, '../../../..');
const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (m) => console.log(m);
function check(id, label, cond, detail) { if (!cond) throw new Error(`FAIL ${id} ${label} ${detail ?? ''}`); log(`PASS ${id} ${label}${detail ? ' — ' + detail : ''}`); }
async function waitFor(fn, timeoutMs=20000, intervalMs=150, label='condition') { const end=Date.now()+timeoutMs; let last; while(Date.now()<end){ try{const v=await fn(); if(v) return v;}catch(e){last=e;} await sleep(intervalMs);} throw new Error('TIMEOUT '+label+(last?' — '+last.message:'')); }
function freePort(){return new Promise((res,rej)=>{const s=net.createServer();s.once('error',rej);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>res(port));});});}
function killTree(child){if(!child||child.exitCode!==null||child.signalCode)return;try{child.kill('SIGTERM');}catch{}}
async function waitChildGone(child, timeoutMs=6000){if(!child||child.exitCode!==null||child.signalCode)return;const exited=new Promise(r=>child.once('exit',r));await Promise.race([exited,sleep(timeoutMs)]);if(child.exitCode===null&&!child.signalCode){try{child.kill('SIGKILL');}catch{}await Promise.race([exited,sleep(2000)]);}}
class CDP {
  constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();this.contexts=new Map();this.console=[];ws.addEventListener('message',e=>this.onMessage(e));}
  static async open(url){const ws=new WebSocket(url);await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',()=>rej(new Error('CDP ws failed')),{once:true});});return new CDP(ws);}
  onMessage(e){const m=JSON.parse(String(e.data));if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);return;}if(m.method==='Runtime.executionContextCreated'){const c=m.params.context;if(c.auxData&&c.auxData.isDefault===false)return;this.contexts.set(c.id,{id:c.id,origin:c.origin,name:c.name});}else if(m.method==='Runtime.executionContextDestroyed'){this.contexts.delete(m.params.executionContextId);}else if(m.method==='Runtime.executionContextsCleared'){this.contexts.clear();}else if(m.method==='Runtime.consoleAPICalled'){this.console.push(m.params.args.map(a=>a.value||a.description||'').join(' '));}}
  send(method,params={}){return new Promise((res,rej)=>{const id=++this.seq;this.pending.set(id,{resolve:res,reject:rej});try{this.ws.send(JSON.stringify({id,method,params}));}catch(e){this.pending.delete(id);rej(e);}});}
  async evalContext(id,expression){const r=await this.send('Runtime.evaluate',{contextId:id,expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error('eval: '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value;}
  async findContext(prefix){for(const c of [...this.contexts.values()]){try{if(c.origin&&!c.origin.startsWith(prefix))continue;const href=await this.evalContext(c.id,'location.href');if(typeof href==='string'&&href.startsWith(prefix))return c.id;}catch{}}return null;}
  async eval(expression,timeoutMs=15000){return waitFor(async()=>{const id=await this.findContext(env.origin);if(!id)return null;try{const v=await this.evalContext(id,expression);return v===undefined?null:v;}catch{return null;}},timeoutMs,150,'page eval '+expression.slice(0,80));}
  async run(expression){const id=await this.findContext(env.origin);if(!id)throw new Error('no page context');return this.evalContext(id,expression);}
  close(){try{this.ws.close();}catch{}}
}
const env={dshPort:0,debugPort:0,origin:'',dshLog:'',run:''};
function makeProfile(home){
  const web=join(home,'profiles','web');mkdirSync(join(web,'node_modules','@local'),{recursive:true});
  const wb=join(env.repo,'packages/dsh-workbench'), hlp=join(env.repo,'packages/html-live-preview'), probe=join(HERE,'probe-plugin');
  writeFileSync(join(web,'package.json'),JSON.stringify({name:'dsh-profile-web',private:true,dependencies:{'@local/dsh-workbench':'link:'+wb,'@local/html-live-preview':'link:'+hlp,'@local/m2b-preflight-probe':'link:'+probe},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@local/dsh-workbench','@local/html-live-preview','@local/m2b-preflight-probe']}}},null,2)+'\n');
  for(const [name,dir] of [['dsh-workbench',wb],['html-live-preview',hlp],['m2b-preflight-probe',probe]]) symlinkSync(dir,join(web,'node_modules','@local',name),'dir');
}
function readWorkspace(home){try{const data=JSON.parse(readFileSync(join(home,'storages','workspace.json'),'utf8'));const id=data.global.defaultWorkspaceId;const ws=data.tables.workspaces[id];return{id,path:ws.path,sessions:ws.sessionIds};}catch{return null;}}
function startDsh(home){return new Promise((res,rej)=>{const child=spawn(DSH_APP,['--expose-internals',DSH_BIN,'--profile','web','--host','127.0.0.1','--port',String(env.dshPort),'--no-open'],{cwd:env.workspace,env:{...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','pipe','pipe']});let buf='';let settled=false;const onData=(c)=>{buf+=String(c);env.dshLog+=String(c);const m=buf.match(new RegExp('http://127\\.0\\.0\\.1:'+env.dshPort+'/\\?token=[A-Za-z0-9_-]+'));if(m&&!settled){settled=true;res({child,url:m[0]});}};child.stdout.on('data',onData);child.stderr.on('data',onData);child.once('error',e=>{if(!settled){settled=true;rej(e);}});child.once('exit',(code,signal)=>{if(!settled){settled=true;rej(new Error('DSH exited '+code+' '+signal+'\n'+buf.slice(-2000)));}});setTimeout(()=>{if(!settled){settled=true;child.kill('SIGKILL');rej(new Error('DSH url timeout\n'+buf.slice(-2000)));}},30000);});}
async function startChrome(profileDir){const child=spawn(CHROME,['--headless=new',`--remote-debugging-port=${env.debugPort}`,`--user-data-dir=${profileDir}`,'--no-first-run','--no-default-browser-check','--disable-gpu','--disable-background-networking','about:blank'],{stdio:['ignore','ignore','pipe']});let err='';child.stderr.on('data',c=>err+=c);await waitFor(async()=>{try{return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok;}catch{return false;}},15000,200,'chrome');const list=await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();const page=list.find(t=>t.type==='page');const cdp=await CDP.open(page.webSocketDebuggerUrl);await cdp.send('Runtime.enable');await cdp.send('Page.enable');await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});return{child,cdp};}
async function shot(cdp,name){const r=await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:true});writeFileSync(join(OUT,name),Buffer.from(r.data,'base64'));}
async function main(){
  rmSync(RUN,{recursive:true,force:true});mkdirSync(OUT,{recursive:true});
  env.repo=join(RUN,'repo');cpSync(join(REPO,'packages'),join(env.repo,'packages'),{recursive:true});
  env.workspace='/Users/xudong/Documents/deepseek-harness/default-workspace'; env.fixtureDir=join(env.workspace,'m2b-preflight-gate-20261222'); mkdirSync(env.fixtureDir,{recursive:true});
  writeFileSync(join(env.fixtureDir,'entry.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>入口预检</title><h1 id="title">入口预检页</h1><p id="note">只验证点击入口，不改产品代码。</p></html>\n');
  writeFileSync(join(env.fixtureDir,'other.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>未点击</title><h1>未被点击的文件</h1></html>\n');
  env.dshPort=await freePort();env.debugPort=await freePort();env.wbPort=await freePort();
  const idx=join(env.repo,'packages/dsh-workbench/index.js');let src=readFileSync(idx,'utf8');if(!src.includes('const DEFAULT_PORT = 45831;'))throw new Error('port constant missing');src=src.replace('const DEFAULT_PORT = 45831;',`const DEFAULT_PORT = ${env.wbPort};`);writeFileSync(idx,src);
  const home=join(RUN,'home');mkdirSync(home,{recursive:true});makeProfile(home);mkdirSync(join(RUN,'chrome'));env.home=home;
  log('start dsh...');let dsh=await startDsh(home);env.origin=`http://127.0.0.1:${env.dshPort}`;let chrome=await startChrome(join(RUN,'chrome'));const cdp=chrome.cdp;
  try{
    await cdp.send('Page.navigate',{url:dsh.url});await waitFor(async()=>{try{return await cdp.eval("document.readyState === 'complete' && !!document.body",30000);}catch{return false;}},35000,200,'page ready');
    await sleep(1200);
    // close first-run notice, then create the real session
    await waitFor(async()=>{const state=await cdp.run(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='继续'); if(b){b.click();return 'clicked';} if(document.body.innerText.includes('预览版说明')) return ''; const n=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='新建会话'||x.innerText.trim().startsWith('新会话')); return n?'ready':''; })()`);if(state==='clicked'){await sleep(800);return false;}return state==='ready';},25000,300,'dismiss notice');
    let ws=readWorkspace(home);
    if(!ws?.sessions?.length){await cdp.run(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='新建会话'||x.innerText.trim().startsWith('新会话')); if(b)b.click();return Boolean(b); })()`);}
    const wi=await waitFor(()=>{const w=readWorkspace(home);return w&&w.sessions.length?w:null;},10000,200,'session created');const sessionId=wi.sessions.at(-1);log('session '+sessionId+' workspace '+wi.path);
    check('P1','真实 DSH 会话已建立且 cwd 是临时工作区',resolve(wi.path)===resolve(env.workspace),wi.path);
    console.log('DIALOG '+await cdp.run(`JSON.stringify({dialogs:[...document.querySelectorAll('[role=dialog]')].length,buttons:[...document.querySelectorAll('button')].filter(b=>b.getAttribute('aria-label')?.includes('关闭')||b.innerText.trim()==='关闭').map(b=>({label:b.getAttribute('aria-label'),text:b.innerText.trim().slice(0,20)})).slice(0,20)})`));
    await cdp.run(`(() => { const dialog=document.querySelector('[role=dialog]'); if(dialog){ const b=[...dialog.querySelectorAll('button')].find(x=>/关闭|close/i.test((x.getAttribute('aria-label')||'')+' '+x.getAttribute('title','')+' '+x.innerText)); if(b){b.click();return true;} } return false; })()`);
    await sleep(600);
    console.log('AFTER_DISMISS '+await cdp.run(`JSON.stringify({dialog:!!document.querySelector('[role=dialog]'),tail:document.body.innerText.slice(-160)})`));
    await cdp.run(`(() => { const b=document.querySelector('button[aria-label="打开右侧边栏"]'); if(b)b.click(); return true; })()`);await sleep(800);
    const guide=await cdp.eval(`(() => { const b=document.querySelector('[data-sidebar-right-guide-entry="files"]'); if(b){b.click();return 'clicked';} return document.querySelector('[data-files-entry="file"]') ? 'tree' : ''; })()`,10000);
    log('files entry: '+guide);
    await waitFor(async()=>await cdp.eval(`!!document.querySelector('[data-files-entry]')`,15000),15000,200,'any file row');
    console.log('TREE ' + await cdp.run(`JSON.stringify([...document.querySelectorAll('[data-files-entry]')].slice(0,20).map(e=>({kind:e.getAttribute('data-files-entry'),path:e.getAttribute('data-files-path'),text:e.innerText.trim().slice(0,80)})))`));
    await cdp.run(`(() => { const row=[...document.querySelectorAll('[data-files-entry="directory"]')].find(e=>e.innerText.includes('m2b-preflight-gate-20261222')); row?.querySelector('button')?.click(); return !!row; })()`);
    await waitFor(async()=>await cdp.eval(`!!document.querySelector('[data-files-entry="file"][data-files-path$="entry.html"] button')`,15000),15000,200,'entry row');
    await shot(cdp,'01-workspace-file-before-click.png');
    const wsCheck=await cdp.run(`fetch('/api/m2b-preflight/session?id='+encodeURIComponent(${JSON.stringify(sessionId)})).then(r=>r.json())`);
    check('P2','Host 用 sessionId 能查得权威的当前会话与 cwd',wsCheck.ok&&wsCheck.found===true&&wsCheck.sessionId===sessionId&&resolve(wsCheck.cwd||'')===resolve(env.workspace),JSON.stringify(wsCheck));
    writeFileSync(join(OUT,'host-session.json'),JSON.stringify(wsCheck,null,2)+'\n');
    const pre=await cdp.run(`JSON.stringify({windows: window.__m2bProbeEvents||null, active: document.querySelector('[data-side-workbench-m2]')?'workbench':'other'})`);log('before click '+pre);
    // Click the actual file row, exactly the workspace click flow.
    await cdp.run(`(() => { const b=document.querySelector('[data-files-entry="file"][data-files-path$="entry.html"] button'); if(!b)return false; b.click(); return true; })()`);
    await sleep(2500);
    const diag=JSON.parse(await cdp.run(`JSON.stringify({events:window.__m2bProbeEvents||null,action:window.__m2bProbeAction||null,hlp:document.querySelectorAll('.hlp-body').length,hlpBar:document.querySelectorAll('.hlp-bar').length,iframes:[...document.querySelectorAll('iframe')].map(f=>({src:f.src.slice(0,140),cls:f.className,sandbox:f.getAttribute('sandbox')})),dataHtml:document.querySelectorAll('[data-html-live-preview]').length,dataTextState:[...document.querySelectorAll('[data-textpreview-state]')].map(e=>e.getAttribute('data-textpreview-state')),body:document.body.innerText.slice(-1800)})`));
    console.log('DIAG '+JSON.stringify(diag,null,2)); console.log('CONSOLE '+cdp.console.slice(-30).join('\n')); await shot(cdp,'99-diagnostic-after-click.png');
    writeFileSync(join(OUT,'diagnostic-after-click.json'),JSON.stringify({diag,console:cdp.console.slice(-80)},null,2)+'\n');
    const action=await waitFor(async()=>{const v=await cdp.run(`JSON.stringify(window.__m2bProbeAction||null)`);const x=JSON.parse(v);return x&&x.called?x:null;},20000,150,'probe action');
    writeFileSync(join(OUT,'probe-action.json'),JSON.stringify(action,null,2)+'\n');
    const events=JSON.parse(await cdp.run(`JSON.stringify(window.__m2bProbeEvents||[])`));writeFileSync(join(OUT,'probe-events.json'),JSON.stringify(events,null,2)+'\n');
    check('P3','文档预览接缝观察到被点击的 HTML 绝对路径与会话',action.absolutePath===join(env.fixtureDir,'entry.html')&&action.sessionId===sessionId,JSON.stringify({path:action.absolutePath,sessionId:action.sessionId}));
    check('P4','点击对应新的导航 revision，而不是恢复态 0',action.navigation.revision>0,'revision='+action.navigation.revision);
    check('P5','通过公开 tab.actions.openTab 调用现有 workbench 页成功',action.ok===true,JSON.stringify(action));
    await waitFor(async()=>await cdp.eval(`!!document.querySelector('[data-side-workbench-m2]')`,20000),20000,200,'workbench visible');
    const after=JSON.parse(await cdp.run(`JSON.stringify({workbench:!!document.querySelector('[data-side-workbench-m2]'),preview:!!document.querySelector('[data-html-live-preview]'),phase:document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-phase')||null,session:document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-session')||null,text:document.body.innerText.slice(0,1200)})`));
    writeFileSync(join(OUT,'after-open.json'),JSON.stringify(after,null,2)+'\n');
    check('P6','点击后原 HTML 预览被 workbench 原位替换（不是第二套预览）',after.workbench===true&&after.preview===false,JSON.stringify({workbench:after.workbench,preview:after.preview,phase:after.phase,session:after.session}));
    check('P7','现有共享案台绑定同一真实会话',after.session===sessionId,'session='+after.session);
    await sleep(1000);await shot(cdp,'02-after-click-workbench.png');
    writeFileSync(join(OUT,'summary.json'),JSON.stringify({ok:true,time:new Date().toISOString(),sessionId,workspace:env.workspace,ports:{dsh:env.dshPort,chrome:env.debugPort,workbench:env.wbPort},checks:['P1 session+cwd','P2 host session lookup','P3 seam observes path+session','P4 clicked navigation revision>0','P5 openTab(replaceTab) succeeds','P6 old preview replaced by workbench','P7 same session']},null,2)+'\n');
    log('PREFLIGHT OK');
  } catch(e) {writeFileSync(join(OUT,'failure.json'),JSON.stringify({error:String(e&&e.stack||e),log:env.dshLog.slice(-12000)},null,2));throw e;}
  finally{cdp.close();killTree(chrome?.child);killTree(dsh?.child);await Promise.all([waitChildGone(chrome?.child),waitChildGone(dsh?.child)]);writeFileSync(join(OUT,'dsh-log.txt'),env.dshLog);}
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);});
