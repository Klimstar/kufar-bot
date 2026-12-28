import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { rule, searchSource, amount, validateTemplate, defaultTemplate, importSearch } from './search.js';
import { card, sendSchedule, priceInfo } from './menu.js';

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
  const settings = {
    name: "TEXT NOT NULL DEFAULT ''",
    message_template: "TEXT NOT NULL DEFAULT ''",
    max_sends: 'INTEGER NOT NULL DEFAULT 1 CHECK(max_sends BETWEEN 1 AND 50)',
    send_interval: 'INTEGER NOT NULL DEFAULT 0 CHECK(send_interval BETWEEN 0 AND 1440)',
    last_send: 'INTEGER NOT NULL DEFAULT 0',
    notifications: 'INTEGER NOT NULL DEFAULT 1 CHECK(notifications IN (0,1))',
  };
  for (const [name, definition] of Object.entries(settings))
    if (!names.includes(name)) db.exec(`ALTER TABLE rules ADD COLUMN ${name} ${definition}`);
}
const options = {
  max_results: [1, 3, 5, 10, 20, 30, 50], interval_min: [1, 2, 3, 5, 10, 15, 30, 60],
  max_sends: [1, 2, 3, 5, 10, 20, 50], send_interval: [0, 1, 5, 10, 15, 30, 60, 120],
};
const prompts = {
  name: 'Введите короткое название для таблицы, например «Минск Mac» (до 40 символов). Условия поиска не изменятся.',
  link: 'Вставьте новую ссылку на поиск Куфара. После сохранения подборка будет собрана заново.',
  model: 'Введите новую модель, например iPhone 15 Pro.',
  price: 'Введите сумму в BYN для {цена} или очистите поле. Она не ограничивает поиск.',
  minimum: 'Минимальная цена объявления в BYN, включительно. Можно оставить пустой.',
  maximum: 'Максимальная цена объявления в BYN, включительно. Можно оставить пустой.',
  filters: 'Введите другие фильтры, например: память=256; город=Минск. Цены меняются отдельными кнопками.',
  message_template: 'Отправьте свой текст одним сообщением до 1000 символов. {цена} — ваша сумма без валюты, {название} — заголовок объявления. Можно без подстановок: ничего не добавлю.\n\nНапример: Здравствуйте! Заберу за {цена} BYN. Вам подходит?',
  max_sends: 'Скольким продавцам можно написать за один прогон? От 1 до 50, не больше найденного и подтверждённого количества. Само сохранение отправку не включает.',
  send_interval: 'Пауза между сериями отправок: 1–1440 минут. 0 — столько же минут, сколько между поисками. Очередь работает отдельно, без запуска поиска.',
  max_results:
    'Сколько новых объявлений показать за прогон? Выберите или введите число от 1 до 50. Лимит сообщений продавцам не изменится.',
  interval_min:
    'Как часто проверять? Выберите интервал или введите от 1 до 1440 минут. Пока идёт проверка, следующая не запустится.',
};
// Account-wide settings have a separate, one-use confirmation, not a rule draft.
export function editDaily(bot, cmd, args, text, cb, reply) {
  const cancel = ['Отмена', '/cancel'];
  const old = bot.dailyLimit();
  if (cmd === '/daily') {
    bot.dailyDraft = { until: Date.now()+900000 };
    return reply(`Общий лимит за 24 часа: ${old}. Использовано: ${bot.usedToday()}.\nВыберите или введите число от 1 до 50. Журнал попыток остаётся общим для всех поисков.`,
      [...[1,2,3,5,10,20,50].map(n=>[String(n), `/daypick ${n}`]), cancel]);
  }
  const draft = bot.dailyDraft;
  if (!draft || draft.until <= Date.now()) return reply('Настройка устарела. Откройте /daily заново.');
  if (cmd === '/daysave') {
    if (!cb || !draft.key || draft.key !== args[0]) return reply('Подтвердите последнее значение или откройте /daily заново.');
    bot.dailyDraft = null;
    if (draft.value === old) return reply('Лимит не изменился.');
    bot.db.exec('BEGIN IMMEDIATE');
    try {
      bot.sql("INSERT OR REPLACE INTO meta VALUES('daily_limit', ?)").run(String(draft.value));
      bot.db.exec('UPDATE rules SET remaining=0,revision=revision+1 WHERE remaining>0; COMMIT');
    } catch (error) {
      bot.db.exec('ROLLBACK');
      throw error;
    }
    bot.pending.clear();
    return reply(`Сохранено: до ${draft.value} попыток за 24 часа. Автоотправка выключена, поиски и журнал сохранены.`, [['📋 Мои поиски','/list']], true);
  }
  const value = cmd === '/daypick' ? args[0] : text;
  draft.key = null;
  if (!/^\d+$/.test(value) || +value < 1 || +value > 50)
    return reply('Введите целое число от 1 до 50.', [cancel]);
  draft.value = Number(value);
  draft.key = randomBytes(12).toString('base64url');
  return reply(`Общий лимит попыток за 24 часа: ${old} → ${draft.value}.\nИзменение выключит автоотправку во всех поисках. Предыдущие попытки продолжат учитываться.`,
    [['✅ Сохранить', `/daysave ${draft.key}`], ['Изменить','/daily'], cancel]);
}
const prices = ['price','minimum','maximum'];
function show(d, reply, error = '') {
  d.key = randomBytes(10).toString('base64url');
  const button = (label, action) => [label, `/draft ${d.key} ${action}`];
  const heading = `✏️ Поиск №${d.id} · Черновик\n${d.model}\n${priceInfo(d, d.message_template)}\n${d.filters || 'Без дополнительных фильтров'}\n\nДо ${d.max_results} за прогон · интервал ${d.interval_min} мин`;
  const text = `${error ? error+'\n\n' : ''}${heading}\n${sendSchedule(d)}\nНазвание: ${d.name || 'автоматически'}\n\nТекст продавцу:\n${d.message_template || defaultTemplate}`;
  if (!d.field)
    return reply(
      `${text}\n\nВыберите, что изменить. Настройки применятся после сохранения.${d.armed ? ' Сейчас действует прежнее правило. При сохранении автоотправка отключится.' : ''}`,
      [
        button('🏷 Название', 'name'),
        ...(d.link ? [button('🔗 Заменить ссылку', 'link')] : [button('📱 Модель', 'model')]),
        button('💰 Цена предложения', 'price'),
        ...(d.link ? [] : [
          button(`Мин. цена объявления: ${d.minimum || '—'}`, 'minimum'),
          button(`Макс. цена объявления: ${d.maximum || '—'}`, 'maximum'),
          button('🎛 Фильтры', 'filters'),
        ]),
        button('💬 Текст продавцу', 'message_template'),
        button(`📋 За прогон: ${d.max_results}`, 'max_results'),
        button(`⏱ Интервал: ${d.interval_min} мин`, 'interval_min'),
        button(`✉️ Отправок за прогон: ${d.max_sends}`, 'max_sends'),
        button(`🕒 Интервал отправок: ${d.send_interval ? d.send_interval+' мин' : 'по поиску'}`, 'send_interval'),
        button('✅ Сохранить', 'save'),
        button('Отмена', 'cancel'),
      ],
      true,
    );
  const keys = [];
  if (d.field === 'name') keys.push(button('Вернуть автоматическое название', 'clear'));
  if (options[d.field])
    for (const value of options[d.field])
      keys.push(button(value === 0 ? 'Как интервал поиска' : String(value) + (d.field.includes('interval') ? ' мин' : ''), `pick ${value}`));
  if (d.field === 'filters') keys.push(button('Очистить фильтры', 'clear'));
  if (prices.includes(d.field)) keys.push(button('Очистить поле', 'clear'));
  if (d.field === 'message_template') keys.push(button('Стандартный текст', 'clear'));
  keys.push(button('‹ Назад', 'back'), button('Отмена', 'cancel'));
  return reply(`${text}\n\n${prompts[d.field]}`, keys, true);
}
function commit(bot, row, d) {
  const updated = searchSource(d);
  const before = rule(row.source), after = rule(updated);
  validateTemplate(d.message_template);
  bot.db.exec('BEGIN IMMEDIATE');
  try {
    const result = bot
      .sql(
        `UPDATE rules SET name=?,source=?,max_results=?,interval_min=?,message_template=?,max_sends=?,send_interval=?,remaining=0,revision=revision+1,due=0 WHERE id=? AND revision=?`,
      )
      .run(d.name, updated, d.max_results, d.interval_min, d.message_template, d.max_sends, d.send_interval, d.id, d.revision);
    if (!result.changes) throw Error('Поиск уже изменён. Откройте карточку заново.');
    // Старые отказы не относятся к новым условиям. Отправки и показанные объявления остаются.
    const criteria = r => [r.query, r.f, new Set(r.optional), r.link?.params];
    if (!isDeepStrictEqual(criteria(before), criteria(after))) {
      bot.sql('DELETE FROM visits WHERE rule=?').run(-row.id);
      bot.sql('DELETE FROM listings WHERE rule=?').run(row.id);
    }
    bot.db.exec('COMMIT');
  } catch (e) {
    bot.db.exec('ROLLBACK');
    throw e;
  }
  bot.pending.delete(row.id);
  bot.draft = null;
}
export const validName = name => [...name].length<=40 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name);
export async function editSearch(bot, cmd, args, text, cb, reply) {
  const stale = () => reply('Черновик устарел. Откройте поиск заново.', [['📋 Мои поиски', '/list']]);
  if (cmd === '/edit') {
    const id = Number(args[0]);
    const row = Number.isSafeInteger(id) && bot.row(id);
    if (!row) return stale();
    bot.pending.delete(id);
    bot.draft = {
      id,
      name: row.name,
      revision: row.revision,
      ...rule(row.source).form,
      max_results: row.max_results,
      interval_min: row.interval_min,
      message_template: row.message_template,
      max_sends: row.max_sends,
      send_interval: row.send_interval,
      field: args[1] === 'text' ? 'message_template' : args[1] === 'price' ? 'price' : null,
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
    if (d.link ? ['model','filters','minimum','maximum'].includes(action) : action==='link') return stale();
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
  if (action === 'clear' && ['name','filters','message_template',...prices].includes(d.field)) value = '';
  else if (action === 'pick' && options[d.field]?.includes(Number(args[2]))) value = args[2];
  else if (action !== 'input' || cb) return stale();
  if (d.field==='link') {
    try {
      const {form}=await importSearch(value);
      if (bot.draft!==d || bot.row(d.id)?.revision!==d.revision) return stale();
      Object.assign(d,form,{price:d.price,field:null});
      return show(d,reply);
    } catch (e) { return show(d,reply,e.message); }
  } else if (d.field==='name') {
    if (!validName(value)) return show(d,reply,'Нужно название в одну строку до 40 символов.');
  } else if (options[d.field]) {
    if (
      !/^\d+$/.test(value) ||
      Number(value) < (d.field === 'send_interval' ? 0 : 1) ||
      Number(value) > (d.field.includes('interval') ? 1440 : 50)
    )
      return show(d, reply, 'Число вне диапазона.');
    value = Number(value);
  } else if (d.field === 'message_template') {
    try {
      validateTemplate(value);
    } catch (e) {
      return show(d, reply, e.message);
    }
  } else {
    if (value.includes('|') || value.startsWith('kufar:')) return show(d, reply, 'Введите только одно поле без символа |.');
    if ((d.field === 'filters' || prices.includes(d.field)) && value === '-') value = '';
    try {
      if (prices.includes(d.field) && value) amount(value);
      if (d.field === 'filters' && /(?:^|;)\s*(от|до)\s*=/i.test(value))
        throw Error('Для границ цены используйте «Мин. цена» и «Макс. цена».');
      rule(searchSource({ ...d, [d.field]: value }));
    } catch (e) {
      return show(d, reply, e.message);
    }
  }
  d[d.field] = value;
  d.field = null;
  return show(d, reply);
}
