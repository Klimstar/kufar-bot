import test from 'node:test';
import assert from 'node:assert/strict';
import { rule, ad, match, offerText, serverQuery, search } from '../search.js';
import { Bot } from '../bot.js';

const raw = (price_byn, ad_id = 1234) => ({category:17010, type:'sell', subject:'iPhone 15',
  ad_id, account_id:`s${ad_id}`, company_ad:false, price_byn, ad_parameters:[{p:'area',vl:'Брест'}]});
const original = 'Iphone 15 | 2700 | город=Брест';
const message = 'Добрый день! Рассмотрите 975 BYN при самовывозе?';
function fixture(t) {
  const log = [], sent = [];
  const bot = new Bot({file:':memory:',owner:7,profileBusy:()=>false,
    notify:async(text,keys)=>log.push({text,keys}),
    find:(r,_,skip,limit)=>search(r,async path=>path.includes('/item/') ? {result:raw(105000)} : {ads:[raw(105000)]},skip,limit),
    lookup:async()=>ad(raw(105000)),send:async(a,text,approve)=>{if(await approve())sent.push(text)}});
  t.after(()=>bot.db.close());
  const chat={type:'private',id:7},from={id:7};
  const say=async(...texts)=>{for(const text of texts)await bot.receive({message:{chat,from,text}})};
  const last=()=>log.at(-1);
  const tap=async re=>{
    const data=last().keys?.find?.(([label])=>re.test(label))?.[1];
    assert.ok(data,`${re}: ${last().text}`);
    await bot.receive({callback_query:{data,message:{chat},from}});
  };
  return {bot,say,tap,last,log,sent};
}

test('Брест: предложение 2700 не ограничивает ни API, ни проверку цены 1050',()=>{
  const r=rule(original);
  assert.equal(serverQuery(r).has('prc'),false);
  assert.equal(r.offer,270000);
  assert.equal(match(r,ad(raw(105000))),true);
  assert.equal(offerText(r,ad(raw(105000)),message),message);
});
test('отсутствие ценовых настроек не превращает отсутствующую цену продавца в допустимую',()=>{
  for (const spec of ['iPhone 15', original]) {
    for (const price of [null,undefined,'',0,'0',-1,'ошибка'])
      assert.equal(match(rule(spec),ad(raw(price))),false,`${spec}: ${price}`);
  }
});
test('обе границы и предложение необязательны, границы включительны, поддерживаются копейки',()=>{
  for(const s of ['iPhone 15','iPhone 15 | - | город=Брест','iPhone 15 || город=Брест','iPhone 15 | город=Брест']) {
    const r=rule(s);assert.equal(r.offer,null);assert.equal(serverQuery(r).has('prc'),false);
    assert.ok(match(r,ad(raw(105000))));assert.equal(offerText(r,ad(raw(105000)),message),message);
    assert.throws(()=>offerText(r,ad(raw(105000))),/цен/i);
  }
  for(const [spec,prc,flags] of [
    ['iPhone 15 | от=900,25','r:90025,100000000000',[false,true,true,true]],
    ['iPhone 15 | 2700 | до=1100','r:0,110000',[true,true,true,false]],
    ['iPhone 15 | - | от=900.25; до=1100','r:90025,110000',[false,true,true,false]],
  ]) {
    const r=rule(spec); assert.equal(serverQuery(r).get('prc'),prc);
    assert.deepEqual([90024,90025,110000,110001].map(n=>match(r,ad(raw(n)))),flags);
    assert.equal(match(r,ad(raw(null))),false);
  }
  assert.throws(()=>rule('iPhone 15 | от=1100; до=900'));
});
test('новый поиск: пропуск трёх цен, без ложного нуля; для шаблона с ценой нужно заполнить сумму',async t=>{
  const {bot,say,tap,last,log,sent}=fixture(t);
  await say('/new','iPhone 15');await tap(/Без предложения/);await tap(/Без фильтров/);
  assert.equal(rule(bot.row(1).source).offer,null);
  await say('/view 1');assert.match(last().text,/без ограничений/i);
  await bot.tick();assert.match(last().text,/1050 BYN/);
  await say('/auto 1');assert.match(last().text,/цену предложения/i);assert.equal(bot.pending.size,0);
  assert.ok(log.every(m=>!/(?:null|undefined|NaN|\b0) BYN/.test(m.text)));
  await say('/edit 1');await tap(/Текст продавцу/);await say(message);await tap(/Сохранить/);
  await say('/auto 1');await tap(/^Включить$/);await bot.dispatch();assert.deepEqual(sent,[message]);
  assert.equal(bot.sql('SELECT price FROM offers').get().price,null);
});
for(const [field,value] of [[/Цена предложения/,'975'],[/Текст продавцу/,message]]) {
  test(`перестановка фильтров при правке ${field.source} сохраняет очередь`,async t=>{
    const {bot,say,tap,sent}=fixture(t);
    await say('/add '+original+'; до=2000; от=800');await bot.tick();
    assert.ok(bot.listings.known(1,'1234'));
    await say('/edit 1');await tap(field);await say(value);await tap(/Сохранить/);
    assert.ok(bot.listings.known(1,'1234'));
    await say('/auto 1');await tap(/^Включить$/);await bot.dispatch();
    assert.equal(sent.length,1);assert.match(sent[0],/975/);
  });
}
test('редактор старого правила: установить и убрать каждую цену без потери других условий',async t=>{
  const {bot,say,tap,last}=fixture(t);
  await say('/add '+original+'; от=800; до=2000','/edit 1');
  await tap(/Цена предложения/);await tap(/Очистить/);
  await tap(/Мин.*цена/i);await say('2100');assert.match(last().text,/границ|миним/i);await say('950,5');
  await tap(/Макс.*цена/i);await tap(/Очистить/);await tap(/Сохранить/);
  let r=rule(bot.row(1).source);assert.deepEqual([r.offer,r.f.от,r.f.до,r.f.город],[null,95050,undefined,'брест']);
  await say('/edit 1');await tap(/Мин.*цена/i);await tap(/Очистить/);
  await tap(/Макс.*цена/i);await say('1200');await tap(/Цена предложения/);await say('1500');
  await tap(/Фильтры/);await say('цвет=синий');await tap(/Сохранить/);
  r=rule(bot.row(1).source);assert.deepEqual([r.offer,r.f.от,r.f.до,r.f.цвет],[150000,undefined,120000,'синий']);
});
test('мастер: границы без предложения, возврат к шагу и очистка',async t=>{
  const {bot,say,tap}=fixture(t);await say('/new','iPhone 15','/skip');
  await tap(/Мин.*цена/i);await say('700');await tap(/Макс.*цена/i);await say('1300');
  await tap(/Мин.*цена/i);await tap(/Очистить/);await say('город=Брест');
  const r=rule(bot.row(1).source);assert.deepEqual([r.offer,r.f.от,r.f.до,r.f.город],[null,undefined,130000,'брест']);
});
test('защита от переплаты только при подстановке цены: дешёвая карточка видна, а свой текст независим',async t=>{
  const {bot,say,tap,sent,log}=fixture(t);await say('/add '+original,'/auto 1');await tap(/^Включить$/);
  await bot.tick(true);await bot.dispatch();assert.equal(sent.length,0);assert.ok(log.some(m=>m.text.includes('1050 BYN')));
  await say('/edit 1');await tap(/Текст продавцу/);await say(message);await tap(/Сохранить/);
  await say('/auto 1');await tap(/^Включить$/);await bot.dispatch();assert.deepEqual(sent,[message]);
});
