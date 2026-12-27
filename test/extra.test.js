import test from 'node:test';
import assert from 'node:assert/strict';
import { rule, ad, match, search } from '../search.js';
const raw = {
  subject: 'MacBook Air 13 M5 16/512 Silver',
  type: 'sell',
  category: '16040',
  ad_id: 421,
  company_ad: false,
  account_id: 'abc',
  price_byn: '345000',
  ad_parameters: [{ p: 'computers_laptop_diagonal', vl: `13.3'' / 33.8 см` }],
};
const spec = rule('MacBook Air | 2100 | чип=M5; озу=16; память=512; диагональ=13; цвет=silver');
test('ноутбук: диагональ, цвет, проц, пара ОЗУ/SSD', () => {
  assert.ok(match(spec, ad(raw)));
  for (const field of ['чип=m4', 'память=256', 'озу=8', 'цвет=gold', 'диагональ=13.6'])
    assert.ok(!match(rule('MacBook Air | 2100 | ' + field), ad(raw)));
});
test('не зацикливаться на первых восьми неподходящих карточках', async () => {
  const ads = Array.from({ length: 10 }, (_, i) => ({
    ...raw,
    ad_id: i + 1,
    subject: i < 9 ? 'MacBook Air 13 M5 16/512' : raw.subject,
  }));
  const api = async (p) =>
    p.includes('/item/') ? { result: ads[Number(p.split('/').at(-2)) - 1] } : { ads };
  const seen = new Set();
  const scan = () =>
    search(
      spec,
      api,
      (a) => seen.has(a.id),
      5,
      (a) => seen.add(a.id),
    );
  assert.equal((await scan()).length, 0);
  assert.equal((await scan())[0]?.id, '10');
});
test('опасные ошибки: 15 Pro Max, нерабочий товар, диапазон памяти, неоднозначный AirPods', () => {
  for (const subject of [
    'MacBook Air 13 M5 16/512 Silver на запчасти',
    'MacBook Air 13 M5 16/512 Silver не включается',
    'MacBook Air 13 M5 16/512 Silver 256/512Gb',
  ])
    assert.ok(!match(spec, ad({ ...raw, subject })), subject);
  assert.ok(
    !match(
      rule('AirPods Pro | 190'),
      ad({ ...raw, category: 5100, subject: 'AirPods Pro левый наушник' }),
    ),
  );
});
