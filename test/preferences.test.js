import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from '../bot.js';
import { ad } from '../search.js';
import { buttons } from '../telegram.js';

const add = '/add iPhone 15 Pro | 1400,50';
const item = id => ad({subject: `iPhone 15 Pro ${id}`, ad_id: Number(id), account_id: `s${id}`,
  price_byn: 170000, type: 'sell', category: 17010, company_ad: false});
function fixture(t, options = {}) {
  const log = [], sent = [];
  const bot = new Bot({file: ':memory:', owner: 7, profileBusy: () => false,
    notify: async (text, keys) => log.push({text, keys}),
    find: async (r, get, skip, limit) => {
      const hits = [];
      for (let id=5100; id<5120 && hits.length<limit; id++) if (!skip(item(id), hits.length)) hits.push(item(id));
      return hits;
    },
    lookup: async id => item(id),
    send: async (a, text, ok) => { if (!await ok()) throw Error('отмена'); sent.push({id:a.id, text}); },
    ...options});
  t.after(() => { if (bot.db.isOpen) bot.db.close(); });
  const chat={type:'private', id:7}, from={id:7};
  const say = async (...texts) => { for (const text of texts) await bot.receive({message:{chat,from,text}}); };
  const click = data => bot.receive({callback_query:{data,message:{chat,message_id:7},from}});
  const last = () => log.at(-1);
  const key = re => {
    const b = buttons(last().keys)?.inline_keyboard?.flat().find(b=>re.test(b.text));
    assert.ok(b, `${re}: ${last().text}`);
    assert.ok(Buffer.byteLength(b.callback_data)<=64);
    return b.callback_data;
  };
  const tap = re => click(key(re));
  return {bot, say, click, tap, key, last, log, sent};
}

test('индивидуальный текст: переносы, подстановки, подтверждение, сброс и независимость', async t => {
  const {bot, say, tap, last, sent} = fixture(t);
  await say(add);
  await tap(/Текст продавцу/);
  await say('Здравствуйте!\nЗа «{название}» предложу {цена} BYN.');
  assert.equal(bot.row(1).message_template, '');
  await tap(/Сохранить/);
  await say(add, '/auto 1');
  assert.ok(last().text.includes('За «название объявления» предложу 1400,50 BYN.'));
  await tap(/^Включить$/);
  await bot.tick(true);
  await bot.dispatch();
  assert.deepEqual(sent,[{id:'5100',text:'Здравствуйте!\nЗа «iPhone 15 Pro 5100» предложу 1400,50 BYN.'}]);
  await say('/auto 2');
  assert.match(last().text,/Рассмотрите/);
  await say('/edit 1');await tap(/Текст продавцу/);await tap(/Стандартный/);await tap(/Сохранить/);
  assert.equal(bot.row(1).message_template,'');
});
test('свой текст без цены не дополняется, неверные подстановки и длинный ввод отклоняются', async t => {
  const {bot, say, tap, last, sent} = fixture(t);
  await say(add, '/edit 1');await tap(/Текст продавцу/);
  await say('а'.repeat(1001));assert.match(last().text,/1000/);
  await say('Цена {ценна}');assert.match(last().text,/неизвестн/i);
  await say('Ещё продаёте?');await tap(/Сохранить/);await say('/auto 1');
  assert.match(last().text,/без цены/i);await tap(/^Включить$/);await bot.tick();
  await bot.dispatch();
  assert.equal(sent[0].text,'Ещё продаёте?');
  assert.equal(bot.sql('SELECT price FROM offers').get().price,null);
});

