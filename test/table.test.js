import test from 'node:test';
import assert from 'node:assert/strict';
import * as menu from '../menu.js';
import { buttons } from '../telegram.js';

const row = { id: 12, name: 'Минск AW', source: 'Apple Watch | город=Минск', active: 1, revision: 3 };
const footer = [
  [{ text: '🔎 Новый поиск', callback_data: '/new' }],
  [{ text: '⚙️ Настройки новых поисков', callback_data: '/defaults' }],
  [{ text: '🏠 Главное меню', callback_data: '/menu' }],
];

test('один поиск — тоже таблица: название, статус, удаление и настройки в одной строке', () => {
  const [text, keys] = menu.searchTable([row]);
  assert.match(text, /Мои поиски/);
  assert.match(text, /нажмите.*статус/i);
  assert.match(text, /🗑.*удалить.*⚙.*настройки/i);
  assert.deepEqual(keys.map(([, data]) => data), [
    '/view 12', '/pause 12 table 3', '/delete 12 table', '/edit 12', '/new', '/defaults', '/menu',
  ]);
  assert.deepEqual(buttons(keys).inline_keyboard, [
    [
      { text: row.name, callback_data: '/view 12' },
      { text: '✅', callback_data: '/pause 12 table 3' },
      { text: '🗑', callback_data: '/delete 12 table' },
      { text: '⚙️', callback_data: '/edit 12' },
    ],
    ...footer,
  ]);
});

test('десять поисков: статус каждой строки переключает только её текущую ревизию, даже без уведомлений', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...row, id: i + 21, revision: i, active: i % 2 }));
  const [text, keys] = menu.searchTable(rows, true);
  const keyboard = buttons(keys).inline_keyboard;
  assert.deepEqual(keyboard.slice(rows.length), footer);
  for (const [i, { id, revision, active }] of rows.entries()) {
    assert.deepEqual(keyboard[i].map((b) => b.callback_data), [
      `/view ${id}`, `/${active ? 'pause' : 'resume'} ${id} table ${revision}`, `/delete ${id} table`, `/edit ${id}`,
    ]);
    assert.equal(keyboard[i][1].text, active ? '✅' : '⏸');
  }
  assert.match(text, /Уведомления отключены для всех/);
});

test('пустая таблица предлагает создать или настроить поиск и вернуться в меню', () => {
  const [text, keys] = menu.searchTable([]);
  assert.match(text, /Поисков пока нет/);
  assert.doesNotMatch(text, /статус|Удалить|🔕/);
  assert.deepEqual(buttons(keys).inline_keyboard, footer);
});

test('краткие названия: своё имя либо город и модель из условия, без цены и переносов', () => {
  const [, keys] = menu.searchTable([
    { ...row, name: null, source: 'iPhone 15 | 900 | город=Минск' },
    { ...row, id: 13, name: ' ', source: 'MacBook Air' },
    { ...row, id: 14, name: '', source: 'iPad | регион=Брест/Гродно' },
    { ...row, id: 15, name: 'Мои\nчасы с очень длинным названием' },
  ]);
  const titles = buttons(keys).inline_keyboard.slice(0, 4).map(([b]) => b.text);
  assert.deepEqual(titles.slice(0, 3), ['Минск iPhone 15', 'MacBook Air', 'Брест+1 iPad']);
  assert.match(titles[3], /^Мои часы.*…$/);
  assert.ok(titles.every((s) => s.length <= 16));
});

test('карточка и сводка сохраняют полные название, модель и диапазон цен', () => {
  const model = 'MacBook Pro 16 M4 Max 2024 48GB 1TB';
  const named = { ...row, name: 'Ноутбук для работы', source: `${model} | до=5000`,
    max_sends: 1, interval_min: 5, max_results: 10 };
  const [text, keys] = menu.card(named);
  for (const info of [menu.summary(named), text]) {
    assert.ok(info.includes(named.name));
    assert.ok(info.includes(model));
    assert.match(info, /до 5000 BYN/);
  }
  assert.ok(buttons(keys).inline_keyboard.every((line) => line.length === 1));
  assert.ok(menu.summary({ ...named, name: null }).includes(`№12 · ${model}`));
});
