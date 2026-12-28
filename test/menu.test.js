import test from 'node:test';
import assert from 'node:assert/strict';
import { Bot } from '../bot.js';
import * as tg from '../telegram.js';
function fixture() {
  const messages = [];
  const bot = new Bot({
    file: ':memory:',
    owner: 7,
    notify: async (text, keys) => messages.push({ text, keys }),
  });
  const chat = { type: 'private', id: 7 },
    from = { id: 7 };
  const say = (text) => bot.receive({ message: { chat, from, text } });
  const click = (data) => bot.receive({ callback_query: { message: { chat }, from, data } });
  return { bot, messages, say, click, last: () => messages.at(-1) };
}
test('главное меню: настоящая постоянная клавиатура и все переходы', async () => {
  const { say, last, bot } = fixture();
  await say('/start');
  assert.match(last().text, /Главное меню/);
  const kb = tg.buttons(last().keys);
  assert.equal(kb.is_persistent, true);
  assert.equal(kb.resize_keyboard, true);
  assert.deepEqual(kb.keyboard.map((line) => line.length), [2, 2, 2, 2]);
  for (const [label, re] of [
    ['🔎 Новый поиск', /ищем/],
    ['📋 Мои поиски', /пока нет/],
    ['🕘 История', /Отправок нет/],
    ['🔔 Уведомления', /Уведомления/],
    ['⚙️ Лимит за 24 ч', /24 ч/],
    ['❓ Помощь', /фильтры/],
    ['🔄 Проверить', /активных поисков/i],
    ['⏹ Остановить всё', /остановлены/],
  ]) {
    assert.ok(kb.keyboard.flat().some((b) => b.text === label));
    await say(label);
    assert.match(last().text, re);
  }
  assert.ok(!bot.wizard);
});
test('регистрация меню команд в личном чате владельца', async () => {
  const calls = [];
  await tg.publishMenu(async (method, body) => {
    calls.push({ method, body });
    return true;
  }, 7);
  const cmd = calls.find((c) => c.method === 'setMyCommands').body;
  assert.deepEqual(cmd.scope, { type: 'chat', chat_id: 7 });
  assert.deepEqual(
    cmd.commands.map((c) => c.command),
    ['menu', 'new', 'models', 'list', 'defaults', 'scan', 'history', 'notifications', 'daily', 'help', 'cancel', 'stop'],
  );
  assert.ok(
    calls.some(
      (c) =>
        c.method === 'setChatMenuButton' &&
        c.body.chat_id === 7 &&
        c.body.menu_button.type === 'commands',
    ),
  );
});
test('список одним сообщением, карточка, пауза, продолжить, удаление с подтверждением', async () => {
  const { say, click, messages, last, bot } = fixture();
  await say('/add iPhone 15 Pro | 1400');
  await say('/add MacBook Air | 2100');
  const n = messages.length;
  await say('📋 Мои поиски');
  assert.equal(messages.length, n + 1);
  const has = (cmd) =>
    assert.ok(
      last().keys.some((k) => k[1] === cmd),
      cmd,
    );
  has('/view 1');
  has('/view 2');
  await click('/view 2');
  assert.match(last().text, /MacBook Air/);
  has('/pause 2');
  has('/list');
  has('/limits 2');
  await click('/limits 2');
  has('/auto 2 2');
  assert.equal(bot.row(2).remaining, 0);
  await click('/pause 2');
  has('/resume 2');
  assert.equal(bot.row(2).active, 0);
  await click('/resume 2');
  has('/pause 2');
  assert.equal(bot.row(2).active, 1);
  await click('/delete 2');
  assert.ok(bot.row(2));
  has('/view 2');
  const del = last().keys.find((k) => k[1].startsWith('/erase '))[1];
  await click('/view 2');
  await click(del);
  assert.ok(bot.row(2));
  await click('/delete 2');
  await click(last().keys.find((k) => k[1].startsWith('/erase '))[1]);
  assert.ok(!bot.row(2));
  assert.ok(bot.row(1));
});
test('мастер: назад, исправление цены и отмена при нажатии меню', async () => {
  const { say, click, last, bot } = fixture();
  await say('🔎 Новый поиск');
  await say('iPhone 15 Pro');
  await say('рубли');
  assert.match(last().text, /BYN/);
  await say('1200');
  assert.ok(last().keys.some((k) => k[1] === '/back'));
  await click('/back');
  await say('1300');
  await click('/skip');
  assert.match(bot.row(1).source, /1300/);
  await say('/new');
  await say('MacBook Air');
  await say('📋 Мои поиски');
  assert.ok(!bot.wizard);
  assert.equal(bot.row(2), undefined);
});
test('навигация не истекает вместе с подтверждением', () => {
  const u = (data) => ({ callback_query: { data, message: { date: 10 } } });
  assert.ok(tg.freshUpdate(u('/view 1'), 1000, 2000));
  assert.ok(tg.freshUpdate(u('/list'), 1000, 2000));
  assert.ok(tg.freshUpdate(u('/defaults'), 1000, 2000));
  assert.ok(!tg.freshUpdate(u('/confirm 1'), 1000, 2000));
});
test('переключение карточек обновляет сообщение, а не засоряет чат', async () => {
  const calls = [];
  const notify = tg.notifier(async (method, body) => calls.push({ method, body }), 7);
  await notify('карточка', [['Назад', '/list']], 44);
  assert.equal(calls[0].method, 'editMessageText');
  assert.equal(calls[0].body.message_id, 44);
  assert.equal(calls[0].body.chat_id, 7);
  await notify('новое объявление');
  assert.equal(calls[1].method, 'sendMessage');
});
