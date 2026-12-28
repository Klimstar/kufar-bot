import { randomBytes } from 'node:crypto';

const factory = { interval_min: 5, max_results: 3, notifications: 1 };

const limits = { interval_min: 1440, max_results: 50 };
const valid = (field, n) => Number.isInteger(n) && n >= 1 && n <= limits[field];

export function searchDefaults(bot) {
  const raw = bot.sql("SELECT value FROM meta WHERE key='search_defaults'").get()?.value;
  const result = { ...factory };
  if (!raw) return result;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return result;
  }
  for (const field of Object.keys(limits)) {
    if (valid(field, saved?.[field])) result[field] = saved[field];
  }
  if (saved?.notifications === 0) result.notifications = 0;
  return result;
}

const presets = {
  interval_min: [1, 2, 3, 5, 10, 15, 30, 60],
  max_results: [1, 3, 5, 10, 20, 30, 50],
};
const navigation = [['🔎 Новый поиск', '/new'], ['📋 Мои поиски', '/list'], ['🏠 Главное меню', '/menu']];

function summary(values) {
  return `Интервал: ${values.interval_min} мин\nНовых объявлений за прогон: до ${values.max_results}\nУведомления: ${values.notifications ? 'включены' : 'выключены'}`;
}

function show(d, reply, error = '') {
  d.key = randomBytes(10).toString('base64url');
  const button = (label, action) => [label, `/def ${d.key} ${action}`];
  const cancel = button('Отмена', 'cancel');
  const title = `${error ? error + '\n\n' : ''}⚙️ Настройки новых поисков · Черновик\n${summary(d.values)}`;
  if (d.field) {
    const interval = d.field === 'interval_min';
    const keys = presets[d.field].map(n => button(String(n) + (interval ? ' мин' : ''), `pick ${n}`));
    keys.push(button('‹ Назад', 'back'), cancel);
    const prompt = interval ? 'Интервал проверки в минутах' : 'Количество новых объявлений за прогон';
    return reply(`${title}\n\n${prompt}: выберите или введите целое число от 1 до ${limits[d.field]}.`, keys, true);
  }
  return reply(`${title}\n\nНажмите «Сохранить», чтобы применить настройки только к новым поискам. Существующие поиски и общий режим уведомлений не изменятся.`, [
    button('⏱ Интервал', 'interval_min'),
    button('📋 За прогон', 'max_results'),
    button(d.values.notifications ? '🔕 Отключить уведомления' : '🔔 Включить уведомления', 'toggle'),
    button('↩️ Сбросить к заводским настройкам', 'reset'),
    button('✅ Сохранить', 'save'),
    cancel,
  ], true);
}

export function editDefaults(bot, cmd, args, text, cb, reply) {
  if (cmd === '/defaults') {
    bot.defaultsDraft = { values: searchDefaults(bot), field: null, until: Date.now() + 900000 };
    return show(bot.defaultsDraft, reply);
  }
  const d = bot.defaultsDraft;
  const stale = () => reply('Черновик устарел. Откройте настройки заново.', [['⚙️ Настройки новых поисков', '/defaults']]);
  if (!d || d.until <= Date.now()) {
    bot.defaultsDraft = null;
    return stale();
  }
  const manual = !cb && !text.startsWith('/');
  const action = manual ? 'input' : args[1];
  if (!manual) {
    if (cmd !== '/def' || !cb || args[0] !== d.key) return stale();
    if (args.length !== (action === 'pick' ? 3 : 2)) return stale();
  }
  if (action === 'cancel') {
    bot.defaultsDraft = null;
    return reply('Изменения отменены.', navigation, true);
  }
  if (manual && !d.field) return show(d, reply, 'Сначала выберите настройку кнопкой.');
  if (d.field && action === 'back') {
    d.field = null;
  } else if (d.field) {
    const input = manual ? text : args[2];
    const n = Number(input);
    if (!manual && (action !== 'pick' || !presets[d.field].includes(n))) return stale();
    if (!/^\d+$/.test(input) || !valid(d.field, n)) return show(d, reply, 'Недопустимое значение.');
    d.values[d.field] = n;
    d.field = null;
  } else if (Object.hasOwn(presets, action)) {
    d.field = action;
  } else if (action === 'toggle') {
    d.values.notifications = d.values.notifications ? 0 : 1;
  } else if (action === 'reset') {
    d.values = { ...factory };
  } else if (action === 'save') {
    bot.sql("INSERT OR REPLACE INTO meta(key,value) VALUES ('search_defaults', ?)").run(JSON.stringify(d.values));
    bot.defaultsDraft = null;
    return reply(`✅ Сохранено для новых поисков\n${summary(d.values)}`, navigation, true);
  } else return stale();
  return show(d, reply);
}