test('лимит за проход, интервал между сериями и общий бюджет подтверждения независимы от выдачи',async t=>{
  let now=Date.now(); t.mock.method(Date,'now',()=>now);
  const {bot,say,tap,last,sent}=fixture(t);
  await say(add,'/edit 1');await tap(/Отправок за прогон/);await say('51');assert.match(last().text,/диапазона/);
  await say('2');await tap(/Интервал отправок/);await say('10');await tap(/Сохранить/);
  assert.equal(bot.row(1).max_results,3);
  await say('/auto 1 3');await tap(/^Включить$/);await bot.tick(true);
  await bot.dispatch();
  assert.equal(sent.length,2);assert.equal(bot.row(1).remaining,1);
  now+=599999;await say('/scan');await bot.tick(true);await bot.dispatch();assert.equal(sent.length,2);
  now++;await bot.dispatch();assert.equal(sent.length,3);assert.equal(bot.row(1).remaining,0);
  assert.equal(new Set(sent.map(x=>x.id)).size,3);
});
test('общий суточный лимит: ручной ввод, сохранение, история, устаревшие подтверждения', async t=>{
  const {bot,say,tap,key,last,click,sent}=fixture(t);
  await say(add,'/auto 1 3');const stale=key(/^Включить$/);
  await say('/limits 1');await tap(/за 24 ч/);await say('0');assert.match(last().text,/1.*50/);
  await say('4');assert.equal(bot.dailyLimit(),3);await tap(/Сохранить/);assert.equal(bot.dailyLimit(),4);
  await click(stale);assert.equal(bot.row(1).remaining,0);
  await say('/limits 1');await tap(/Своё число/);await say('4');await tap(/^Включить$/);
  let now=Date.now(); t.mock.method(Date,'now',()=>now);
  for(let n=0;n<5;n++){await bot.tick(true);await bot.dispatch();now+=300000;}
  assert.equal(sent.length,4);assert.equal(bot.quota(),false);
  await say(add,'/auto 2');await tap(/^Включить$/);assert.equal(bot.row(2).remaining,0);
  assert.match(last().text,/исчерпан/);
});
test('лимит учитывает разрешения других поисков: не оставлять лишние отправки на завтра',async t=>{
  const {bot,say,tap,last}=fixture(t);
  await say(add,add,'/auto 1 2');await tap(/^Включить$/);
  await say('/auto 2 2');await tap(/^Включить$/);
  assert.equal(bot.row(2).remaining,0);assert.match(last().text,/доступно.*1/i);
  await say('/auto 2 1');await tap(/^Включить$/);assert.equal(bot.row(2).remaining,1);
});
test('отмена настройки, устаревшие кнопки и повтор не изменяют суточный лимит',async t=>{
  const {bot,say,tap,click,key}=fixture(t);
  await say('/daily','7');const previous=key(/Сохранить/);
  await say('4');const current=key(/Сохранить/);await click(previous);assert.equal(bot.dailyLimit(),3);
  await click(current);assert.equal(bot.dailyLimit(),4);
  await say('/daily','6');const cancelled=key(/Сохранить/);await tap(/Отмена/);
  await click(cancelled);assert.equal(bot.dailyLimit(),4);
});
test('ошибка в серии немедленно останавливает остальные отправки, даже в тихом режиме',async t=>{
  let n=0;const {bot,say,tap,log}=fixture(t,{send:async(a,m,ok)=>{assert.ok(await ok());n++;throw Error('timeout')}});
  await say(add,'/edit 1');await tap(/Отправок за прогон/);await say('3');await tap(/Сохранить/);
  await tap(/Отключить уведомления/);await say('/auto 1 3');await tap(/^Включить$/);
  log.length=0;await bot.tick();await bot.dispatch();assert.equal(n,1);assert.equal(bot.row(1).remaining,0);
  assert.ok(log.some(x=>x.text.includes('Статус неизвестен')));
});
test('тихий поиск не мешает другому, не отмечает скрытое показанным; ручная проверка работает',async t=>{
  const {bot,say,tap,log}=fixture(t);await say(add,add,'/view 1');await tap(/Отключить уведомления/);
  log.length=0;await bot.tick(true);
  assert.equal(log.length,1);assert.match(log[0].text,/№2/);
  assert.equal(bot.sql('SELECT count(*) n FROM visits WHERE rule=1').get().n,0);
  await say('/scan');log.length=0;await bot.tick();assert.ok(log.some(m=>m.text.includes('№1')&&m.text.includes('https://')));
  await say('/view 1');await tap(/Включить уведомления/);assert.equal(bot.row(1).notifications,1);
});
test('общий переключатель не сбрасывает настройки, авто или журнал; настройки переживают рестарт',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'kufar-settings-'));
  const file=join(dir,'test.sqlite');
  const {bot,say,tap,log,sent}=fixture(t,{file});
  await say(add,add,'/view 2');await tap(/Отключить уведомления/);
  await say('/edit 1');await tap(/Текст продавцу/);await say('Ещё в продаже?');await tap(/Сохранить/);
  await say('/auto 1 2');await tap(/^Включить$/);await say('/notifications');await tap(/Отключить для всех/);
  assert.equal(bot.row(1).remaining,2);log.length=0;await bot.tick(true);
  await bot.dispatch();
  assert.equal(sent.length,1);assert.equal(log.length,0);await say('/history');assert.match(log.at(-1).text,/отправлено/);
  await say('/daily');await tap(/^5$/);await tap(/Сохранить/);assert.equal(bot.row(1).remaining,0);bot.db.close();
  const next=fixture(t,{file});
  try {
    assert.equal(next.bot.dailyLimit(),5);assert.equal(next.bot.row(1).message_template,'Ещё в продаже?');
    await next.bot.tick(true);assert.equal(next.log.length,0);
    await next.say('/notifications');await next.tap(/Включить для всех/);next.log.length=0;await next.bot.tick(true);
    assert.equal(next.log.length,1);assert.match(next.last().text,/№1/);assert.equal(next.bot.row(2).notifications,0);
  } finally { next.bot.db.close();rmSync(dir,{recursive:true,force:true}); }
});
