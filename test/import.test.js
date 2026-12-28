import test from 'node:test';
import assert from 'node:assert/strict';
import * as links from '../search.js';
import { Bot } from '../bot.js';
const url='https://www.kufar.by/l/brest/mobilnye-telefony/mt~apple-iphone-15?prc=r%3A50000%2C150000&cmp=0&sort=lst.d&ppm=v.or%3A20&cnd=1&utm_source=test';
const query={prc:'r:50000,150000',cmp:'0',sort:'lst.d',ppm:'v.or:20',cnd:'1',ar:'1',cat:'17010',gtsy:'country-belarus~province-brestskaja_oblast~locality-brest',pb:'5',phm:'v.or:6085',rgn:'1'};
const values=[['rgn','region','1','Брестская область'],['ar','area','1','Брест'],['pb','phones_brand','5','Apple'],['phm','phones_model','6085','iPhone 15'],['ppm','phablet_phones_memory','20','128 ГБ'],['cnd','condition','1','Б/у']];
const currentFilters=values.map(([url_name,name,value,ru])=>({url_name,name,labels:{name:{ru:name}},values:[{value,labels:{ru}}]}));
const listing=(q=query)=>`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({page:'/listings',query:q,props:{initialState:{filters:{query:{...q,prn:'17000'},currentFilters}}}})}</script>`;
const raw={type:'sell',category:17010,ad_id:1234,account_id:'abc',company_ad:false,price_byn:'105000',subject:'iPhone 15',ad_parameters:values.map(([,p,v,vl])=>({p,v,vl}))};

test('oph=0 и oph=1: проверка фото при поиске и перед подтверждением отправки',async t=>{
  for (const oph of ['0','1']) {
    const r=await links.importSearch(`https://kufar.by/l?query=iPhone+15&oph=${oph}`);
    const saved=links.rule(links.searchSource({...r.form,price:'900'}));
    const photo=links.ad({...raw,images:[{}]}), empty=links.ad({...raw,images:[]});
    const [item,changed]=oph==='1'?[photo,empty]:[empty,photo];
    assert.equal(links.serverQuery(saved).get('oph'),oph);
    assert.equal(links.match(saved,item),true);
    assert.equal(links.match(saved,changed),false);
    let checks=0,authorized;
    const bot=new Bot({file:':memory:',owner:7,notify:async()=>{},
      lookup:async()=>++checks===1?item:changed,
      send:async(a,text,authorize)=>{authorized=await authorize()}});
    t.after(()=>bot.db.close());
    bot.sql('INSERT INTO rules(source,remaining) VALUES(?,1)').run(saved.source);
    bot.listings.save(1,[item]);
    await bot.dispatch();
    assert.equal(authorized,false);
    assert.equal(bot.usedToday(),0);
  }
});
test('импорт SEO-ссылки: город, категория, бренд, модель и память сохраняются, цена в копейках',async()=>{
  assert.equal(typeof links.importSearch,'function');
  const r=await links.importSearch(url,async path=>{assert.ok(path.startsWith('/l/brest/'));assert.ok(!path.includes('utm_'));return listing()});
  assert.equal(r.offer,null);assert.equal(r.form.model,'iPhone 15');assert.match(r.form.filters,/Брест/);assert.match(r.form.filters,/128 ГБ/);
  assert.equal(r.form.minimum,'500');assert.equal(r.form.maximum,'1500');
  const saved=links.rule(links.searchSource({...r.form,price:'900'}));
  assert.equal(saved.offer,90000);const q=links.serverQuery(saved);
  for(const [k,v] of Object.entries(query))if(k!=='gtsy')assert.equal(q.get(k),v,k);
  assert.ok(!q.has('gtsy'));assert.ok(!q.has('query'));
  assert.ok(links.match(saved,links.ad(raw)));
  for(const field of ['region','area','phones_model','phablet_phones_memory']) {
    const changed={...raw,ad_parameters:raw.ad_parameters.map(p=>p.p===field?{...p,v:'999'}:p)};
    assert.equal(links.match(saved,links.ad(changed)),false,field);
  }
  assert.equal(links.match(saved,links.ad({...raw,price_byn:'180000'})),false);
});
test('обычный текстовый поиск, сортировка и сброс пагинации; отклонение посторонних URL и неизвестных условий',async()=>{
  const r=await links.importSearch('https://kufar.by/l?query=Apple+iPhone+15&sort=prc.a&cursor=x&prc=r:0,130000');
  assert.equal(r.cat,17010);assert.equal(r.form.maximum,'1300');assert.equal(r.form.minimum,'');
  const q=links.serverQuery(r);assert.equal(q.get('sort'),'lst.d');assert.equal(q.has('cursor'),false);assert.equal(q.has('cmp'),false);
  assert.equal(q.get('query'),'Apple iPhone 15');
  assert.ok(links.match(r,links.ad(raw)));
  assert.equal(links.match(r,links.ad({...raw,subject:'iPhone 13',ad_parameters:[]})),false);
  let calls=0;
  for(const bad of ['https://kufar.by.fake/l?query=iphone','https://kufar.by@evil.test/l','https://kufar.by:444/l?query=iphone','https://www.kufar.by/item/123','http://kufar.by/l?query=iphone','https://kufar.by/l?query=iphone&query=iphone','https://kufar.by/l?query=iphone&token=x','https://kufar.by/l?query=Samsung','https://kufar.by/l?query=iphone&prc=r:200,10'])
    await assert.rejects(links.importSearch(bad,async()=>{calls++;return listing()}));
  assert.equal(calls,0);
  await assert.rejects(links.importSearch(url,async()=>'<html>ошибка</html>'));
  await assert.rejects(links.importSearch(url,async()=>listing({...query,ppm:undefined})),/ppm/);
  await assert.rejects(links.importSearch(url,async()=>listing({...query,unsupported:'123'})),/unsupported/);
});
test('если есть запрос и структурированная модель, предпросмотр раскрывает оба условия, смена города не проходит',async()=>{
  const r=await links.importSearch(url+'&query=iphone+15',async()=>listing({...query,query:'iphone 15'}));
  assert.match(r.form.filters,/Запрос: iphone 15/);
  const old=links.rule(links.searchSource(r.form));
  assert.deepEqual(old.link.params,r.link.params);
  assert.equal(links.match(r,links.ad({...raw,ad_parameters:raw.ad_parameters.filter(p=>p.p!=='area')})),false);
});
