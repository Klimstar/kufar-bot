import test from 'node:test';
import assert from 'node:assert/strict';
import {Bot} from '../bot.js';
import {buttons,freshUpdate} from '../telegram.js';
import {commands} from '../menu.js';
function fixture(){const log=[];const bot=new Bot({file:':memory:',owner:7,notify:async(text,keys)=>log.push({text,keys})});const chat={id:7,type:'private'},from={id:7}; const say=text=>bot.receive({message:{chat,from,text}});const click=data=>bot.receive({callback_query:{message:{chat},from,data}});const last=()=>log.at(-1);const tap=async re=>{const target=buttons(last().keys).inline_keyboard.flat().find(x=>re.test(x.text));assert.ok(target,String(re));await click(target.callback_data)};return {bot,say,click,tap,last}}
test('каталог из мастера, выбор семейства и точная модель без потери шага',async()=>{
 const {bot,say,tap,last}=fixture(); await say('/new');await tap(/Справочник/);await tap(/iPhone/);assert.match(last().text,/iPhone/i);assert.ok(last().text.length<=4096);await say('Айфон 18 Про');await say('3000');await say('память=256/512; акб?=85');assert.match(bot.row(1).source,/3000/);assert.equal(bot.row(1).remaining,0);
});
test('каталог из меню сам не создаёт поиск, помощь содержит примеры',async()=>{
 const {bot,say,tap,last}=fixture();assert.ok(commands.some(c=>c.command==='models'));await say('/models');await tap(/MacBook/);assert.match(last().text,/MacBook/i);assert.ok(!bot.wizard);assert.ok(!bot.row(1));await say('/help');assert.match(last().text,/256\/512/);assert.match(last().text,/акб\?=/);assert.ok(freshUpdate({callback_query:{message:{date:2},data:'/models iphone'}},500,1000));
});
