import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from '../bot.js';
import { buttons, freshUpdate } from '../telegram.js';
import { rule, search } from '../search.js';
const add = '/add iPhone 15 Pro | 1400 | память=128';
function fixture(opts = {}) {
  const log = [];
  const bot = new Bot({
    file: ':memory:',
    owner: 7,
    notify: async (text, keys) => log.push({ text, keys }),
    ...opts,
  });
  const chat = { type: 'private', id: 7 },
    from = { id: 7 };
  const say = (text) => bot.receive({ message: { chat, from, text } });
  const click = (data) =>
    bot.receive({ callback_query: { data, message: { chat, message_id: 12 }, from } });
  const last = () => log.at(-1);
  function key(re) {
    const btn = buttons(last().keys)
      .inline_keyboard.flat()
      .find((b) => re.test(b.text));
    assert.ok(btn, `${re}: ${last().text}`);
    assert.ok(Buffer.byteLength(btn.callback_data) <= 64);
    return btn.callback_data;
  }
  const tap = (re) => click(key(re));
  return { bot, log, say, click, last, tap, key };
}
test('старые правила получают 3 и 5 без потери id, режима и условий; настройки переживают перезапуск', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kufar-edit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.sqlite');
  const db = new DatabaseSync(file);
  db.exec(
    `CREATE TABLE rules(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,active INTEGER DEFAULT 1,remaining INTEGER DEFAULT 0,due INTEGER DEFAULT 0,revision INTEGER DEFAULT 0); INSERT INTO rules(id,source,active) VALUES(5,'MacBook Air | 2100',0);`,
  );
  db.close();
  const { bot, say, tap } = fixture({ file });
  assert.equal(bot.row(5).max_results, 3);
  assert.equal(bot.row(5).interval_min, 5);
  await say('/list');
  await tap(/MacBook Air/);
  await tap(/Редактировать/);
  await tap(/За прогон/);
  await tap(/^20$/);
  await tap(/Интервал/);
  await tap(/^1 мин/);
  await tap(/Сохранить/);
  bot.db.close();
  const next = fixture({ file }).bot;
  const r = next.row(5);
  next.db.close();
  assert.equal(r.active, 0);
  assert.equal(r.source, 'MacBook Air | 2100');
  assert.equal(r.max_results, 20);
  assert.equal(r.interval_min, 1);
});
test('модель, предложение и фильтры: черновик, проверка ввода, запись, кеш и защита от повтора', async () => {
  const { bot, say, click, last, tap, key } = fixture();
  await say(add);
  await say('/auto 1');
  const confirm = key(/Включить/);
  bot.db.exec(
    `INSERT INTO visits VALUES(1,'ok',123),(-1,'bad',123); INSERT INTO offers VALUES('42','z',1,5,'отправлено');`,
  );
  await say('/list');
  await tap(/iPhone/);
  await tap(/Редактировать/);
  await tap(/Модель/);
  await say('iPhone 16 Pro');
  await tap(/Цена/);
  await say('-1');
  assert.match(last().text, /BYN/);
  await say('1500');
  await tap(/Фильтры/);
  await say('память=256; цвет=синий');
  assert.match(bot.row(1).source, /15 Pro/);
  const save = key(/Сохранить/);
  await click(save);
  const row = bot.row(1);
  assert.equal(row.active, 1);
  assert.match(row.source, /iPhone 16 Pro \| 1500 \| память=256; цвет=синий/);
  assert.equal(bot.sql('SELECT count(*) n FROM visits').get().n, 1);
  assert.equal(bot.sql('SELECT count(*) n FROM offers').get().n, 1);
  await click(confirm);
  assert.equal(bot.row(1).remaining, 0);
  await click(save);
  assert.equal(bot.row(1).revision, row.revision);
});
test('отмена, устаревшие кнопки и выход через меню не меняют поиск', async () => {
  const { bot, say, tap, key, click } = fixture();
  await say(add);
  const original = bot.row(1);
  await say('/edit 1');
  await tap(/Фильтры/);
  await tap(/Очистить/);
  const old = key(/Сохранить/);
  await tap(/Отмена/);
  await click(old);
  assert.deepEqual(bot.row(1), original);
  await say('/edit 1');
  await tap(/Цена/);
  await say('📋 Мои поиски');
  await say('2500');
  assert.deepEqual(bot.row(1), original);
  assert.equal(
    freshUpdate({ callback_query: { data: '/edit 1', message: { date: 1 } } }, 900, 1000),
    true,
  );
});
test('лимит 20 пропускает прежний потолок восьми карточек', async () => {
  const raw = (ad_id) => ({
    ad_id,
    type: 'sell',
    category: 17010,
    account_id: 's' + ad_id,
    subject: 'iPhone 15 Pro 128 GB',
    company_ad: false,
    price_byn: 180000,
  });
  const api = async (path) =>
    path.includes('/item/')
      ? { result: raw(Number(path.split('/').at(-2))) }
      : { ads: Array.from({ length: 35 }, (_, i) => raw(i + 1)) };
  const list = await search(rule(add.slice(5)), api, () => false, 20);
  assert.equal(list.length, 20);
});
test('разные интервалы; 17 результатов одним прогоном, без дубликатов, с разбиением длинного сообщения', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  const { bot, say, tap, log } = fixture({
    find: async (r, g, skip, limit) => {
      calls.push([r.query, limit]);
      return Array.from({ length: limit }, (_, i) => ({
        id: String(i + 1),
        seller: 's' + i,
        title: 'iPhone ' + 'x'.repeat(220),
        place: 'Минск',
        price: 170000,
        url: `https://www.kufar.by/item/${i + 1}`,
      })).filter((x) => !skip(x));
    },
  });
  await say(add);
  await say('/edit 1');
  await tap(/За прогон/);
  await say('51');
  await say('17');
  await tap(/Интервал/);
  await say('0');
  await say('1');
  await tap(/Сохранить/);
  await say('/add MacBook Air | 2100');
  await bot.tick();
  assert.deepEqual(
    calls.map((x) => x[1]),
    [17, 3],
  );
  assert.equal(bot.row(1).due, now + 60000);
  assert.equal(bot.row(2).due, now + 300000);
  const alerts = log.filter((m) => m.text.includes('https://'));
  assert.ok(alerts.length < 10);
  assert.ok(alerts.every((m) => m.text.length <= 4096));
  assert.equal(
    alerts.reduce((n, m) => n + m.text.split('https://').length - 1, 0),
    20,
  );
  now += 59000;
  await bot.tick();
  assert.equal(calls.length, 2);
  now += 1000;
  await bot.tick();
  assert.equal(calls.length, 3);
  assert.equal(log.filter((m) => m.text.includes('https://')).length, alerts.length);
});
test('сохранение во время прогона отменяет старую выдачу и сбрасывает авто', async () => {
  let invoke;
  const { bot, say, tap, log } = fixture({
    find: async () => {
      await invoke();
      return [{ id: 'old', url: 'https://stale' }];
    },
  });
  await say(add);
  await say('/auto 1');
  await tap(/^Включить/);
  await say('/edit 1');
  await tap(/Цена/);
  await say('1300');
  invoke = () => tap(/Сохранить/);
  await bot.tick();
  assert.equal(bot.row(1).remaining, 0);
  assert.ok(!log.some((m) => m.text.includes('https://stale')));
});
