import test from 'node:test';
import assert from 'node:assert/strict';
import {rule,ad,match,serverQuery} from '../search.js';
function item(title,fields={},body='',cat=17010){return ad({ad_id:1234,account_id:'seller',price_byn:350000,type:'sell',company_ad:false,category:cat,subject:title,body,ad_parameters:Object.entries(fields).map(([p,vl])=>({p,vl}))})}
const phone=(f)=>rule(`iPhone 18 Pro | 3000 | ${f}`);
const base=item('iPhone 18 Pro 256 GB Blue',{region:'Гродненская область',area:'Гродно',phablet_phones_sim:['eSIM']},'АКБ 91%');
test('альтернативы внутри одного поля и пересечение разных полей',()=>{
 const spec=phone('память=128,256,1ТБ; цвет=чёрный/синий; город=Минск или Гродно; sim=SIM/eSIM; акб>=90');
 assert.ok(match(spec,base));assert.ok(!serverQuery(spec).has('rgn'));assert.ok(!match(phone('память=128,512; цвет=синий'),base));
 assert.ok(match(phone('память=256/1 ТБ'),item('iPhone 18 Pro 1TB')));assert.ok(match(phone('акб=90-95%'),base));assert.ok(!match(phone('акб=92..100'),base));
 assert.ok(match(phone('город=Гродненская область'),item('iPhone 18 Pro',{region:'Гродненская обл.'})));
});
test('числовые диапазоны: десятичная запятая, единицы, точное и минимальное значение',()=>{
 const a=item('MacBook Air M3 16/512 2024', {computers_laptop_diagonal:`13.6''`},'',16040);
 const ok=f=>match(rule('MacBook Air | 2100 | '+f),a);
 assert.ok(ok('диагональ=13,6; озу=16+; чип=M2/M3; год=2023-2025; память=256..1024'));
 assert.ok(ok('диагональ=13,3-14,2; ram>=16; ssd<=512'));
 assert.ok(!ok('озу>16'));assert.ok(!ok('год=2021-2023'));assert.ok(!ok('диагональ=14/15'));assert.ok(ok('год>=2024'));
});
test('необязательная характеристика допускает пропуск, но не известное противоречие',()=>{
 const weak=phone('акб?=95; озу?=8');assert.ok(match(weak,item('iPhone 18 Pro')));assert.ok(!match(weak,base));
 assert.ok(!match(phone('акб=85'),item('iPhone 18 Pro')));
 assert.ok(!match(phone('память?=512'),base));
});
test('алиасы чипа работают в альтернативах и не путают M3 с M3 Pro',()=>{
 const mac=item('MacBook Pro 14 M3Pro 18/512',{},'',16040);
 assert.ok(match(rule('Макбук Про | 2000 | чип=М2 Про/М3Про'),mac));
 assert.ok(!match(rule('Макбук Про | 2000 | чип=M2/M3'),mac));
 assert.ok(!match(rule('MacBook Pro | 2000 | чип=M2/M3'),item('MacBook Pro 14 M3-Max',{},'',16040)));
});
test('ошибки условий не расширяют запрос',()=>{
 for(const f of ['память=256/','город=Минск,,Брест','акб>=101','озу=32..8','озу=0+','память=1.5','акб=1000%','от?=128','продавец?=частник','озу=16; ram>=8','память=128/ошибка','цвет>=черный','цвет=синий=красный','год=2019..','память=512; память?=256'])assert.throws(()=>phone(f),f);
});
