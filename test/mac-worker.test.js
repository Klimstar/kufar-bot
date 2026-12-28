import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as tg from '../telegram.js';

const worker=fileURLToPath(new URL('../mac-worker.js',import.meta.url));
function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'Kufar mac тест '));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}
function start(t,cwd,mode,preload='') {
  const args=preload?['--import','data:text/javascript,'+encodeURIComponent(preload)]:[];
  const child=spawn(process.execPath,[...args,worker,mode],{cwd,timeout:10000,env:{TMPDIR:tmpdir(),TEMP:tmpdir(),TMP:tmpdir()}});
  t.after(()=>{if(child.exitCode===null)child.kill()});
  let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  const done=once(child,'close').then(([code])=>({code,out,err}));
  return {child,done};
}
test('GUI uses shared Telegram pairing without TTY and without logging credentials',async t=>{
  assert.equal(typeof tg.pair,'function');
  const prev=process.cwd();t.after(()=>process.chdir(prev));const cwd=directory(t);process.chdir(cwd);
  const fake='777777:'+ 'x'.repeat(32);let link;
  const data=await tg.pair(fake,url=>link=url,async method=>{
    if(method==='getMe')return {id:777777,username:'TestBot'};
    if(method==='getWebhookInfo')return {url:''};
    if(method==='getUpdates')return [{update_id:3,message:{chat:{type:'private',id:5},from:{id:5},text:'/start '+new URL(link).searchParams.get('start')}}];
    assert.fail(method);
  });
  assert.ok(link.startsWith('https://t.me/TestBot?start='));assert.equal(data.OWNER_ID,5);
  assert.ok(existsSync(join(cwd,'.local/telegram.json')));
});
test('Mac helper: first run reports unpaired, invalid token never echoed, no login started',async t=>{
  const dir=directory(t);
  const a=start(t,dir,'status');const status=await a.done;
  assert.equal(status.code,0,status.err);assert.match(status.out,/unpaired/);
  const b=start(t,dir,'pair');b.child.stdin.write('sensitive-no-token\n');
  const result=await b.done;assert.equal(result.code,1);assert.doesNotMatch(result.err+result.out,/sensitive-no-token/);assert.match(result.out,/error/);
  assert.equal(existsSync(join(dir,'.local/telegram.json')),false);
});
test('Mac helper: launcher EOF cancels the running bot’s login signal and stops polling',async t=>{
  const mock=`import {registerHooks} from 'node:module';
    registerHooks({load(url,c,next){
      if(url.endsWith('/instance.js'))return {format:'module',shortCircuit:true,source:'export const lock=()=>({close(){}})'};
      if(!url.endsWith('/telegram.js'))return next(url,c);
      return {format:'module',shortCircuit:true,source:\`
        export const local=()=>({}),config=null,bindIdentity=null,pair=null;
        export async function run(cfg,report,signal){
          signal?.addEventListener('abort',()=>report('cancelled'));
          report('online');
          await new Promise(resolve=>process.once('SIGINT',resolve));
          report('stopped');
        }\`};
    }});`;
  const {child,done}=start(t,directory(t),'run',mock);
  await Promise.race([once(child.stdout,'data'),done.then(r=>{throw Error(JSON.stringify(r))})]);
  child.stdin.end();
  const result=await done;
  assert.equal(result.code,0,result.err);
  assert.match(result.out,/online[\s\S]*cancelled[\s\S]*stopped/);
});
test('Mac helper: stops when the launcher closes its pipe; second poller refused',async t=>{
  const dir=directory(t);
  const mock=`import {registerHooks} from 'node:module';registerHooks({load(url,c,next){if(!url.endsWith('/telegram.js'))return next(url,c);return {format:'module',shortCircuit:true,source:\`export const local=()=>({}), config=null, bindIdentity=()=>{},pair=null; export async function run(cfg,report){ report('online','TestBot'); await new Promise(resolve=>process.once('SIGINT',resolve)) }\`}}});`;
  const first=start(t,dir,'run',mock);
  const [event]=await Promise.race([once(first.child.stdout,'data'),first.done.then(r=>{throw Error(JSON.stringify(r))})]);assert.match(event.toString(),/online/);
  const second=await start(t,dir,'run',mock).done;assert.equal(second.code,1);assert.match(second.out,/уже запущен/);
  first.child.stdin.end();assert.equal((await first.done).code,0);
});
