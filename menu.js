import { rule, defaultTemplate, usesPrice } from './search.js';
const actions = [
  ['🔎 Новый поиск', '/new'],
  ['📋 Мои поиски', '/list'],
  ['🔄 Проверить', '/scan'],
  ['🕘 История', '/history'],
  ['🔔 Уведомления', '/notifications'],
  ['⚙️ Лимит за 24 ч', '/daily'],
  ['❓ Помощь', '/help'],
  ['⏹ Остановить всё', '/stop'],
];
const shortcuts = new Map(actions);
export const shortcut = (text) => shortcuts.get(text) ?? text;
export const menu = {
  keyboard: [0, 2, 4, 6].map((i) => actions.slice(i, i + 2).map(([text]) => ({ text }))),
  resize_keyboard: true,
  is_persistent: true,
  one_time_keyboard: false,
  input_field_placeholder: 'Выберите действие или введите команду',
};
export const commands = [
  ['menu', 'Главное меню'],
  ['new', 'Создать поиск'],
  ['models', 'Справочник моделей Apple'],
  ['list', 'Мои поиски и автоотправка'],
  ['defaults', 'Настройки новых поисков'],
  ['scan', 'Проверить активные поиски'],
  ['history', 'История предложений'],
  ['notifications', 'Уведомления по всем поискам'],
  ['daily', 'Общий лимит отправок за 24 часа'],
  ['help', 'Примеры и фильтры'],
  ['cancel', 'Отменить текущий шаг'],
  ['stop', 'Остановить все поиски и отправки'],
].map(([command, description]) => ({ command, description }));
export function sendSchedule(row) {
  const pace = `пауза между сериями от ${row.send_interval || row.interval_min} мин`;
  return `Отправка: до ${row.max_sends} за прогон · ${pace}`;
}
export function listingRange({minimum, maximum}) {
  const range = [minimum && `от ${minimum}`, maximum && `до ${maximum}`].filter(Boolean).join(' ');
  return range ? `${range} BYN` : 'без ограничений';
}
export function priceInfo(form, template) {
  const offer = form.price ? `${form.price} BYN` : 'не задана';
  const note = !usesPrice(template) ? ' (не используется в тексте)' : !form.price ? ' (нужна для {цена})' : '';
  return `Цена объявления: ${listingRange(form)}\nЦена предложения: ${offer}${note}`;
}
function shortLabel(text, limit = 16) {
  const chars = Array.from(text.replace(/\s+/g, ' '));
  return chars.length > limit ? chars.slice(0, limit - 1).join('').trimEnd() + '…' : chars.join('');
}
function tableTitle({ name, source }) {
  if (name?.trim()) return shortLabel(name.trim());
  const { form, f } = rule(source);
  const place=f.город || form.link?.location;
  if (!place) return shortLabel(form.model);
  const [first, ...others] = [place].flat();
  const city = first[0].toUpperCase() + first.slice(1);
  const area = shortLabel(city, 7) + (others.length ? `+${others.length}` : '');
  return shortLabel(`${area} ${form.model}`);
}
export function searchTable(rows, muted = false) {
  const keys = [];
  for (const row of rows) {
    const { id, revision, active } = row;
    keys.push(
      [tableTitle(row), `/view ${id}`],
      [active ? '✅' : '⏸', `/${active ? 'pause' : 'resume'} ${id} table ${revision}`, 'sameRow'],
      ['🗑', `/delete ${id} table`, 'sameRow'],
      ['⚙️', `/edit ${id}`, 'sameRow'],
    );
  }
  keys.push(['🔎 Новый поиск', '/new'], ['⚙️ Настройки новых поисков', '/defaults'], ['🏠 Главное меню', '/menu']);
  const text = rows.length
    ? `📋 Мои поиски · ${rows.length}\nНажмите на название, чтобы открыть карточку, или на статус, чтобы переключить его.\n✅ Активен · ⏸ На паузе\n🗑 Удалить · ⚙️ Настройки`
    : '📋 Мои поиски\nПоисков пока нет. Нажмите «Новый поиск», чтобы начать.';
  return [muted ? `${text}\n🔕 Уведомления отключены для всех.` : text, keys];
}
function searchTitle({ id, name }, model) {
  return [`№${id}`, name?.trim(), model].filter(Boolean).join(' · ');
}
export function summary(row) {
  const r = rule(row.source);
  const mode = !row.active ? '⏸' : row.remaining ? '✉️' : row.notifications ? '🔔' : '🔕';
  return `${mode} ${searchTitle(row, r.form.model)} · ${listingRange(r.form)}`;
}
export function card(row, only = false) {
  const { id, active, remaining, source } = row;
  const {form} = rule(source);
  const state = !active
    ? '⏸ На паузе'
    : remaining
      ? `✉️ Автоотправка · осталось ${remaining}`
      : 'Автоотправка выключена';
  const alerts = !row.notifications ? '🔕 Уведомления выключены' : row.globallyMuted ? '🔕 Уведомления отключены для всех' : '🔔 Уведомления включены';
  const text = `${searchTitle(row, form.model)}\n${priceInfo(form, row.message_template)}\n${form.filters || 'Без дополнительных фильтров'}\n\nПоиск: до ${row.max_results} за прогон · интервал ${row.interval_min} мин\n${sendSchedule(row)}\n${state}\n${alerts}\n\nТекст продавцу:\n${row.message_template || defaultTemplate}`;
  const keys = [['📋 Найденные объявления · статусы', `/results ${id} 0`],['✏️ Редактировать', `/edit ${id}`]];
  if (active)
    keys.push(remaining ? ['Выключить авто', `/off ${id}`] : ['Автоотправка', `/limits ${id}`]);
  keys.push(row.notifications ? ['🔕 Отключить уведомления', `/alerts ${id} 0`] : ['🔔 Включить уведомления', `/alerts ${id} 1`]);
  if (row.globallyMuted) keys.push(['Общие уведомления', '/notifications']);
  keys.push(active ? ['⏸ Пауза', `/pause ${id}`] : ['▶️ Продолжить', `/resume ${id}`], [
    '🗑 Удалить',
    `/delete ${id}`,
  ]);
  if (!only) keys.push(['‹ Мои поиски', '/list']);
  keys.push(['🏠 Главное меню', '/menu']);
  return [form.link ? `${text}\n\n🔗 Поиск на Куфаре:\n${form.link.url}` : text, keys];
}
