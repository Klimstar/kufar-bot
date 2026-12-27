import test from 'node:test';
import assert from 'node:assert/strict';
import * as apple from '../apple.js';

test('семейства сохраняют категории поиска Kufar', () => {
  assert.deepEqual(apple.families, {
    iphone: 17010, ipad: 17050, macbook: 16040, 'apple watch': 17090, airpods: 5100,
    'mac mini': 16020, 'mac studio': 16020, 'mac pro': 16020, imac: 16020,
  });
});

test('нормализация алиасов идемпотентна и сохраняет модель и числа', () => {
  assert.equal(typeof apple.normalizeModel, 'function');
  for (const [raw, canonical] of [
    [' Apple iPhone18ProMax ', 'iphone 18 pro max'],
    ['Айфон 17е', 'iphone 17e'], ['айфон15промакс', 'iphone 15 pro max'],
    ['МакбукЭйр М2', 'macbook air m2'], ['Mac Book Pro M1Max', 'macbook pro m1 max'],
    ['Айпэд мини6', 'ipad mini 6'], ['iPadPro 12,9', 'ipad pro 12.9'],
    ['Эппл Вотч Ультра2', 'apple watch ultra 2'], ['Apple Watch SE', 'apple watch se'],
    ['ЭйрподсПро2', 'airpods pro 2'], ['Air Pods Max', 'airpods max'],
    ['МакМини М4Про', 'mac mini m4 pro'], ['Apple Mac Studio', 'mac studio'],
    ['Мак Про', 'mac pro'], ['Аймак 24', 'imac 24'], [null, ''],
  ]) {
    assert.equal(apple.normalizeModel(raw), canonical, raw);
    assert.equal(apple.normalizeModel(canonical), canonical);
  }
});

function check(query, yes, no) {
  for (const [expected, items] of [[true, yes], [false, no]]) {
    for (const item of items) {
      const args = [query, ...[item].flat()];
      assert.equal(apple.matchesModel(...args), expected, args.join(' | '));
      assert.equal(apple.matchesModel(...args.map(apple.normalizeModel)), expected, args.join(' | '));
    }
  }
}

test('поиск семейства допускает любую линейку, но только целое имя', () => {
  assert.equal(typeof apple.matchesModel, 'function');
  check('iPhone', ['Продам Apple iPhone 15 Plus', ['Телефон', 'Айфон 17е']], ['myiPhone', 'iPad']);
  check('MacBook', ['Макбук Про', 'MacBook Air M1'], ['Mac Pro', 'Mac mini']);
  check('Mac Pro', ['Apple Mac Pro 2019'], ['MacBook Pro', 'iMac Pro', 'Mac Mini M4 Pro']);
  check('AirPods', ['Наушники AirPods Max'], ['AirPodstyle']);
  check('', [], ['iPhone 14']);
  check('ноутбук', [], ['ноутбук']);
});

test('iPhone: поколение и модификация обязательны, в том числе для открытой нумерации', () => {
  check('iPhone 18 Pro', ['Продам Apple iPhone18Pro 256GB', 'Айфон 18 ПРО, новый'],
    ['iPhone 18 Pro Max', 'айфон18промакс', 'iPhone 18', 'iPhone 17 Pro', 'iPhone 18 Pro-Max']);
  check('iPhone 13', ['iPhone 13 128 ГБ'], ['iPhone 13 mini', 'iPhone 13 Pro', 'iPhone 13 ProMax']);
  check('iPhone 8 Plus', ['Айфон 8+', 'iPhone8plus'], ['iPhone 8']);
  check('iPhone 17', ['iPhone17'], ['iPhone 17e', 'iPhone 17 е', 'iPhone 17 Air', 'iPhone 17 Pro']);
  check('iPhone 17e', ['Айфон17е', 'iPhone 17 e'], ['iPhone 17', 'iPhone 17 esim', 'iPhone 16e']);
  check('iPhone XS Max', ['iPhoneXSMax'], ['iPhone XS', 'iPhone X', 'iPhone XR']);
  check('айфон 6s', ['iPhone6S'], ['iPhone 6S Plus', 'iPhone 6']);
  check('iPhone Air', ['Айфон Эйр'], ['iPhone 17']);
});

