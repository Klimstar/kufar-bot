import { rule, money } from './search.js';
const actions = [
  ['🔎 Новый поиск', '/new'],
  ['📋 Мои поиски', '/list'],
  ['🔄 Проверить', '/scan'],
  ['🕘 История', '/history'],
  ['❓ Помощь', '/help'],
  ['⏹ Остановить всё', '/stop'],
];
const shortcuts = new Map(actions);
export const shortcut = (text) => shortcuts.get(text) ?? text;
export const menu = {
  keyboard: [0, 2, 4].map((i) => actions.slice(i, i + 2).map(([text]) => ({ text }))),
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
  ['scan', 'Проверить активные поиски'],
  ['history', 'История предложений'],
  ['help', 'Примеры и фильтры'],
  ['cancel', 'Отменить текущий шаг'],
  ['stop', 'Остановить все поиски и отправки'],
].map(([command, description]) => ({ command, description }));
export function summary(row) {
  const r = rule(row.source);
  return `${!row.active ? '⏸' : row.remaining ? '✉️' : '🔔'} №${row.id} · ${row.source.split('|')[0].trim().slice(0, 30)} · ${money(r.offer)} BYN`;
}
export function card(row, only = false) {
  const { id, active, remaining, source } = row;
  const [name, , ...filters] = source.split('|').map((s) => s.trim());
  const state = !active
    ? '⏸ На паузе'
    : remaining
      ? `✉️ Автоотправка · осталось ${remaining}`
      : '🔔 Только уведомления';
  const text = `№${id} · ${name}\nПредложение: ${money(rule(source).offer)} BYN\n${filters.filter(Boolean).join('; ') || 'Без дополнительных фильтров'}\n\nДо ${row.max_results} за прогон · интервал ${row.interval_min} мин\n${state}`;
  const keys = [['✏️ Редактировать', `/edit ${id}`]];
  if (active)
    keys.push(remaining ? ['Выключить авто', `/off ${id}`] : ['Автоотправка', `/limits ${id}`]);
  keys.push(active ? ['⏸ Пауза', `/pause ${id}`] : ['▶️ Продолжить', `/resume ${id}`], [
    '🗑 Удалить',
    `/delete ${id}`,
  ]);
  if (!only) keys.push(['‹ Мои поиски', '/list']);
  keys.push(['🏠 Главное меню', '/menu']);
  return [text, keys];
}
