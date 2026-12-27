import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Bot } from '../bot.js';
import { ad, match, rule } from '../search.js';

const item=(id,extra={})=>ad({ad_id:id,account_id:`s${id}`,price_byn:150000,category:17010,
  company_ad:false,type:'sell',subject:'iPhone 15',...extra});
const add='/add iPhone 15 | 1000';
function fixture(t,opts={}) {
  const log=[],sent=[],chat={id:7,type:'private'},from={id:7};
  const bot=new Bot({file:':memory:',owner:7,profileBusy:()=>false,
    notify:async(text,keys)=>log.push({text,keys}),
    find:async(r,g,skip)=>[item(11),item(12)].filter(a=>!skip(a)),lookup:async id=>item(id),
    send:async(a,text,approve)=>{if(await approve())sent.push(a.id)},...opts});
  t.after(()=>{if(bot.db.isOpen)bot.db.close()});
  const say=async(...texts)=>{for(const text of texts)await bot.receive({message:{chat,from,text}})};
  const last=()=>log.at(-1);
  const tap=async (re,screen=last())=>{const data=screen.keys?.find?.(([s])=>re.test(s))?.[1];assert.ok(data,screen.text);
    await bot.receive({callback_query:{data,message:{chat,message_id:7},from}})};
  const arm=async(n=1)=>{await say('/auto 1 '+n);await tap(/^Включить$/)};
  return {bot,log,sent,say,last,tap,arm};
}

