export const families = {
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

const aliases = {
  apple: 'эпл эппл апл аппл', iphone: 'айфон', ipad: 'айпад айпэд айпед',
  macbook: 'макбук мэкбук', mac: 'мак мэк', imac: 'аймак аймэк', studio: 'студио студия',
  watch: 'вотч ватч воч', airpods: 'эйрподс аирподс эирподс эйрподз',
  air: 'эйр эир аир', mini: 'мини', plus: 'плюс',
  // Sellers also mix Cyrillic and Latin lookalikes in Pro Max.
  pro: 'про рro prо', max: 'макс мах мax mах маx maх мaх mаx',
  x: 'х', xs: 'хс', xr: 'хр', ultra: 'ультра', se: 'се сэ', series: 'серия серии сериес',
};
const names = new Map([['mbp', 'macbook pro'], ['mba', 'macbook air'], ['aw', 'apple watch']]);
for (const [key, variants] of Object.entries(aliases)) {
  for (const word of [key, ...variants.split(' ')]) names.set(word, key);
}
const terms = [...names.keys()].sort((a, b) => b.length - a.length);

// Split glued names only if the entire word is recognizable (not «продам»).
function expand(word) {
  const parts = [];
  let rest = word;
  while (rest) {
    const part = rest.match(/^(?:[mмs]\d+|\d+(?:\.\d+)?[eеsсc]?)/)?.[0] ||
      terms.find((term) => rest.startsWith(term));
    if (!part) return word;
    parts.push(names.get(part) || part.replace('м', 'm').replace('е', 'e').replace('с', 's'));
    rest = rest.slice(part.length);
  }
  return parts.join(' ');
}

export function normalizeModel(text) {
  return String(text ?? '')
    .toLowerCase().replaceAll('ё', 'е')
    .replace(/(\d)\+/g, '$1 plus ')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/(\d)(?=(?:gb|гб|tb|тб)(?![a-zа-я]))/g, '$1 ')
    .replace(/[a-zа-я0-9]+(?:\.\d+)?/g, expand)
    .replace(/[-‐‑–—_]/g, ' ')
    .replace(/\bmac\s+book\b/g, 'macbook')
    .replace(/\bair\s+(?:pods|подс)(?![a-zа-я])/g, 'airpods')
    .replace(/\s+/g, ' ').trim()
    .replace(/\biphone (\d{1,2})[ -][еe](?= |$)/g, 'iphone $1e')
    .replace(/^apple (?!watch\b)/, '');
}

const familyPattern = new RegExp(`(?:^| )(${Object.keys(families).join('|')})(?= |$)`, 'g');

const seYears = {
  iphone: { 2016: '1', 2020: '2', 2022: '3' },
  'apple watch': { 2020: '1', 2022: '2' },
};
const roman = { i: '1', ii: '2', iii: '3' };

const lines = {
  iphone: /^(?:\d{1,2}[esc]?|xs|xr|x|se|air)(?: pro max| pro| plus| max| mini| air| ultra)?(?= |$)/,
  ipad: /^(mini|air|pro)(?= |$)/,
  macbook: /^(air|pro)(?= |$)/,
  imac: /^pro(?= |$)/,
  'apple watch': /^(series|ultra|se)(?= |$)/,
  airpods: /^(pro|max)(?= |$)/,
};
const generation = /^(?:gen )?(\d{1,2}|i{1,3})(?:st|nd|rd|th| го| е)?(?: ?gen(?:eration)?| поколени[ея])?(?= |$)(?! (?:gb|гб|mm|мм)(?: |$))/;
const modifier = /(?:^| )(?:pro|max|plus|mini|air|ultra|se)(?: |$)/;

function computerDetails(facts, rest) {
  const { family, line } = facts;
  // Chips and years may be given on either side of the screen size.
  const chip = rest.match(/(?:^| )(m\d+(?: pro| max| ultra)?)(?= |$)/);
  if (chip) {
    facts.chip = chip[1];
    rest = rest.replace(chip[0], '').trim();
  }
  const year = rest.match(/(?:^| )20\d\d(?= |$)/);
  if (year) {
    facts.year = year[0].trim();
    rest = rest.replace(year[0], '').trim();
  }
  const size = family === 'ipad'
    ? rest.match(/^(?:\d{1,2}\.\d+|11|13)(?= |$)/)?.[0]
    : rest.match(/^[12]\d(?:\.\d+)?(?= |$)(?! (?:gb|гб|ram|озу|64|128|256|512|1024|2048|циклов)(?: |$))/)?.[0];
  if (size && (family !== 'ipad' || size.includes('.') || line === 'pro' || line === 'air')) {
    facts.size = size;
    rest = rest.slice(size.length).trim();
  }
  return rest;
}

