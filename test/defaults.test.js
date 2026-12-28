import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { searchDefaults, editDefaults } from '../defaults.js';

const factory = { interval_min: 5, max_results: 3, notifications: 1 };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta VALUES ('muted','1'), ('daily_limit','7');`);
  const bot = { sql: (s) => db.prepare(s) };
  let screen;
  function send(text, cb) {
    const [cmd, ...args] = text.split(/\s+/);
    return editDefaults(bot, cmd, args, text, cb, (text, keys, edit) => {
      for (const [, data] of keys) assert.ok(Buffer.byteLength(data) <= 64);
      screen = { text, keys, edit };
      return screen;
    });
  }
  function key(pattern) {
    const button = screen.keys.find(([label]) => pattern.test(label));
    assert.ok(button, `Нет кнопки ${pattern}: ${screen.text}`);
    return button[1];
  }
  const click = (data) => send(data, { data });
  const tap = (pattern) => click(key(pattern));
  return { bot, send, key, click, tap };
}

test('без сохранённых настроек действуют 5 минут, 3 объявления и уведомления независимо от общего режима', (t) => {
  const { bot } = fixture(t);
  assert.deepEqual(searchDefaults(bot), factory);
  assert.equal(bot.sql('SELECT count(*) n FROM meta').get().n, 2);
});

test('повреждённые значения заменяются по отдельности, лишние поля отбрасываются', (t) => {
  const { bot } = fixture(t);
  const set = bot.sql("INSERT OR REPLACE INTO meta VALUES ('search_defaults', ?)");
  for (const raw of ['{', 'null', '{}', '{"interval_min":0,"max_results":51,"notifications":2}',
    '{"interval_min":1441,"max_results":1.5,"notifications":false}']) {
    set.run(raw);
    assert.deepEqual(searchDefaults(bot), factory);
  }
  set.run('{"interval_min":"90","max_results":50,"notifications":0,"remaining":9}');
  assert.deepEqual(searchDefaults(bot), { interval_min: 5, max_results: 50, notifications: 0 });
});

test('кнопки меняют только черновик, сохранение записывает настройки новых поисков', (t) => {
  const { bot, send, tap } = fixture(t);
  assert.match(send('/defaults').text, /новых поисков/i);
  assert.equal(tap(/Интервал/).edit, true);
  tap(/^15 мин$/);
  tap(/За прогон/);
  tap(/^20$/);
  const preview = tap(/уведомления/i);
  assert.match(preview.text, /15 мин/);
  assert.match(preview.text, /20/);
  assert.match(preview.text, /уведомления: выключены/i);
  assert.deepEqual(searchDefaults(bot), factory);
  assert.match(tap(/Сохранить/).text, /Сохранено/);
  assert.equal(bot.defaultsDraft, null);
  assert.deepEqual(searchDefaults({ sql: bot.sql }), { interval_min: 15, max_results: 20, notifications: 0 });
  assert.equal(bot.sql("SELECT value FROM meta WHERE key='muted'").get().value, '1');
  assert.equal(bot.sql("SELECT value FROM meta WHERE key='daily_limit'").get().value, '7');
});

test('ручной ввод — только целые числа в пределах поля, ошибку можно исправить', (t) => {
  const { bot, send, tap } = fixture(t);
  send('/defaults');
  assert.match(send('7').text, /выберите/i);
  tap(/Интервал/);
  for (const bad of ['0', '1441', '3.5', '1e2', '1 2']) assert.match(send(bad).text, /от 1 до 1440/);
  send('1440');
  tap(/За прогон/);
  for (const bad of ['-2', '0', '51', '1.0', 'пять']) assert.match(send(bad).text, /от 1 до 50/);
  send('17');
  assert.deepEqual(searchDefaults(bot), factory);
  tap(/Сохранить/);
  assert.deepEqual(searchDefaults(bot), { interval_min: 1440, max_results: 17, notifications: 1 });
});

test('назад оставляет правки, отмена из любого шага закрывает черновик без записи', (t) => {
  const { bot, send, tap } = fixture(t);
  send('/defaults');
  tap(/уведомления/i);
  tap(/Интервал/);
  assert.match(tap(/Назад/).text, /выключены/);
  tap(/Отмена/);
  assert.equal(bot.defaultsDraft, null);
  assert.match(send('/defaults').text, /включены/);
  tap(/За прогон/);
  send('1 cancel');
  assert.ok(bot.defaultsDraft);
  tap(/Отмена/);
  assert.equal(bot.defaultsDraft, null);
  assert.equal(bot.sql('SELECT count(*) n FROM meta').get().n, 2);
});

test('сброс к заводским значениям тоже требует сохранения', (t) => {
  const { bot, send, tap } = fixture(t);
  const custom = { interval_min: 7, max_results: 9, notifications: 0 };
  bot.sql("INSERT INTO meta VALUES ('search_defaults', ?)").run(JSON.stringify(custom));
  assert.match(send('/defaults').text, /7 мин/);
  assert.match(tap(/Сброс/).text, /5 мин/);
  assert.deepEqual(searchDefaults(bot), custom);
  tap(/Сохранить/);
  assert.deepEqual(searchDefaults(bot), factory);
});

test('сохранить можно только с последнего экрана, только кнопкой и один раз', (t) => {
  const { bot, send, key, click, tap } = fixture(t);
  send('/defaults');
  const old = key(/Сохранить/);
  tap(/уведомления/i);
  const save = key(/Сохранить/);
  assert.match(click(old).text, /устарел/);
  assert.match(send(save).text, /устарел/);
  assert.match(click(`${save} 1`).text, /устарел/);
  assert.deepEqual(searchDefaults(bot), factory);
  assert.match(click(save).text, /Сохранено/);
  assert.equal(searchDefaults(bot).notifications, 0);
  assert.match(click(save).text, /устарел/);
});

test('черновик истекает через 15 минут, кнопки и ручной ввод больше не работают', (t) => {
  const { bot, send, tap } = fixture(t);
  const now = t.mock.method(Date, 'now', () => 1000);
  send('/defaults');
  tap(/уведомления/i);
  now.mock.mockImplementation(() => 901000);
  assert.match(tap(/Сохранить/).text, /устарел/);
  assert.equal(bot.defaultsDraft, null);
  assert.deepEqual(searchDefaults(bot), factory);
  send('/defaults');
  tap(/Интервал/);
  now.mock.mockImplementation(() => 1801000);
  assert.match(send('77').text, /устарел/);
  assert.equal(bot.defaultsDraft, null);
});