test('ручной поиск не отправляет, отдельная очередь не ищет; статусы меняются по квитанции',async t=>{
  const {bot,say,last,arm,tap,sent,log}=fixture(t);
  await say(add);await arm();await say('/scan');await bot.tick();
  assert.deepEqual(sent,[]);assert.ok(log.some(x=>/Не отправлено/.test(x.text)&&x.text.includes('/11')));
  const due=bot.row(1).due;bot.find=async()=>assert.fail('повторный поиск');
  await say('/view 1');await tap(/Найденные/);assert.match(last().text,/Не отправлено: 2/i);
  const screen=last();await Promise.all([bot.dispatch(),bot.dispatch()]);assert.deepEqual(sent,['11']);
  assert.equal(bot.row(1).due,due);await tap(/Обновить/,screen);
  assert.match(last().text,/✅ Отправлено[^]*item\/11/);assert.match(last().text,/Не отправлено[^]*item\/12/);
  assert.equal(bot.row(1).remaining,0);
});
test('переключение авто не прерывает уже идущий поиск, отключение в момент проверки запрещает клик',async t=>{
  const {bot,say,arm,sent,last}=fixture(t);await say(add);
  bot.find=async (r,g,skip)=>{await arm();return skip(item(11))?[]:[item(11)]};
  await bot.tick();await say('/results 1');assert.match(last().text,/item\/11/);
  let checks=0;
  bot.lookup=async id=>{if(++checks===2)await say('/off 1');return item(id)};
  await bot.dispatch();assert.equal(checks,2);assert.deepEqual(sent,[]);assert.equal(bot.usedToday(),0);
});
test('снятые с публикации, удалённые и неактивные карточки не подходят',()=>{
  for(const flags of [{is_active:false},{is_closed:true},{status:'archived'},{status:'sold'},{deleted:true},{is_published:0},{is_sold:true},{status:'unknown'}])
    assert.equal(match(rule('iPhone 15'),item(11,flags)),false,JSON.stringify(flags));
});
test('404/410 и закрытые карточки пропускаются без резерва, очередь продолжает работу',async t=>{
  for(const state of [404,410,'closed']){
    const {bot,say,last,arm,sent}=fixture(t,{lookup:async id=>{
      if(id==='12')return item(id);
      if(typeof state==='number')throw Error('Куфар HTTP '+state);
      return item(id,{status:state});
    }});
    await say(add);await bot.tick();await arm(2);await bot.dispatch();await say('/results 1');
    assert.deepEqual(sent,['12']);assert.equal(bot.usedToday(),1);assert.equal(bot.row(1).remaining,1);
    assert.match(last().text,/Не отправлено · (закрыто|недоступно)/i);
  }
});
test('закрытие после открытия формы: повторная проверка блокирует клик и не расходует лимит',async t=>{
  let calls=0;
  const {bot,say,last,arm,sent}=fixture(t,{find:async()=>[item(11)],lookup:async id=>item(id,{is_active:++calls===1})});
  await say(add);await bot.tick();await arm();await bot.dispatch();await bot.dispatch();await say('/results 1');
  assert.equal(calls,2);assert.deepEqual(sent,[]);assert.equal(bot.usedToday(),0);assert.match(last().text,/закрыто/i);
});
test('недоступность API не означает закрытие, не вызывает отправку и не блокирует поиск',async t=>{
  let calls=0;const {bot,say,last,arm,sent}=fixture(t,{lookup:async()=>{calls++;throw Error('Куфар HTTP 503')}});
  await say(add);await bot.tick();await arm();await bot.dispatch();await bot.dispatch();
  assert.equal(calls,1);assert.equal(bot.usedToday(),0);assert.deepEqual(sent,[]);assert.equal(bot.row(1).active,1);
  await say('/results 1');assert.doesNotMatch(last().text,/закрыто/i);assert.match(last().text,/Не отправлено/);
});
test('popup: все account_id продавца исключены для новых объявлений и обычного чата',async t=>{
  const listing=account_id=>item(11,{account_id,message_id:'v1',account_parameters:[{p:'name',v:'Анна'}]});
  const ids=['fresh','latest'];
  const {bot,say,arm,sent}=fixture(t,{find:async()=>[listing('saved')],lookup:async()=>listing(ids.shift())});
  bot.send=async(a,text,approve)=>{if(await approve('profile:anna'))sent.push(a.id)};
  await say(add);await bot.tick();await arm(2);await bot.dispatch();
  assert.deepEqual(sent,['11']);
  const more=['saved','fresh','latest'].map((account_id,i)=>item(20+i,{account_id}));
  bot.listings.save(1,more);
  bot.lookup=async id=>more.find(a=>a.id===id);
  bot.send=async(a,text,approve)=>{if(await approve())sent.push(a.id)};
  bot.db.exec('UPDATE rules SET last_send=0');await bot.dispatch();
  assert.deepEqual(sent,['11']);assert.equal(bot.usedToday(),1);
  assert.deepEqual(bot.listings.candidates(1,0,10),[]);
  for(const a of more)assert.ok(bot.contacted(a));
});
test('popup: контакт с тем же account_id во время проверки страницы блокирует резерв',async t=>{
  const listing=account_id=>item(11,{account_id,message_id:'v1',account_parameters:[{p:'name',v:'Анна'}]});
  const {bot,say,arm,sent}=fixture(t,{find:async()=>[listing('old')],lookup:async()=>listing('s11')});
  bot.send=async(a,text,approve)=>{
    if(await approve('profile:anna',async()=>{
      bot.db.exec("INSERT INTO offers VALUES('22','s11',1,100000,'неизвестно')");
    }))sent.push(a.id);
  };
  await say(add);await bot.tick();await arm();await bot.dispatch();
  assert.deepEqual(sent,[]);assert.equal(bot.sql('SELECT count(*) n FROM offers').get().n,1);
  assert.equal(bot.row(1).remaining,1);
});
test('popup: числовой account_id из старого журнала исключает новое объявление',async t=>{
  const {bot,say,arm,sent}=fixture(t,{find:async()=>[item(11,{account_id:42})],lookup:async()=>item(11,{account_id:42})});
  bot.sql("INSERT INTO offers VALUES('22',?,1,100000,'отправлено')").run(42);
  bot.send=async(a,text,approve)=>{if(await approve('profile:anna'))sent.push(a.id)};
  await say(add);await bot.tick();await arm();await bot.dispatch();
  assert.deepEqual(sent,[]);assert.deepEqual(bot.listings.candidates(1,0,10),[]);
});
test('popup: сбой записи времени резерва откатывает и контакт, и все ключи',async t=>{
  const {bot,say,arm}=fixture(t,{find:async()=>[item(11)],send:async(a,text,approve)=>approve('profile:anna')});
  await say(add);await bot.tick();await arm();
  bot.db.exec(`CREATE TRIGGER fail_reserve BEFORE UPDATE OF last_send ON rules
    BEGIN SELECT RAISE(ABORT,'reservation failed'); END`);
  await bot.dispatch();
  assert.equal(bot.usedToday(),0);assert.equal(bot.contacted(item(22,{account_id:'s11'})),false);
  assert.equal(bot.contacted(item(23,{account_id:'profile:anna'})),false);
});
test('popup: старый профиль связан с account_id сохранённого объявления без изменения журнала',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'aliases-'));const file=join(dir,'test.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=fixture(t,{file});await a.say(add);await a.bot.tick();
  a.bot.db.exec("INSERT INTO offers VALUES('11','profile:anna',1,100000,'неизвестно')");
  const before=a.bot.sql('SELECT * FROM offers').all();a.bot.db.close();
  const {bot}=fixture(t,{file});
  try {
    assert.deepEqual(bot.sql('SELECT * FROM offers').all(),before);
    assert.ok(bot.contacted(item(33,{account_id:'s11'})));
  }finally{bot.db.close()}
});
test('неясный исход хранится отдельно, не допускает повтора даже после перезапуска',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'queue-'));const file=join(dir,'test.sqlite');
  const a=fixture(t,{file,find:async()=>[item(11)],send:async(a,m,ok)=>{assert.ok(await ok());throw Error('timeout')}});
  await a.say(add);await a.bot.tick();await a.arm();await a.bot.dispatch();a.bot.db.close();
  const b=fixture(t,{file});try {
    await b.say('/results 1');assert.match(b.last().text,/неизвестно/i);assert.match(b.last().text,/item\/11/);
    await b.arm();await b.bot.dispatch();assert.deepEqual(b.sent,[]);
  }finally{b.bot.db.close();rmSync(dir,{recursive:true,force:true})}
});
test('очередь переживает перезапуск, не зависит от уведомлений, лимита поиска и времени следующего сбора',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'saved-'));const file=join(dir,'test.sqlite');
  const a=fixture(t,{file});await a.say(add);a.bot.db.exec('UPDATE rules SET max_results=1,max_sends=2,notifications=0');
  for(const id of [11,12]){a.bot.find=async()=>[item(id)];await a.bot.tick(true)}
  await a.arm(2);a.bot.db.close();const b=fixture(t,{file});try {
    await b.bot.dispatch();assert.deepEqual(b.sent,[]);const due=b.bot.row(1).due;
    await b.arm(2);assert.equal(b.bot.row(1).due,due);await b.bot.dispatch();assert.deepEqual(b.sent.sort(),['11','12']);
  }finally{b.bot.db.close();rmSync(dir,{recursive:true,force:true})}
});
test('перенос старых показов: не отправлять по голому ID, не оповещать повторно; история общая',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'old-'));const file=join(dir,'test.sqlite');
  const a=fixture(t,{file});await a.say(add);
  a.bot.db.exec("DROP TABLE listings; DELETE FROM meta WHERE key='listings_v1'; INSERT INTO offers VALUES('12','s12',1,100000,'отправлено')");
  for(const id of ['11','12'])a.bot.sql('INSERT INTO visits VALUES(1,?,?)').run(id,Date.now()+100000);
  a.bot.db.close();const b=fixture(t,{file});try {
    await b.say('/results 1');assert.match(b.last().text,/Отправлено: 1 · Не отправлено: 1/);
    await b.arm();await b.bot.dispatch();assert.equal(b.sent.length,0);b.log.length=0;
    await b.bot.tick();assert.equal(b.log.length,0);await b.bot.dispatch();assert.deepEqual(b.sent,['11']);
    await b.say('/delete 1');await b.tap(/Да, удалить/);
    assert.equal(b.bot.sql('SELECT count(*) n FROM listings').get().n,0);
    assert.equal(b.bot.sql('SELECT count(*) n FROM offers').get().n,2);
  }finally{b.bot.db.close();rmSync(dir,{recursive:true,force:true})}
});
test('смена модели исключает старые результаты, кнопки листания и возврата работают',async t=>{
  const {bot,say,tap,last,arm,sent}=fixture(t,{find:async()=>Array.from({length:13},(_,i)=>item(10+i))});
  await say(add,'/view 1');await bot.tick();await tap(/статусы/i);assert.ok(last().text.length<=4096);await tap(/Далее/);
  assert.match(last().text,/item\//);await tap(/Предыдущ/);await tap(/К поиску/);await tap(/Редактировать/);await tap(/Модель/);
  await say('iPhone 16');await tap(/Сохранить/);await arm();await bot.dispatch();assert.deepEqual(sent,[]);
  await say('/results 1');assert.doesNotMatch(last().text,/item\//);
});
