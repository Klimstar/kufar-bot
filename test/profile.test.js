import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withChrome } from '../browser.js';

test('занятый профиль Chrome: понятная ошибка, без запуска второй копии, после освобождения работает', async () => {
  const before = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'kufar profile '));
  process.chdir(dir);
  try {
    await withChrome(async first => {
      let ran = false;
      await assert.rejects(withChrome(async () => { ran = true; }), /Профиль Chrome.*занят.*закройте/i);
      assert.equal(ran, false);
      assert.equal(first.isClosed(), false);
    });
    await withChrome(async page => assert.equal(page.isClosed(), false));
  } finally {
    process.chdir(before);
    rmSync(dir, {recursive:true, force:true, maxRetries:5});
  }
});
