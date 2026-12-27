import { getJSON } from './network.js';
import { setTimeout as delay } from 'node:timers/promises';

const families = {
  iphone: 17010,
  ipad: 17050,
  macbook: 16040,
  'apple watch': 17090,
  airpods: 5100,
  'mac mini': 16020,
  'mac studio': 16020,
  'mac pro': 16020,
  imac: 16020,
};
const clean = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/айфон/g, 'iphone')
    .replace(/макбук/g, 'macbook')
    .replace(/айпад/g, 'ipad')
    .replace(/про(?=\s|$)/g, 'pro')
    .replace(/макс(?=\s|$)/g, 'max')
    .replace(/м(?=\d)/g, 'm')
    .replace(/(iphone|ipad|macbook|airpods)(?=\d|pro|air)/g, '$1 ')
    .replace(/(\d)(?=pro|plus|mini|max)/g, '$1 ')
    .replace(/promax/g, 'pro max')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\s+/g, ' ')
    .trim();
const words = (s) =>
  clean(s)
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .trim();
const contains = (text, key) => (' ' + words(text) + ' ').includes(' ' + words(key) + ' ');
export const money = (n) =>
  String(Math.floor(n / 100)) + (n % 100 ? ',' + String(n % 100).padStart(2, '0') : '');
function amount(s) {
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(s) || !(Number(s.replace(',', '.')) > 0))
    throw Error('Цена в BYN: например 1400 или 1400,50.');
  return Math.round(Number(s.replace(',', '.')) * 100);
}
const aliases = {
  ram: 'озу',
  ssd: 'память',
  накопитель: 'память',
  экран: 'диагональ',
  батарея: 'акб',
  процессор: 'чип',
  регион: 'город',
};
const numeric = { память: 32768, озу: 1024, акб: 100, год: 2100, мм: 100, диагональ: 50 };
const choice = {
  состояние: ['бу', 'новое'],
  продавец: ['частник', 'магазин', 'все'],
  доставка: ['да', 'нет'],
  торг: ['да', 'нет'],
  cellular: ['да', 'нет'],
};
export function rule(source) {
  const parts = source
    .trim()
    .split('|')
    .map((s) => s.trim());
  const [query, price, ...tail] = parts;
  const q = clean(query).replace(/^apple (?!watch)/, '');
  const family = Object.keys(families).find((k) => q === k || q.startsWith(k + ' '));
  if (!family || query.length > 70 || !price || source.length > 500)
    throw Error('Формат: iPhone 15 Pro | 1400 | память=128; город=Минск');
  const offer = amount(price),
    f = Object.create(null);
  for (const entry of tail
    .join(';')
    .split(';')
    .filter((s) => s.trim())) {
    const pair = entry.split('=').map(clean);
    const k = Object.hasOwn(aliases, pair[0]) ? aliases[pair[0]] : pair[0];
    let v = k === 'исключить' ? entry.split('=')[1]?.split(',').map(clean).join(',') : pair[1];
    const fail = () => {
      throw Error('Проверьте фильтр «' + entry.trim() + '». Список: /help');
    };
    if (pair.length !== 2 || !v || Object.hasOwn(f, k)) fail();
    if (k === 'до' || k === 'от') v = amount(v);
    else if (Object.hasOwn(numeric, k)) {
      if (!/^\d+(?:\.\d+)?%?$/.test(v) || (v.endsWith('%') && k !== 'акб')) fail();
      v = Number(v.replace('%', ''));
      if (!v || v > numeric[k] || (k !== 'диагональ' && !Number.isInteger(v))) fail();
    } else if (Object.hasOwn(choice, k)) {
      if (k === 'состояние') v = v.replace('б/у', 'бу');
      if (!choice[k].includes(v)) fail();
    } else if (!['город', 'цвет', 'чип', 'sim', 'исключить', 'слова'].includes(k) || !words(v)) fail();
    f[k] = v;
  }
  if (f.до && Math.max(offer, f.от || 0) > f.до)
    throw Error('Верхняя граница ниже предложения или минимума.');
  return { source, query: q, family, cat: families[family], offer, f: { продавец: 'частник', ...f } };
}
export function ad(raw) {
  const p = Object.fromEntries(
    (raw.ad_parameters || []).map((x) => [x.p, clean([x.vl].flat().join(' '))]),
  );
  const id = String(raw.ad_id),
    title = String(raw.subject || '').trim();
  return {
    id,
    title,
    url: `https://www.kufar.by/item/${id}`,
    seller: raw.account_id,
    cat: Number(raw.category),
    price: Number(raw.price_byn),
    company: raw.company_ad,
    own: raw.is_mine,
    type: raw.type,
    p,
    body: clean(raw.body),
    place: [p.region, p.area].filter(Boolean).join(' · '),
  };
}
const variant = /^iphone (\d{1,2}(?:e|s)?|xs|xr|x|se|air)(?: (pro max|pro|mini|plus|max|air))?(?= |$)/;
function basic(r, a) {
  const { p, price, cat, company, title } = a,
    { f } = r;
  if (
    !/^\d+$/.test(a.id) ||
    !a.seller ||
    a.own ||
    a.type !== 'sell' ||
    cat !== r.cat ||
    !Number.isSafeInteger(price) ||
    price < Math.max(f.от || 0, r.offer) ||
    price > (f.до ?? Infinity)
  )
    return false;
  if (f.продавец !== 'все' && company !== (f.продавец === 'магазин')) return false;
  if (Object.entries(p).some(([k, v]) => k.endsWith('_brand') && v && v !== 'apple')) return false;
  const t = words(title);
  if (
    /^(?:коробка|кейс|правый|левый|чехол|ремешок|ремонт|куплю|выкуп|дисплей|стекло|запчасти)|(?:^| )(?:копия|реплика|муляж|на запчасти|нерабочий|под восстановление|для iphone|для ipad|для macbook|только обмен|заблокирован)(?: |$)/.test(
      t,
    )
  )
    return false;
  const model = words(p.phones_model).replace(/^apple /, '');
  if (!contains(t, r.query) && !contains(model, r.query)) return false;
  const wanted = words(r.query).match(variant)?.[0];
  if (wanted) {
    const actual = t
      .match(/(?:^| )iphone .*/)?.[0]
      .trim()
      .match(variant)?.[0];
    if (
      (actual && actual !== wanted) ||
      (model.startsWith('iphone ') && model.match(variant)?.[0] !== wanted)
    )
      return false;
  }
  if (f.город && ![p.area, p.region].includes(f.город)) return false;
  if (f.состояние && p.condition?.replace('б/у', 'бу') !== f.состояние) return false;
  if (f.доставка && (p.delivery_enabled === 'да' || p.delivery_pro === 'да') !== (f.доставка === 'да'))
    return false;
  if (f.sim && p.phablet_phones_sim && !contains(p.phablet_phones_sim, f.sim)) return false;
  return true;
}
const colors = {
  синий: 'blue син(?:ий|ем|его|яя|яя|юю)',
  черный: 'black черн(?:ый|ом|ая|ого|ую)',
  белый: 'white бел(?:ый|ом|ая|ого|ую)',
  серый: 'gray grey сер(?:ый|ом|ая|ого)',
  серебристый: 'silver серебрист(?:ый|ом|ая|ого)',
  золотой: 'gold золот(?:ой|ом|ая|ого)',
  зеленый: 'green зелен(?:ый|ом|ая|ого)',
  розовый: 'pink розов(?:ый|ом|ая|ого)',
  красный: 'red красн(?:ый|ом|ая|ого)',
  фиолетовый: 'purple фиолетов(?:ый|ом|ая|ого)',
  голубой: 'голуб(?:ой|ом|ая|ого)',
};
function hasColor(text, v) {
  const alternatives = Object.entries(colors).find(
    ([key, list]) => key === v || list.split(' ').includes(v),
  )?.[1];
  return alternatives
    ? new RegExp(`(?:^| )(?:${alternatives.replaceAll(' ', '|')})(?: |$)`).test(words(text))
    : contains(text, v);
}
function capacity(s) {
  const m = s?.match(/(\d+)\s*(tb|тб|gb|гб)/);
  return m ? +m[1] * (/tb|тб/.test(m[2]) ? 1024 : 1) : null;
}
export function match(r, a) {
  if (!basic(r, a)) return false;
  const { f } = r,
    { p } = a,
    title = clean(a.title),
    text = title + ' ' + a.body;
  const param = (re) => Object.entries(p).find(([k]) => re.test(k))?.[1];
  if (
    /не включается|на запчасти|не работает|неисправен|только обмен|icloud lock|левый наушник|правый наушник|под восстановление/.test(
      text,
    ) ||
    /(?:128|256|512|1024)\s*\/\s*(?:128|256|512|1024)/.test(title)
  )
    return false;
  if (f.исключить && f.исключить.split(',').some((s) => s.trim() && text.includes(s.trim())))
    return false;
  if (f.слова && !contains(text, f.слова)) return false;
  if (f.цвет && !hasColor(param(/_color$/) || text, f.цвет)) return false;
  if (f.sim && !contains(p.phablet_phones_sim || text, f.sim)) return false;
  if (
    f.торг &&
    (p.auction === 'торг уместен' || /торг уместен|возможен торг/.test(text)) !== (f.торг === 'да')
  )
    return false;
  if (
    f.cellular &&
    (p.phablet_tablets_cellular === 'да' || contains(title, 'cellular')) !== (f.cellular === 'да')
  )
    return false;
  if (f.год && !contains(text, f.год)) return false;
  if (f.мм && !new RegExp(`(?:^|\\D)${f.мм}\\s*(мм|mm)`).test(text)) return false;
  if (f.чип) {
    const chip = param(/_processor$/) || text;
    if (
      !contains(chip, f.чип) ||
      (/^m\d+$/.test(f.чип) && new RegExp(f.чип + ' (max|pro|ultra)').test(chip))
    )
      return false;
  }
  const pair = text.match(
    /(?:^|\D)(4|8|12|16|18|24|32|36|48|64|96|128)\s*(?:gb|гб)?\s*\/\s*(64|128|256|512|1024|2048|4096|8192)(?!\d)/,
  );
  // Выделяем подписи ОЗУ до поиска накопителя, независимо от порядка единиц и метки.
  const ramLabel = /(?:оперативн[а-я]*(?:\s+памят[а-я]*)?|ram|озу|unified memory)/.source;
  const ramSize = /(\d{1,3})(?!\d)\s*(?:gb|гб)?/.source;
  const ramPattern = new RegExp(`(?:${ramLabel}\\s*[:=-]?\\s*${ramSize}|(?<!\\d)${ramSize}\\s*${ramLabel})`, 'g');
  let labeledRam;
  const storageText = text.replace(ramPattern, (_, after, before) => {
    labeledRam ??= Number(after || before);
    return ' ';
  });
  const ram = capacity(param(/_ram$/)) || Number(pair?.[1]) || labeledRam;
  if (f.озу && ram !== f.озу) return false;
  if (f.память) {
    const fromField = capacity(param(/_memory$|_hdd_volume$/));
    const sizes = [
      ...storageText.matchAll(
        /(?:^|[^\d])((?:64|128|256|512|1024|2048|4096|8192)\s*(?:гб|gb)|[1248]\s*(?:tb|тб))(?!\d)/g,
      ),
    ].map((m) => capacity(m[1]) || Number(m[1]));
    const disk = fromField || Number(pair?.[2]) || ([...new Set(sizes)].length === 1 ? sizes[0] : null);
    if (disk !== f.память) return false;
  }
  if (f.диагональ) {
    const field = param(/_diagonal$/) || '';
    const exact = /более|менее|от |до | - /.test(field) ? null : parseFloat(field);
    const d =
      exact ||
      Number(
        text.match(/(\d{1,2}(?:\.\d)?)\s*(?:["“”″]|''|дюйм)/)?.[1] ||
          title.match(/(?:macbook|ipad)(?: air| pro| mini)? (1[013456](?:\.\d)?)(?!\d)/)?.[1],
      );
    if (d !== f.диагональ && !(Number.isInteger(f.диагональ) && Math.floor(d) === f.диагональ))
      return false;
  }
  if (f.акб) {
    const battery = Number(
      text.match(/(?:акб|батаре\S*|емкост\S*|battery|аккум\S*)[^\d%]{0,20}(100|\d{2})\s*%/)?.[1] ||
        text.match(/(100|\d{2})\s*%\s*(?:акб|батаре|аккум)/)?.[1],
    );
    if (!(battery >= f.акб)) return false;
  }
  return true;
}
export const offerText = (r, a) =>
  `Здравствуйте! Рассмотрите, пожалуйста, ${money(r.offer)} BYN за «${a.title.replace(/\s+/g, ' ').slice(0, 100)}»?`;
let gate = Promise.resolve();
function request(path) {
  const call = gate.then(() => getJSON(path));
  gate = call.catch(() => {}).then(() => delay(2100));
  return call;
}
export async function detail(id, get = request) {
  if (!/^\d+$/.test(id)) throw Error('Неверный ID');
  const { result } = await get(`/search-api/v2/item/${id}/rendered`);
  if (String(result?.ad_id) !== String(id)) throw Error('Карточка недоступна');
  return ad(result);
}
export async function search(r, get = request, skip = () => false, limit = 5, reject = () => {}) {
  const args = new URLSearchParams({ query: r.query, cat: r.cat, size: 100 });
  const data = await get('/search-api/v2/search/rendered-paginated?' + args);
  if (!Array.isArray(data.ads)) throw Error('Изменился формат поиска');
  const rows = [];
  let budget = 8;
  for (const raw of data.ads) {
    const item = ad(raw);
    if (!basic(r, item) || skip(item)) continue;
    let full;
    try {
      full = await detail(item.id, get);
    } catch (e) {
      if (!/HTTP 404|HTTP 410/.test(e.message)) throw e;
    }
    if (full && match(r, full) && !skip(full)) rows.push(full);
    else reject(item);
    if (!--budget || rows.length >= limit) break;
  }
  return rows;
}
