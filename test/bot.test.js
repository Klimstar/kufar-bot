import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from '../bot.js';
import { ad } from '../search.js';
const item = ad({
  subject: 'iPhone 15 Pro',
  type: 'sell',
  category: 17010,
  account_id: 'abc',
  ad_id: 1234,
  company_ad: false,
  price_byn: 155000,
});
const add = '/add iPhone 15 Pro | 1400';
const updates = (text, id = 7, type = 'private') => ({
  message: { chat: { id, type }, from: { id }, text },
});
function setup(opts = {}) {
  const log = [],
    out = [];
  let buttons;
  const bot = new Bot({
    file: ':memory:',
    owner: 7,
    notify: async (t, items) => {
      log.push(t);
      buttons = items;
    },
    lookup: async () => item,
    find: async (r, g, skip) => (skip(item) ? [] : [item]),
    send: async (a, t, ok) => {
      if (await ok()) out.push(t);
      else throw Error('отмена');
    },
    ...opts,
  });
  const button = (label = 'Включить') => buttons.find(([text]) => text === label)[1];
  const click = (data = button()) =>
    bot.receive({ callback_query: { from: { id: 7 }, message: updates('').message, data } });
  return { bot, out, log, say: (t) => bot.receive(updates(t)), button, click };
}
test('доступ в приватном чате; по умолчанию только поиск и уведомления', async () => {
  const { bot, log, say, out } = setup();
  await bot.receive(updates(add, 8));
  await bot.receive(updates(add, 7, 'group'));
  assert.equal(log.length, 0);
  await say(add);
  await bot.tick();
  await bot.tick(true);
  assert.equal(out.length, 0);
  assert.equal(log.filter((t) => t.includes(item.url)).length, 1);
  await say('/view 1');
  assert.match(log.at(-1), /iPhone 15 Pro/);
});
test('кнопка на одну отправку не подтверждает новый лимит в три отправки', async () => {
  const { bot, say, button, click } = setup();
  await say(add);
  await click(button('Автоотправка'));
  const old = button();
  await say('/auto 1 3');
  const current = button();
  await click(old);
  assert.equal(bot.row(1).remaining, 0);
  await click(current);
  assert.equal(bot.row(1).remaining, 3);
});
test('команда и старая кнопка без кода не заменяют нажатие текущей кнопки', async () => {
  const { bot, say, button, click } = setup();
  await say(add);
  await say('/auto 1');
  const first = button();
  assert.ok(Buffer.byteLength(first) <= 64);
  await say('/confirm 1');
  assert.equal(bot.row(1).remaining, 0);
  await click('/confirm 1');
  assert.equal(bot.row(1).remaining, 0);
  await say(first);
  assert.equal(bot.row(1).remaining, 0);
  await click(first);
  assert.equal(bot.row(1).remaining, 1);
});
test('повторное нажатие не восстанавливает лимит даже при новом запросе с тем же лимитом', async () => {
  const { bot, say, button, click } = setup();
  await say(add);
  await say('/auto 1');
  const first = button();
  await click(first);
  assert.equal(bot.row(1).remaining, 1);
  await bot.tick();
  await bot.dispatch();
  await click(first);
  assert.equal(bot.row(1).remaining, 0);
  await say('/auto 1');
  const next = button();
  await click(first);
  assert.equal(bot.row(1).remaining, 0);
  await click(next);
  assert.equal(bot.row(1).remaining, 1);
  await say('/list');
  await click('/view 1');
  await click(button('Выключить авто'));
  assert.equal(bot.row(1).remaining, 0);
});
test('кнопка подтверждения истекает через три минуты', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { bot, say, click } = setup();
  await say(add);
  await say('/auto 1 2');
  now += 180000;
  await click();
  assert.equal(bot.row(1).remaining, 0);
  await say('/auto 1 2');
  now += 179999;
  await click();
  assert.equal(bot.row(1).remaining, 2);
});
test('включение по кнопке после показа цены, одна отправка на продавца даже по разным правилам', async () => {
  const { bot, say, click, out, log } = setup();
  await say(add);
  await say('/auto 1');
  assert.match(log.at(-1), /1400/);
  await click();
  await bot.tick(true);
  await bot.dispatch();
  assert.equal(out.length, 1);
  assert.match(out[0], /1400 BYN/);
  await say(add + ' | до=1700');
  await say('/auto 2');
  await click();
  assert.equal(bot.row(2).remaining, 1);
  await bot.tick(true);
  await bot.dispatch();
  assert.equal(out.length, 1);
});
test('пауза во время подготовки не допускает отправки', async () => {
  let clicks = 0;
  const { bot, say, click } = setup({
    send: async (a, m, ok) => {
      await say('/stop');
      if (await ok()) clicks++;
      else throw Error('отмена');
    },
  });
  await say(add);
  await say('/auto 1');
  await click();
  assert.equal(bot.row(1).remaining, 1);
  await bot.tick(true);
  await bot.dispatch();
  assert.equal(clicks, 0);
});
