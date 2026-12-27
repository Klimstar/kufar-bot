import test from 'node:test';
import assert from 'node:assert/strict';
import {rule,search} from '../search.js';
import {Bot} from '../bot.js';
const ad=(id,change={})=>({ad_id:id,account_id:'s'+id,type:'sell',company_ad:false,category:17010,subject:'iPhone 18 Pro 256 GB',price_byn:350000,ad_parameters:[{p:'region',vl:'Минск'},{p:'condition',vl:'Б/у'},{p:'delivery_enabled',vl:'Да'}],...change});
const page=(ads,token)=>({ads,pagination:{pages:token?[{label:'next',token}]:[]}});
const args=path=>new URL(path,'https://api.kufar.by').searchParams;
const spec=rule('iPhone 18 Pro | 3000 | город=Минск; до=4000; состояние=бу; доставка=да');
test('следующая страница: курсор, исходные API-ограничения, повторы и локальная проверка',async()=>{
 const paths=[],details=[];
 const rows=await search(spec,async path=>{
 if(path.includes('/item/')){const id=Number(path.split('/').at(-2));details.push(id);return {result:ad(id)}}
 const q=args(path);paths.push(q);
 if(paths.length>2)throw Error('цикл');
 return q.has('cursor')?page([ad(1),ad(2),ad(3,{price_byn:410000})],'a+/='):page([ad(1),ad(4,{company_ad:true})],'a+/=');
 });
 assert.equal(paths.length,2);assert.equal(paths[1].get('cursor'),'a+/=');
 for(const q of paths)for(const [k,v] of Object.entries({cat:'17010',query:'iphone 18 pro',size:'100',sort:'lst.d',cmp:'0',prc:'r:300000,400000',rgn:'7',cnd:'1',dle:'1'}))assert.equal(q.get(k),v,k);
 assert.deepEqual(rows.map(x=>x.id),['1','2']);assert.deepEqual(details,[1,2]);
});
test('магазины, верхняя граница по умолчанию, минимум с учётом цены; любая компания',async()=>{
 for(const [type,cmp] of [['магазин','1'],['все',null]]){
 let q; await search(rule(`iPad | 1800 | от=2000; продавец=${type}; состояние=новое`),async path=>{q=args(path);return page([])});
 assert.equal(q.get('cmp'),cmp);assert.equal(q.get('prc'),'r:200000,100000000000');assert.equal(q.get('cnd'),'2');assert.ok(!q.has('rgn'));
 }
});
test('ограничение глубины, проверка новинок и продолжение на следующем прогоне',async()=>{
 const state={};const seen=[];const get=async path=>{const n=Number(args(path).get('cursor')||1);seen.push(n);if(seen.length>8)throw Error('цикл');return page([ad(n,{company_ad:true})],n===6?null:String(n+1))};
 await search(spec,get,()=>false,10,()=>{},state);assert.deepEqual(seen,[1,2,3,4]);
 await search(spec,get,()=>false,10,()=>{},state);assert.deepEqual(seen,[1,2,3,4,1,5,6]);
});
test('429 не считается пустой выдачей, лимит останавливает запросы',async()=>{
 let requests=0;const get=async path=>{if(path.includes('/item/'))return {result:ad(1)};requests++;if(args(path).has('cursor'))throw Error('Куфар HTTP 429');return page([ad(1)],'next')};
 assert.equal((await search(spec,get,()=>false,1)).length,1);assert.equal(requests,1);await assert.rejects(search(spec,get),/429/);
});
test('ручной прогон показывает глубину и карточки, а не ноль при ошибке API',async()=>{
 const log=[];
 const get=async path=>path.includes('/item/')?{result:ad(1)}:args(path).has('cursor')?page([ad(1)]):page([ad(2,{company_ad:true})],'two');
 const bot=new Bot({file:':memory:',owner:1,notify:async text=>log.push(text),find:(r,_,...rest)=>search(r,get,...rest)});
 const say=text=>bot.receive({message:{chat:{id:1,type:'private'},from:{id:1},text}});
 await say('/add '+spec.source);await say('/scan');await bot.tick();
 assert.match(log.at(-1),/№1 · страниц: 2 · получено: 2 · карточек: 1/);
 bot.find=async()=>{throw Error('Куфар HTTP 429')};await say('/scan');await bot.tick();
 assert.match(log.at(-1),/429/);bot.db.close();
});
