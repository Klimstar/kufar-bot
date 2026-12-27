import { randomBytes } from 'node:crypto';
import { rule } from './search.js';
import { card } from './menu.js';

export function migrateSettings(db) {
  const names = db
    .prepare('PRAGMA table_info(rules)')
    .all()
    .map((c) => c.name);
  if (!names.includes('max_results'))
    db.exec(
      'ALTER TABLE rules ADD COLUMN max_results INTEGER NOT NULL DEFAULT 3 CHECK(max_results BETWEEN 1 AND 50)',
    );
  if (!names.includes('interval_min'))
    db.exec(
      'ALTER TABLE rules ADD COLUMN interval_min INTEGER NOT NULL DEFAULT 5 CHECK(interval_min BETWEEN 1 AND 1440)',
    );
}
const options = { max_results: [1, 3, 5, 10, 20, 30, 50], interval_min: [1, 2, 3, 5, 10, 15, 30, 60] };
const prompts = {
  model: 'Введите новую модель, например iPhone 15 Pro.',
  price: 'Введите новое предложение в BYN, например 1400.',
  filters: 'Введите полный набор фильтров вместо текущего. Например: память=256; город=Минск; до=2000.',
  max_results:
    'Сколько новых объявлений показать за прогон? Выберите или введите число от 1 до 50. Лимит сообщений продавцам не изменится.',
  interval_min:
    'Как часто проверять? Выберите интервал или введите от 1 до 1440 минут. Пока идёт проверка, следующая не запустится.',
};
function source(d) {
  return [d.model, d.price, d.filters].filter(Boolean).join(' | ');
}
function show(d, reply, error = '') {
  d.key = randomBytes(10).toString('base64url');
  const button = (label, action) => [label, `/draft ${d.key} ${action}`];
  const heading = `✏️ Поиск №${d.id} · Черновик\n${d.model} · ${d.price} BYN\n${d.filters || 'Без дополнительных фильтров'}\n\nДо ${d.max_results} за прогон · интервал ${d.interval_min} мин`;
  const text = error ? `${error}\n\n${heading}` : heading;
  if (!d.field)
    return reply(
      `${text}\n\nВыберите, что изменить. Настройки применятся после сохранения.${d.armed ? ' Сейчас действует прежнее правило. При сохранении автоотправка отключится.' : ''}`,
      [
        button('📱 Модель', 'model'),
        button('💰 Цена предложения', 'price'),
        button('🎛 Фильтры', 'filters'),
        button(`📋 За прогон: ${d.max_results}`, 'max_results'),
        button(`⏱ Интервал: ${d.interval_min} мин`, 'interval_min'),
        button('✅ Сохранить', 'save'),
        button('Отмена', 'cancel'),
      ],
      true,
    );
  const keys = [];
  if (options[d.field])
    for (const value of options[d.field])
      keys.push(button(String(value) + (d.field === 'interval_min' ? ' мин' : ''), `pick ${value}`));
  if (d.field === 'filters') keys.push(button('Очистить фильтры', 'clear'));
  keys.push(button('‹ Назад', 'back'), button('Отмена', 'cancel'));
  return reply(`${text}\n\n${prompts[d.field]}`, keys, true);
}
function commit(bot, row, d) {
  const updated = source(d);
  rule(updated);
  bot.db.exec('BEGIN IMMEDIATE');
  try {
    const result = bot
      .sql(
        `UPDATE rules SET source=?,max_results=?,interval_min=?,remaining=0,revision=revision+1,due=0 WHERE id=? AND revision=?`,
      )
      .run(updated, d.max_results, d.interval_min, d.id, d.revision);
    if (!result.changes) throw Error('Поиск уже изменён. Откройте карточку заново.');
    // Старые отказы не относятся к новым условиям. Отправки и показанные объявления остаются.
    if (row.source !== updated) bot.sql('DELETE FROM visits WHERE rule=?').run(-row.id);
    bot.db.exec('COMMIT');
  } catch (e) {
    bot.db.exec('ROLLBACK');
    throw e;
  }
  bot.pending.delete(row.id);
  bot.draft = null;
}
export function editSearch(bot, cmd, args, text, cb, reply) {
  const stale = () => reply('Черновик устарел. Откройте поиск заново.', [['📋 Мои поиски', '/list']]);
  if (cmd === '/edit') {
    const id = Number(args[0]);
    const row = Number.isSafeInteger(id) && bot.row(id);
    if (!row) return stale();
    const [model, price, ...tail] = row.source.split('|').map((v) => v.trim());
    bot.pending.delete(id);
    bot.draft = {
      id,
      revision: row.revision,
      model,
      price,
      filters: tail.filter(Boolean).join('; '),
      max_results: row.max_results,
      interval_min: row.interval_min,
      armed: !!row.remaining,
      until: Date.now() + 900000,
    };
    return show(bot.draft, reply);
  }
  const d = bot.draft;
  if (!d || d.until <= Date.now() || bot.row(d.id)?.revision !== d.revision) {
    bot.draft = null;
    return stale();
  }
  const action = cmd === '/draft' ? args[1] : 'input';
  if (cmd === '/draft' && (!cb || args[0] !== d.key)) return stale();
  const row = bot.row(d.id);
  if (action === 'cancel') {
    bot.draft = null;
    return reply(...card(row), true);
  }
  if (action === 'back') {
    d.field = null;
    return show(d, reply);
  }
  if (!d.field && Object.hasOwn(prompts, action)) {
    d.field = action;
    return show(d, reply);
  }
  if (action === 'save' && !d.field) {
    try {
      commit(bot, row, d);
    } catch (e) {
      return show(d, reply, e.message);
    }
    const [title, keys] = card(bot.row(row.id));
    return reply(`✅ Сохранено\n\n${title}`, keys, true);
  }
  if (!d.field) return show(d, reply, 'Выберите поле с помощью кнопки.');
  let value = text;
  if (action === 'clear' && d.field === 'filters') value = '';
  else if (action === 'pick' && options[d.field]?.includes(Number(args[2]))) value = args[2];
  else if (action !== 'input' || cb) return stale();
  if (options[d.field]) {
    if (
      !/^\d+$/.test(value) ||
      Number(value) < 1 ||
      Number(value) > (d.field === 'interval_min' ? 1440 : 50)
    )
      return show(d, reply, 'Число вне диапазона.');
    value = Number(value);
  } else {
    if (value.includes('|')) return show(d, reply, 'Введите только одно поле без символа |.');
    if (d.field === 'filters' && value === '-') value = '';
    try {
      rule(source({ ...d, [d.field]: value }));
    } catch (e) {
      return show(d, reply, e.message);
    }
  }
  d[d.field] = value;
  d.field = null;
  return show(d, reply);
}
