import test from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from '../bot.js';
import { buttons, freshUpdate } from '../telegram.js';
import { rule, serverQuery } from '../search.js';
const url='https://www.kufar.by/l?query=iPhone+15&cmp=0&prc=r%3A80000%2C150000';
function fixture(t) {
  const log=[],chat={id:7,type:'private'},from={id:7};
  const bot=new Bot({file:':memory:',owner:7,notify:async(text,keys,edit)=>log.push({text,keys,edit})});
  t.after(()=>bot.db.close());
  const say=async(...texts)=>{for(const text of texts)await bot.receive({message:{chat,from,text}})};
  const last=()=>log.at(-1);
  const keys=()=>buttons(last().keys).inline_keyboard;
  const click=data=>bot.receive({callback_query:{data,message:{chat,message_id:7},from}});
  const tap=async re=>{const data=keys().flat().find(b=>re.test(b.text))?.callback_data;assert.ok(data,last().text);await click(data)};
  return {bot,say,last,click,tap,keys};
}
test('название настраивается отдельно, строка переключается на месте и устаревшая кнопка не включает поиск',async t=>{
  const {bot,say,tap,click,keys,last}=fixture(t);await say('/add iPhone 15 | 900','/list');
  assert.equal(keys()[0].length,4);await tap(/⚙/);await tap(/Название/);await say('Минск тел.');await tap(/Сохранить/);
  assert.equal(bot.row(1).name,'Минск тел.');assert.equal(bot.row(1).source,'iPhone 15 | 900');
  await say('/list');assert.equal(keys()[0][0].text,'Минск тел.');const pause=keys()[0][1].callback_data;
  await click(pause);assert.equal(last().edit,7);assert.equal(bot.row(1).active,0);
  const resume=keys()[0][1].callback_data;await say('/stop');await click(resume);assert.equal(bot.row(1).active,0);
  await say('/list');await click(keys()[0][1].callback_data);assert.equal(bot.row(1).active,1);assert.equal(bot.row(1).remaining,0);
  await click(keys()[0][2].callback_data);assert.ok(bot.row(1));await tap(/Да, удалить/);assert.equal(bot.row(1),undefined);
});
test('ссылка из мастера, предпросмотр, переименование, защита от дубля и редактирование суммы',async t=>{
  const {bot,say,tap,click,keys,last}=fixture(t);await say('/new');await tap(/ссылк/i);await say('https://www.kufar.by/item/1');
  assert.equal(bot.row(1),undefined);assert.match(last().text,/результат/i);await say(url);
  assert.match(last().text,/iPhone 15/);assert.match(last().text,/800.*1500/);assert.equal(bot.row(1),undefined);
  await say('Мой iPhone');const save=keys().flat().find(k=>/Сохранить/.test(k.text)).callback_data;
  await click(save);await click(save);assert.equal(bot.row(1).name,'Мой iPhone');assert.equal(bot.row(1).remaining,0);assert.equal(bot.row(2),undefined);
  await say('/edit 1');await tap(/Цена предложения/);await say('900');await tap(/Сохранить/);
  const r=rule(bot.row(1).source);assert.equal(r.offer,90000);assert.equal(serverQuery(r).get('prc'),'r:80000,150000');assert.equal(r.link.params.query,'iPhone 15');
});
test('/linksave: только кнопка с текущим ключом действует 15 минут, а не пять',async t=>{
  const {bot,say,click,keys,last}=fixture(t);
  let now=1000;
  t.mock.method(Date,'now',()=>now*1000);
  const save=()=>keys()[0][0].callback_data;
  await say(url);
  const previous=save();
  await say('Мой поиск');
  const data=save();
  now+=600;
  const message={date:1000};
  assert.equal(freshUpdate({callback_query:{data,message}},900),true);
  assert.equal(freshUpdate({message:{...message,text:data}},900),false);
  assert.equal(freshUpdate({callback_query:{data:'/confirm 1 abc',message}},900),false);
  await click(previous);assert.equal(bot.row(1),undefined);
  await click(data);assert.equal(bot.row(1).name,'Мой поиск');
  await say(url);
  const expired=save();
  now+=900;
  await click(expired);assert.match(last().text,/устарела/);assert.equal(bot.row(2),undefined);
});
test('шаблон применяется при всех способах создания; старое правило и общее отключение не меняются',async t=>{
  const {bot,say,tap}=fixture(t);await say('/add iPad Pro','/list');const saved=bot.row(1);
  await tap(/Настройки новых/);await tap(/Интервал/);await say('12');await tap(/За прогон/);await tap(/^20$/);
  await tap(/Отключить уведомления/);await tap(/Сохранить/);
  await say('/new','iPhone 14','/skip','/skip','/add MacBook Air',url);await tap(/Сохранить поиск/);
  assert.deepEqual(bot.row(1),saved);assert.equal(bot.muted(),false);
  for (const id of [2,3,4]) {
    const r=bot.row(id);assert.deepEqual([r.interval_min,r.max_results,r.notifications,r.remaining],[12,20,0,0]);
  }
});
test('после замены ссылки видны новая модель и адрес, разрешение на отправку сбрасывается',async t=>{
  const {bot,say,tap,last}=fixture(t);await say(url);await tap(/Сохранить поиск/);
  await say('/edit 1');await tap(/Заменить ссылку/);await say('https://www.kufar.by/l?query=MacBook+Air&cmp=0');
  await tap(/Сохранить/);assert.match(last().text,/MacBook Air/);assert.match(last().text,/https:\/\/www.kufar.by\/l\?/);
  assert.equal(bot.row(1).remaining,0);assert.equal(rule(bot.row(1).source).cat,16040);
});
test('отмена импорта и запрет внутреннего формата в чате',async t=>{
  const {bot,say,tap}=fixture(t);await say(url);await tap(/Отмена/);assert.equal(bot.row(1),undefined);
  await say('/add kufar:'+JSON.stringify({link:{params:{},title:'iPhone 15'}}));assert.equal(bot.row(1),undefined);
});
