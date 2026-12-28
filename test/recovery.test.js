import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Bot } from '../bot.js';
import * as browser from '../browser.js';
import { ad } from '../search.js';

const item=ad({subject:'iPhone 15 Pro',type:'sell',category:17010,account_id:'abc',ad_id:1234,company_ad:false,price_byn:155000});
const rotating=(account_id,name='Продавец',ad_id=1234)=>ad({subject:'iPhone 15 Pro',type:'sell',category:17010,account_id,ad_id,company_ad:false,price_byn:155000,account_parameters:[{p:'name',v:name}],message_id:'revision-'+ad_id});
test('смена псевдонима API: проверка профиля нужна, один продавец не получает повтор',async()=>{
 let id=1234,clicks=0;
 const {bot,arm,say,log}=fixture({find:async()=>[rotating('old','Продавец',id)],lookup:async()=>rotating('fresh','Продавец',id),send:async(a,t,ok)=>{if(await ok('profile:stable'))clicks++;else throw Error('отмена')}});
 await arm();await bot.tick(true);await bot.dispatch();assert.equal(clicks,1);assert.equal(bot.sql('select seller from offers').get().seller,'profile:stable');
 id++;await say('/auto 1');const data=log.at(-1).keys[0][1];await bot.receive({callback_query:{data,message:{chat:{id:7,type:'private'}},from:{id:7}}});await bot.tick(true);
 bot.db.exec('UPDATE rules SET last_send=0');await bot.dispatch();
 assert.equal(clicks,1);bot.db.close();
});
test('неизвестный профиль или смена имени не разрешают отправку при новом account_id',async()=>{
 for(const name of ['Другой','Продавец']){
 let clicks=0;const {bot,arm}=fixture({find:async()=>[rotating('a')],lookup:async()=>rotating('b',name),send:async(a,t,ok)=>{if(await ok(name==='Другой'?'profile:other':undefined))clicks++}});
 await arm();await bot.tick(true);await bot.dispatch();assert.equal(clicks,0);bot.db.close();
 }
});
function fixture(opts={}) {
 const log=[];
 const bot=new Bot({file:':memory:',owner:7,notify:async(t,keys)=>log.push({t,keys}),find:async()=>[item],lookup:async()=>item,...opts});
 const chat={type:'private',id:7},from={id:7};
 const say=text=>bot.receive({message:{chat,from,text}});
 const arm=async()=>{await say('/add iPhone 15 Pro | 1400');await say('/auto 1');const data=log.at(-1).keys[0][1];await bot.receive({callback_query:{data,message:{chat},from}})};
 return {bot,log,say,arm};
}
test('занятый профиль при подтверждении: не включать авто, погасить кнопку, не трогать поиски',async()=>{
 let busy=true;
 const {bot,arm,log}=fixture({profileBusy:()=>busy});
 await arm();const data=log.at(-2).keys[0][1];
 assert.match(log.at(-1).t,/Профиль Chrome.*занят/i);
 assert.equal(bot.row(1).remaining,0);assert.equal(bot.row(1).active,1);
 busy=false;
 await bot.receive({callback_query:{data,message:{chat:{id:7,type:'private'}},from:{id:7}}});
 assert.equal(bot.row(1).remaining,0);bot.db.close();
});
test('предупреждение отличает завершение входа от выхода из аккаунта',async()=>{
 const {bot,arm,log}=fixture(); await arm();assert.match(log.at(-2).t,/не выходите из аккаунта/i);assert.match(log.at(-2).t,/Chrome/);bot.db.close();
});
test('остановка бота закрывает Chrome повторного входа без уведомления о завершении входа',async t=>{
 const cancel=new AbortController(),child=new EventEmitter();
 let kills=0,closed=0;
 child.kill=()=>{kills++;child.emit('exit',null)};
 const {bot,arm,log}=fixture({profileBusy:()=>false,signal:cancel.signal,
   send:async()=>{throw new browser.LoginRequired()},
   relogin:options=>browser.manualLogin({server:'http://127.0.0.1:12345',close:async()=>closed++},'chrome',()=>child,options)});
 t.after(()=>bot.db.close());
 await arm();await bot.tick(true);await bot.dispatch();
 assert.equal(child.listenerCount('exit'),1);
 const before=log.length;
 cancel.abort();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(kills,1);assert.equal(closed,1);assert.equal(bot.loginPending,false);
 assert.equal(log.length,before);
});
test('если сессия истекла, одна попытка входа; не возобновлять отправку без подтверждения',async()=>{
 let launches=0,sends=0;
 const {bot,arm,log}=fixture({send:async()=>{sends++;throw new browser.LoginRequired()},relogin:async()=>{launches++}});
 await arm();await bot.tick(true);await bot.dispatch();await bot.tick(true);await bot.dispatch();
 assert.equal(launches,1);assert.equal(sends,1);assert.equal(bot.row(1).remaining,0);
 assert.ok(log.some(({t})=>/войдите/i.test(t)));assert.ok(log.some(({t})=>/заново/i.test(t)));bot.db.close();
});
test('открывать заново только при закрытии до авторизации, не повторять после резерва',async()=>{
 for(const after of [false,true]){
  let opens=0,approvals=0;
  const task=browser.deliver(item,'текст',()=>{approvals++;return true},async fn=>fn({}),async (p,a,m,authorize)=>{
   opens++;
   if(after||opens>1)await authorize();
   if(opens===1)throw Error('Target page, context or browser has been closed');
  });
  if(after)await assert.rejects(task,/closed/);else await task;
  assert.equal(approvals,1);assert.equal(opens,after?1:2);
 }
});