test('SE: номер поколения не извлекается из года, памяти или слова seller', () => {
  check('iPhone SE', ['Apple iPhone SE 2020', 'Айфон СЕ2', 'iPhone SE (3rd generation)'],
    ['iPhone 17e', 'iPhone seller', 'iPhone XS']);
  check('iPhone SE 2', ['iPhone SE2', 'iPhone SE 2-го поколения', 'iPhone SE (2nd gen)', 'iPhone SE 2020'],
    ['iPhone SE', 'iPhone SE 256GB', 'iPhone SE 3', 'iPhone SE 2022', 'iPhone 2']);
  check('iPhone SE 2022', ['iPhone SE 3'], ['iPhone SE 2016', 'iPhone SE 2020']);
});

test('объявление и поле модели: достаточно одного точного свидетельства без противоречий', () => {
  check('iPhone 15 Pro', [
    ['Смартфон', 'Apple iPhone 15 Pro'], ['Телефон', '15 Pro'],
    ['iPhone 15 Pro', 'Другая модель'], ['iPhone', 'iPhone 15 Pro'],
  ], [
    ['iPhone 15 Pro', 'Apple iPhone 15 Pro Max'], ['iPhone 15 Pro Max', 'iPhone 15 Pro'],
    ['iPhone 15 Pro', '15'], ['15 Pro Max', 'Apple iPhone 15 Pro'],
    ['iPhone 15 Pro', 'iPad Pro'], ['iPhone 14 Pro', 'iPhone 15 Pro'],
    'iPhone 15 Pro / iPhone 16 Pro', 'iPhone 15 Pro Max / iPhone 15 Pro',
  ]);
  check('iPhone', [], [['iPhone 16', 'iPhone 15']]);
});

test('Mac: линейка отделена от чипа, год и диагональ не берутся из конфигурации', () => {
  check('MacBook Air', ['Макбук Эйр 13 М2'], ['MacBook Pro', ['MacBook Air', 'MacBook Pro']]);
  check('MacBook Pro M1', ['Макбук Про 13” М1 8/256'],
    ['MacBook Pro M1 Max', 'MacBook Pro M1Pro', 'MacBook Air M1', 'MacBook Pro M10']);
  check('MacBook Pro 14 M2 Pro', ['MacBook Pro M2 Pro 14” 16/512'],
    ['MacBook Pro 16 M2 Pro 14 циклов', 'MacBook Pro 14 M2 Max', 'MacBook Pro M2 Pro']);
  check('MacBook Pro 16', ['MacBook Pro 16 2019'], ['MacBook Pro M1 16/512', 'MacBook Pro 16 GB RAM']);
  check('mac mini m4', ['Мак мини М4'], ['Mac mini M4 Pro', 'Mac Studio M4 Max']);
  check('Mac Studio M2 Ultra', ['MacStudio M2Ultra'], ['Mac Studio M2 Max', 'Mac Pro M2 Ultra']);
  check('Mac Pro 2019', ['Apple Mac Pro, 2019'], ['Mac Pro 2013', 'MacBook Pro 2019']);
  check('iMac 24 M1', ['Аймак 24 М1'], ['iMac 27', 'iMac 24 M3']);
  check('iMac Pro', ['iMac Pro 2017'], ['iMac 2017']);
});

test('iPad: базовый, mini, Air, Pro; диагональ Pro не заменяет поколение', () => {
  check('iPad', ['iPad Mini 5', 'iPad Air 4'], ['iPhone 11']);
  check('iPad 10', ['Айпад 10-го поколения', 'iPad 10th gen'], ['iPad 10.2', 'iPad Pro 10.5', 'iPad Air 10']);
  check('iPad mini 6', ['Айпад мини6', 'iPad mini (6th generation)', 'iPad mini gen 6'],
    ['iPad Pro 6', 'iPad mini 64 ГБ', 'iPad mini 5', ['iPad mini 6', 'iPad Air 6']]);
  check('iPad Air 5', ['iPadAir5 M1', 'Айпэд Эйр 5-го поколения'], ['iPad Air 4', 'iPad 5']);
  check('iPad Pro 4', ['iPad Pro 11 (4th gen)', 'iPad Pro 4 поколения'], ['iPad Pro 11 M4', 'iPad Pro 3']);
  check('iPad Pro 12,9 M2', ['iPad Pro 12.9” M2'], ['iPad Pro 11 M2', 'iPad Pro 12.9 M1']);
  check('iPad Air M2', ['iPad Air 11 M2'], ['iPad Pro M2', 'iPad Air 5']);
});

