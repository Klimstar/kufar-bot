import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import * as net from '../network.js';
import * as browser from '../browser.js';

test('CONNECT: одни и те же настройки для Куфара и ресурсов входа, никакого открытого прокси', () => {
  for (const h of [
    'www.kufar.by',
    'api.kufar.by',
    'www.google.com',
    'www.gstatic.com',
    'fonts.gstatic.com',
    'fonts.googleapis.com',
    'www.recaptcha.net',
  ])
    assert.equal(net.allowedHost(h), true, h);
  for (const h of [
    'google.com.evil.example',
    'fake.google.com',
    'www.google.com:80',
    'kufar.by@localhost',
    '127.0.0.1',
    'other.example',
    'www.google.com.evil.by',
  ])
    assert.equal(net.allowedHost(h), false, h);
  assert.equal(net.isKufar('www.google.com'), false);
});
test('обычный Chrome для ручного входа: выделенный профиль, нет управления и обходных маршрутов', async () => {
  const child = new EventEmitter();
  let closed = false;
  const link = {
    server: 'http://127.0.0.1:12345',
    close: async () => {
      closed = true;
    },
  };
  const args = [];
  const session = browser.manualLogin(link, 'chrome.exe', (exe, options) => {
    assert.equal(exe, 'chrome.exe');
    args.push(...options);
    return child;
  });
  assert.ok(args.includes('--user-data-dir=' + resolve('.local/chrome')));
  assert.ok(args.includes('--proxy-server=' + link.server));
  assert.equal(args.at(-1), 'https://www.kufar.by/l');
  assert.ok(
    !args.some((a) => /proxy-bypass|remote-debug|automation|ignore-certificate|headless/.test(a)),
  );
  assert.equal(closed, false);
  child.emit('exit', 0);
  await session;
  assert.equal(closed, true);
});
test('закрытие окна управления завершает только порождённый им отдельный Chrome', async () => {
  const controller=new AbortController(), child=new EventEmitter();let closed=0,stopped=0;
  child.kill=()=>{stopped++;child.emit('exit',null)};
  const session=browser.manualLogin({server:'http://127.0.0.1:12345',close:async()=>closed++},'chrome',()=>child,{signal:controller.signal});
  controller.abort();assert.equal(stopped,1);await session;assert.equal(closed,1);
});
test('просмотр через Wi-Fi не занимает профиль входа или отправки бота', async () => {
  const child = new EventEmitter();
  const args = [];
  const link = {server:'http://127.0.0.1:12345', close:async()=>{}};
  const session = browser.manualLogin(link, 'chrome.exe', (exe, options) => {
    args.push(...options);
    return child;
  }, {browse:true});
  child.emit('exit', 0);
  await session;
  assert.deepEqual(args.filter(arg=>arg.startsWith('--user-data-dir=')), ['--user-data-dir='+resolve('.local/chrome-browse')]);
  assert.ok(args.includes('--proxy-server='+link.server));
});
test('прокси закрывается при невозможности запустить Chrome', async () => {
  let closed = false;
  const link = {
    server: 'http://127.0.0.1:12345',
    close: async () => {
      closed = true;
    },
  };
  await assert.rejects(
    browser.manualLogin(link, 'chrome.exe', () => {
      throw Error('ошибка запуска');
    }),
    /ошибка запуска/,
  );
  assert.equal(closed, true);
});
