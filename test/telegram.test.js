import test from 'node:test';
import assert from 'node:assert/strict';
import { telegram, ownerFrom, buttons, config } from '../telegram.js';
test('привязка только секретной ссылкой из личного чата', () => {
  const m = { chat: { type: 'private', id: 71 }, from: { id: 71 }, text: '/start test' };
  assert.equal(ownerFrom({ message: m }, 'test'), 71);
  assert.ok(!ownerFrom({ message: m }, 'bad'));
  assert.ok(!ownerFrom({ message: { ...m, chat: { type: 'group', id: 71 } } }, 'test'));
  assert.throws(() => config({ BOT_TOKEN: 'not a token', OWNER_ID: 1 }));
  assert.equal(buttons([['Включить', '/confirm 1']]).inline_keyboard[0][0].callback_data, '/confirm 1');
});
test('Telegram: Bot API POST, скрыть токен при ошибке; не считать ok:false успехом', async () => {
  const call = telegram('secret', async (url, params) => {
    assert.equal(params.method, 'POST');
    assert.equal(JSON.parse(params.body).offset, 22);
    return new Response(JSON.stringify({ ok: false, error_code: 409, description: 'secret' }));
  });
  await assert.rejects(
    call('getUpdates', { offset: 22 }),
    (e) => e.message.includes('409') && !e.message.includes('secret'),
  );
  await assert.rejects(
    telegram('secret', async () => {
      throw Error('secret');
    })('getMe'),
    (e) => !e.message.includes('secret'),
  );
});
