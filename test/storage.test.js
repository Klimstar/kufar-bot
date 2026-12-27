import test from 'node:test';
import assert from 'node:assert/strict';
import { rule, ad, match } from '../search.js';
const item = (subject) =>
  ad({
    subject: 'iPhone 15 Pro ' + subject,
    type: 'sell',
    category: 17010,
    account_id: 'anon',
    company_ad: false,
    price_byn: 170000,
    ad_id: 1234,
  });
test('исключения с числами разделяются до нормализации десятичной запятой', () => {
  const r = rule('iPhone 15 Pro | 1400 | исключить=128,256');
  assert.equal(match(r, item('256 GB')), false);
  assert.equal(match(r, item('128 GB')), false);
  assert.equal(match(r, item('512 GB')), true);
});
test('число без единиц не считается объёмом накопителя', () => {
  const r = rule('iPhone 15 Pro | 1400 | память=256');
  assert.equal(match(r, item('256 циклов')), false);
  assert.equal(match(r, item('256GB')), true);
});
test('RAM не подменяет SSD при отсутствии структурированных параметров', () => {
  const mac = (s) => ({ ...item(''), cat: 16040, title: 'MacBook Pro ' + s });
  const small = rule('MacBook Pro | 1400 | память=64');
  const large = rule('MacBook Pro | 1400 | память=1024; озу=64');
  for (const ram of ['64 GB RAM', 'RAM: 64 GB', '64 ГБ ОЗУ', 'Оперативная память: 64 ГБ']) {
    assert.equal(match(small, mac(ram)), false, ram);
    assert.equal(match(large, mac(ram + ', 1 TB SSD')), true, ram);
  }
});
