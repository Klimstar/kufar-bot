import test from 'node:test';
import assert from 'node:assert/strict';
import { rule, match, ad, search, offerText } from '../search.js';
const raw = {
  subject: 'iPhone 15 pro 128 Gb',
  type: 'sell',
  category: 17010,
  account_id: 'abc',
  ad_id: 1234,
  company_ad: false,
  price_byn: '155000',
  body: 'В синем цвете. АКБ: 91%',
  ad_parameters: Object.entries({
    phones_model: 'iPhone 15 Pro',
    phones_brand: 'Apple',
    phablet_phones_memory: '128 ГБ',
    region: 'Брестская обл.',
    area: 'Кобрин',
    condition: 'Б/у',
    delivery_enabled: 'Да',
    phablet_phones_sim: ['eSIM', 'SIM'],
  }).map(([p, vl]) => ({ p, vl })),
};
const r = rule(
  'iPhone 15 Pro | 1300,50 | память=128; цвет=синий; акб=90; состояние=бу; город=Кобрин; до=1600; доставка=да; sim=esim',
);
test('карточка: фильтрация, копейки и предложение', () => {
  const a = ad(raw);
  assert.equal(a.price, 155000);
  assert.equal(r.offer, 130050);
  assert.ok(match(r, a));
  assert.match(offerText(r, a), /1300,50 BYN/);
  for (const mod of [
    { price_byn: 160001 },
    { category: 17030 },
    { subject: 'Копия iPhone 15 Pro' },
    { body: 'Синий АКБ 82%' },
    { body: 'АКБ 100%' },
    { subject: 'iPhone 15 Pro Max' },
    { is_mine: true },
    { type: 'buy' },
  ])
    assert.ok(!match(r, ad({ ...raw, ...mod })), JSON.stringify(mod));
  assert.ok(!match(rule('iPhone 15 | 1400'), a));
});
test('неоднозначные параметры не игнорируются', () => {
  for (const line of [
    'iPhone 15 | -1',
    'iPhone | 1.222',
    'iPhone | 0',
    'iPhone | 1450 | от=1100; до=1000',
    'iPhone | 5 | памать=128',
    'iPhone | 5 | акб=101',
    'Samsung | 100',
  ])
    assert.throws(() => rule(line), line);
});
test('поиск запрашивает категорию и читает карточку только подходящей техники', async () => {
  const calls = [];
  const rows = await search(r, async (path) => {
    calls.push(path);
    return path.includes('/item/')
      ? { result: raw }
      : {
          ads: [
            { ...raw, category: 17030, ad_id: 10 },
            { ...raw, body: null },
          ],
        };
  });
  assert.equal(rows.length, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /cat=17010/);
  assert.match(calls[1], /item\/1234\/rendered/);
});
