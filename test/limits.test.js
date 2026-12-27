import test from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from '../bot.js';
import { ad } from '../search.js';
const item = (n) =>
  ad({
    subject: 'iPhone 15 Pro',
    type: 'sell',
    category: 17010,
    account_id: 'abc' + n,
    ad_id: 1234 + n,
    company_ad: false,
    price_byn: 155000,
  });
function start(opts = {}) {
  const log = [];
  let current = 1,
    buttons;
  const bot = new Bot({
    file: ':memory:',
    owner: 7,
    notify: async (t, items) => {
      log.push(t);
      buttons = items;
    },
    lookup: async () => item(current),
    find: async (r, g, skip) => (skip(item(current)) ? [] : [item(current)]),
    send: async (a, t, ok) => {
      assert.ok(await ok());
      current++;
    },
    ...opts,
  });
  const chat = { id: 7, type: 'private' };
  const say = async (...commands) => {
    for (const text of commands) await bot.receive({ message: { chat, from: { id: 7 }, text } });
  };
  const confirm = () => {
    const data = buttons.find(([label]) => label === 'Включить')[1];
    return bot.receive({ callback_query: { message: { chat }, from: { id: 7 }, data } });
  };
  return { bot, say, log, confirm };
}
const add = '/add iPhone 15 Pro | 1400';
test('после трёх отправок за сутки даже новая кнопка не включает авто', async (t) => {
  let now=Date.now(); t.mock.method(Date,'now',()=>now);
  const { bot, say, confirm } = start();
  await say(add, '/auto 1 3');
  await confirm();
  assert.equal(bot.row(1).remaining, 3);
  for (let i = 0; i < 4; i++) { await bot.tick(true); await bot.dispatch(); now+=300000; }
  assert.equal(bot.row(1).remaining, 0);
  assert.equal(bot.quota(), false);
  await say('/auto 1');
  await confirm();
  assert.equal(bot.row(1).remaining, 0);
});
test('нет повтора при таймауте после клика', async () => {
  let count = 0;
  const { bot, say, log, confirm } = start({
    send: async (a, t, ok) => {
      if (await ok()) count++;
      throw Error('timeout');
    },
  });
  await say(add, '/auto 1');
  await confirm();
  await bot.tick(true);
  await bot.dispatch();
  assert.equal(bot.row(1).remaining, 0);
  await say('/auto 1');
  await confirm();
  await bot.tick(true);
  await bot.dispatch();
  await say('/history');
  assert.match(log.at(-1), /неизвестно/);
  assert.equal(count, 1);
});
test('пошаговое добавление, перепроверка изменившейся цены', async () => {
  let clicks = 0;
  const { bot, say, confirm } = start({
    lookup: async () => ({ ...item(1), price: 130000 }),
    send: async () => clicks++,
  });
  await say('/new', 'iPhone 15 Pro', '1400', '/skip', '/auto 1');
  await confirm();
  assert.equal(bot.row(1).remaining, 1);
  await bot.tick();
  await bot.dispatch();
  assert.equal(clicks, 0);
});
