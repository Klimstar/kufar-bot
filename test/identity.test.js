import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tg from '../telegram.js';

test('чужая привязка не наследует локальный сеанс и историю', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kufar-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  tg.bindIdentity(71, 12, dir);
  tg.bindIdentity(71, 12, dir);
  assert.throws(() => tg.bindIdentity(71, 13, dir));
  assert.throws(() => tg.bindIdentity(72, 12, dir));
  const extra = join(dir, 'legacy');
  mkdirSync(join(extra, 'chrome'), { recursive: true });
  assert.throws(() => tg.bindIdentity(71, 12, extra));
});
test('автоотправка: отклонить устаревшие кнопки до запуска и пропустить стоп', () => {
  const allowed = (data, date) =>
    tg.freshUpdate({ callback_query: { data, message: { date } } }, 1000, 1200);
  assert.equal(allowed('/confirm 1 abc', 999), false);
  assert.equal(allowed('/auto 1', undefined), false);
  assert.equal(allowed('/stop', 900), true);
  assert.equal(allowed('/confirm 1 abc', 1150), true);
  assert.equal(tg.freshUpdate({ message: { text: '/auto 1', date: 999 } }, 1000, 1100), false);
});