// Keep unparsed tokens for literal fallback; facts alone may lose user constraints.
function details(family, tail) {
  const watch = family === 'apple watch';
  if (watch) tail = tail.replace(/^s ?(?=\d)/, 'series ');
  if (family === 'airpods') tail = tail.replace(/^(\d+) pro\b/, 'pro $1');
  const facts = { family };
  const line = lines[family]?.exec(tail)?.[0];
  if (line) facts.line = line;
  let rest = tail.slice(line?.length || 0).trim();
  if (family === 'ipad' || family.startsWith('mac') || family === 'imac') {
    rest = computerDetails(facts, rest);
  }
  if (family === 'ipad' || watch || family === 'airpods' || line === 'se') {
    const year = line === 'se' && seYears[family][rest.match(/^20\d\d(?= |$)/)?.[0]];
    const gen = rest.match(generation);
    if (year || gen) {
      facts.line ||= watch ? 'series' : 'base';
      facts.gen = year || roman[gen[1]] || gen[1];
      rest = rest.slice(year ? 4 : gen[0].length).trim();
    }
  }
  return { facts, tail, rest };
}

function models(text) {
  const words = normalizeModel(text).match(/[a-zа-я0-9]+(?:\.\d+)?/g)?.join(' ') || '';
  const found = [...words.matchAll(familyPattern)];
  return found.map((match, i) => {
    const tail = words.slice(match.index + match[0].length, found[i + 1]?.index).trim();
    return details(match[1], tail);
  });
}

function satisfies(wanted, actual) {
  if (!Object.entries(wanted.facts).every(([key, value]) => actual.facts[key] === value)) return false;
  // Unparsed query tokens must still match literally, not broaden to the family.
  if (!wanted.rest) return true;
  if (!(actual.tail + ' ').startsWith(wanted.tail + ' ')) return false;
  return wanted.facts.family !== 'iphone' || !modifier.test(actual.tail.slice(wanted.tail.length));
}

export function matchesModel(query, title, structured = '') {
  const [wanted, other] = models(query);
  if (!wanted || other) return false;
  const fields = models(structured);
  const titles = models(title);
  // A model field may omit the family; a bare title cannot establish it on its own.
  if (!fields.length && structured) {
    const bare = details(wanted.facts.family, normalizeModel(structured));
    if (bare.facts.line || (titles.length && bare.facts.chip)) fields.push(bare);
  }
  if (!titles.length && fields.length) titles.push(details(wanted.facts.family, normalizeModel(title)));

  // One source must satisfy the full request; a conflicting fact vetoes both.
  const facts = {};
  let exact = false;
  for (const model of [...titles, ...fields]) {
    for (const [key, value] of Object.entries(model.facts)) {
      if (key in facts && facts[key] !== value) return false;
      facts[key] = value;
    }
    if (facts.family === 'iphone' && wanted.tail) {
      if (wanted.rest && !wanted.facts.line && facts.line) return false;
      if (!wanted.rest && modifier.test(model.rest)) return false;
    }
    if (satisfies(wanted, model)) exact = true;
  }
  return exact;
}

const examples = {
  iphone: 'iPhone 15 Pro · iPhone 15 Pro Max · iPhone 14 Plus · iPhone 13 mini · iPhone 16e · iPhone SE 2 · iPhone XS Max',
  ipad: 'iPad 10 · iPad mini 6 · iPad Air 5 · iPad Pro 11 M2',
  macbook: 'MacBook Air M1 · MacBook Pro 14 M2 Pro',
  'apple watch': 'Apple Watch Series 9 · Apple Watch SE 2 · Apple Watch Ultra 2',
  airpods: 'AirPods 3 · AirPods Pro 2 · AirPods Max',
  'mac mini': 'Mac mini M2 · Mac mini M2 Pro',
  'mac studio': 'Mac Studio M2 Max · Mac Studio M2 Ultra',
  'mac pro': 'Mac Pro 2019 · Mac Pro M2 Ultra',
  imac: 'iMac 24 · iMac Pro 2017',
};

export function catalogText(family = '') {
  const key = normalizeModel(family);
  const rows = Object.hasOwn(examples, key) ? [examples[key]] : Object.values(examples);
  return [
    'Поиск Apple — примеры запросов',
    ...rows,
    'Для широкого поиска укажите только семейство или линейку. Для точного — добавьте поколение и вариант. Pro и Pro Max ищутся отдельно.',
  ].join('\n\n');
}