test('Apple Watch: Series/S, SE и Ultra не пересекаются; размер не поколение', () => {
  check('Apple Watch', ['Эпл вотч СЕ 2', 'AppleWatch Ultra 2'], ['Smart Watch Ultra 2']);
  check('Apple Watch Series 9', ['Apple Watch 9 45mm', 'Эпл Вотч S9', 'Apple Watch Series9'],
    ['Apple Watch Series 8', 'Apple Watch SE', 'Apple Watch Ultra 2']);
  check('Apple Watch 2', ['Apple Watch Series 2'], ['Apple Watch SE 2', 'Apple Watch Ultra 2']);
  check('Apple Watch Ultra', ['AppleWatchUltra2'], ['Apple Watch Series 10']);
  check('Apple Watch Ultra 2', ['Эппл Ватч Ультра 2 49 мм'], ['Apple Watch Ultra 49mm', 'Apple Watch Ultra']);
  check('Apple Watch SE 2', ['Apple Watch SE (2nd gen)', 'Apple Watch SE2 44mm'],
    ['Apple Watch SE 44 мм', 'Apple Watch SE', 'Apple Watch Series 2']);
});

test('AirPods: обычные, Pro и Max; номер до или после Pro', () => {
  check('AirPods 2', ['AirPods 2nd gen', 'Эйрподс 2'], ['AirPods Pro 2', 'AirPods 2 Pro', 'AirPods Max']);
  check('AirPods Pro', ['AirPods Pro 2', 'ЭйрподсПро'], ['AirPods 3', 'AirPods Max']);
  check('AirPods Pro 2', ['Аирподс про 2 поколения', 'AirPods 2 Pro', 'AirPods Pro (2nd generation)'],
    ['AirPods Pro', 'AirPods Pro 1', 'AirPods Pro 2022', ['AirPods Pro 2', 'AirPods 2']]);
  check('AirPods Max', ['Air Pods Max'], ['AirPods Pro']);
});

test('неизвестные токены не отбрасываются и не обходят проверку варианта', () => {
  check('iPhone Zeta 7', ['Apple iPhone Zeta 7 silver'],
    ['iPhone 7', 'iPhone Zeta 70', 'iPhone Zeta 7 Pro', 'iPhone 15 Zeta 7']);
  check('iPhone 18 Pro special', ['iPhone 18 Pro special 256GB'],
    ['iPhone 18 Pro', 'iPhone 18 Pro Max special', 'iPhone 18 Pro speciality']);
  check('MacBook Air Z9', ['MacBook Air Z9'], ['MacBook Air Z90', 'MacBook Air M1', 'MacBook Pro Z9']);
  check('AirPods 4 ANC', ['AirPods 4 ANC'], ['AirPods 4', 'AirPods 4 without ANC']);
  check('iPad mini A17 Pro', ['iPad mini (A17 Pro)'], ['iPad mini 6', 'iPad mini A17']);
  check('iPhone 16 / iPhone 15', [], ['iPhone 16']);
  check('iPhone 15 Pro', [], ['iPhone 15 Pro Ultra', 'iPhone 15 Pro 256 GB Max']);
});

