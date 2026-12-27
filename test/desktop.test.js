import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as browser from '../browser.js';

test('Chrome can be installed system-wide or in the current Mac account', () => {
  const suffix = '/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(browser.findChrome('darwin', {}, '/Users/A B', p => p === '/Applications'+suffix), '/Applications'+suffix);
  assert.equal(browser.findChrome('darwin', {}, '/Users/A B', p => p.startsWith('/Users/')), '/Users/A B/Applications'+suffix);
  assert.equal(browser.findChrome('win32', {LOCALAPPDATA: 'C:\\User'}, '', () => true), 'C:\\User\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(browser.findChrome('darwin', {}, '/Users/X', () => false), undefined);
});
test('single-instance guard is local to the data folder and release does not erase state', async t => {
  const { lock } = await import('../instance.js');
  const dir = mkdtempSync(join(tmpdir(), 'kufar desktop '));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const first=lock(dir);
  try { assert.throws(()=>lock(dir), /уже запущен/); lock(join(dir,'other')).close(); }
  finally {first.close()}
  lock(dir).close();
});
test('main keeps the instance lock after run returns until process exit', async t => {
  const { lock } = await import('../instance.js');
  const cwd = mkdtempSync(join(tmpdir(), 'kufar lifetime '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, '.local');
  // Run the default command offline, then keep it alive as an unfinished tick would.
  const preload = `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      if (!url.endsWith('/telegram.js')) return next(url, context);
      return {
        format: 'module', shortCircuit: true,
        source: 'export const local = () => ({}), run = async () => {}, setup = null, bindIdentity = null;',
      };
    }});
    process.once('beforeExit', () => {
      process.channel.ref();
      process.send('returned');
    });
  `;
  const child = fork(new URL('../main.js', import.meta.url), [], {
    cwd, timeout: 10000, env: { TMPDIR: tmpdir(), TMP: tmpdir(), TEMP: tmpdir() },
    execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(preload)],
  });
  const exited = once(child, 'exit');
  try {
    const [message] = await Promise.race([once(child, 'message'), exited]);
    assert.equal(message, 'returned');
    assert.throws(() => lock(dir).close(), /уже запущен/);
  } finally {
    if (child.connected) child.disconnect();
    assert.deepEqual(await exited, [0, null]);
  }
  lock(dir).close();
});