test('каталог Telegram: все семейства, выбранный раздел и рабочие примеры', () => {
  assert.equal(typeof apple.catalogText, 'function');
  const all = apple.catalogText();
  assert.match(all, /поиск/i);
  for (const [family, example] of Object.entries({
    iphone: 'iPhone 15 Pro', ipad: 'iPad mini 6', macbook: 'MacBook Air M1',
    'apple watch': 'Apple Watch Series 9', airpods: 'AirPods Pro 2',
    'mac mini': 'Mac mini M2', 'mac studio': 'Mac Studio M2 Max',
    'mac pro': 'Mac Pro 2019', imac: 'iMac 24',
  })) {
    const section = apple.catalogText(family);
    assert.ok(section.includes(example) && all.includes(example));
    assert.ok(section.length < all.length && all.length <= 3600);
    assert.ok(apple.matchesModel(example, example));
  }
  assert.match(apple.catalogText('iphone'), /Pro Max/);
  assert.equal(apple.catalogText('Айфон'), apple.catalogText('iphone'));
  assert.equal(apple.catalogText('constructor'), all);
});

test('смешанные алфавиты и слитные единицы не скрывают вариант', () => {
  check('iPhone 18 Pro', ['Айфон18Про256ГБ'], [
    'iPhone 18 Рro Мах', 'iPhone 18 Pro МАХ', ['iPhone 18ProMax256GB', 'iPhone 18 Pro'],
    ['iPhone 18 Pro 256 GB Max', 'iPhone 18 Pro'], ['iPhone 5C', 'iPhone 18 Pro'],
  ]);
  check('iPhone 18 Pro Max', ['iPhone 18 Рro Мах', 'iPhone18promax256gb'], ['iPhone 18 Pro']);
  check('iPhone 17e', ['iPhone 17-е'], ['iPhone 17 eSim']);
  check('Apple Watch Series 9', ['AppleWatchS9', 'AppleWatch S 9'], ['Apple Watch S8']);
});

test('обозначения поколений работают в запросе и в объявлении', () => {
  check('iPad mini 6-го поколения', ['iPad Mini 6'], ['iPad mini 5']);
  check('AirPods Pro 2nd generation', ['AirPods Pro II', 'AirPods Pro 2'], ['AirPods Pro 1']);
  check('iPhone SE II', ['iPhone SE 2', 'iPhone SE 2020'], ['iPhone SE III', 'iPhone SE 2022']);
  check('Apple Watch SE 2022', ['Apple Watch SE 2'], ['Apple Watch SE 2020', 'Apple Watch SE']);
  check('iPad Air 5', ['iPad Air 5gen', 'iPad Air 5 поколение'], ['iPad Air 4th gen']);
  check('iPad Pro 11 4th gen', ['iPad Pro 11 4 поколения'], ['iPad Pro 11 3 поколения']);
});

test('сокращения и дефисы дают префикс семейства для поиска', () => {
  for (const [raw, expected] of [
    ['Apple iPhone-15-Pro-Max', 'iphone 15 pro max'], ['Айфон 17-E', 'iphone 17e'],
    ['MacBook-Air М2', 'macbook air m2'], ['MBP 14 M1 Pro', 'macbook pro 14 m1 pro'],
    ['MBA M2', 'macbook air m2'], ['AW S9', 'apple watch s9'],
    ['Эйр Подс Про 2', 'airpods pro 2'], ['Айпед эйр 5', 'ipad air 5'],
  ]) {
    assert.equal(apple.normalizeModel(raw), expected);
    assert.ok(apple.matchesModel(expected, raw));
  }
  check('Apple Watch', [], ['Huawei Watch', 'Galaxy Watch S9']);
});

test('сокращённое поле и неподдерживаемая линейка не перекрывают явный конфликт', () => {
  check('Mac mini M2', [['Mac mini', 'M2']], [['Mac mini M2', 'M2 Pro']]);
  check('MacBook Air M1', [['MacBook Air M1', 'M1']], [['MacBook Air M1', 'M2']]);
  check('iPhone Zeta 7', [['iPhone Zeta 7', 'iPhone']], [['iPhone Zeta 7', 'iPhone 14']]);
  check('iPhone 17e', [['Айфон 17е', '17e']], [['iPhone 17e', '17'], ['iPhone 17', '17e']]);
  check('iPhone 15 Pro', [['Телефон', 'iPhone 15 Pro']], [['iPhone 15 Pro', 'iPhone 15 Pro / 16 Pro']]);
  check('AirPods Pro 2', [], [['AirPods 3', 'Pro 2']]);
});
