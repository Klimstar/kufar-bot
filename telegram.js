import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Bot, safeError } from './bot.js';
import { commands } from './menu.js';

import { join } from 'node:path';
const path = '.local/telegram.json';
export function bindIdentity(botId, owner, dir = '.local') {
  const marker = join(dir, 'identity.json');
  const identity = JSON.stringify({ bot: String(botId), owner: String(owner) });
  mkdirSync(dir, { recursive: true });
  if (existsSync(marker)) {
    if (readFileSync(marker, 'utf8') === identity) return;
    throw Error('Эта папка связана с другим ботом или владельцем. Нужна отдельная папка.');
  }
  if (['state.sqlite', 'chrome', 'chrome-browse'].some((f) => existsSync(join(dir, f))))
    throw Error('Найдены данные без привязки к владельцу. Запуск отменён.');
  writeFileSync(marker, identity, { flag: 'wx', mode: 0o600 });
}
export function freshUpdate(u, started, now = Math.floor(Date.now() / 1000)) {
  const cb = u.callback_query,
    m = cb?.message ?? u.message;
  const command = (cb?.data ?? m?.text ?? '').trim().toLowerCase().split(/[\s@]/)[0];
  if (['/stop', '/off', '/pause', '/cancel'].includes(command)) return true;
  if (
    cb &&
    ['/menu', '/list', '/view', '/results', '/help', '/history', '/limits', '/new', '/link', '/linksave', '/defaults', '/def', '/models', '/edit', '/draft', '/daily', '/notifications'].includes(
      command,
    )
  )
    return true;
  if (['/auto', '/confirm', '/erase', '/daysave'].includes(command))
    return Number.isInteger(m?.date) && m.date >= started && now - m.date <= 180 && m.date <= now + 10;
  return !m?.date || now - m.date <= 300;
}
export function telegram(token, request = fetch) {
  return async (method, params = {}) => {
    let body;
    try {
      const res = await request(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        redirect: 'error',
        signal: AbortSignal.timeout(((params.timeout || 0) + 12) * 1000),
      });
      body = await res.json();
    } catch {
      throw Error('Telegram: нет связи с Bot API');
    }
    if (body?.ok !== true) throw Error(`Telegram: ${Number(body?.error_code) || 'ошибка ответа'}`);
    return body.result;
  };
}
export function config({ BOT_TOKEN, OWNER_ID }) {
  if (
    !/^\d{5,15}:[\w-]{25,100}$/.test(BOT_TOKEN) ||
    !/^\d{1,16}$/.test(OWNER_ID) ||
    !Number.isSafeInteger(+OWNER_ID) ||
    +OWNER_ID < 1
  )
    throw Error('Настройте Telegram: запустите start.cmd');
  return { BOT_TOKEN, OWNER_ID: +OWNER_ID };
}
export function ownerFrom(u, key) {
  const m = u.message;
  if (m?.chat?.type === 'private' && m.from?.id === m.chat.id && m.text === '/start ' + key)
    return m.from.id;
}
export async function publishMenu(api, chat_id) {
  await api('setMyCommands', { scope: { type: 'chat', chat_id }, language_code: '', commands });
  await api('setChatMenuButton', { chat_id, menu_button: { type: 'commands' } });
}
export function buttons(items) {
  if (items.keyboard) return items;
  const inline_keyboard = [];
  for (const [text, callback_data, layout] of items) {
    if (layout !== 'sameRow' || !inline_keyboard.length) inline_keyboard.push([]);
    inline_keyboard.at(-1).push({ text, callback_data });
  }
  return { inline_keyboard };
}
export function local() {
  if (process.env.BOT_TOKEN) return config(process.env);
  return existsSync(path) ? config(JSON.parse(readFileSync(path, 'utf8'))) : null;
}
export async function setup() {
  if (!process.stdin.isTTY) throw Error('Для настройки откройте start.cmd на компьютере.');
  console.log(
    'В Telegram откройте https://t.me/BotFather → /newbot. Используйте отдельного бота.\nВставьте его токен сюда и нажмите Enter. Ввод не отображается:',
  );
  const rl = createInterface({
    input: process.stdin,
    output: new Writable({
      write(c, e, cb) {
        cb();
      },
    }),
    terminal: true,
    historySize: 0,
  });
  let token;
  try {
    token = (await rl.question('')).trim();
  } finally {
    rl.close();
  }
  return pair(token, (link,username,key)=>console.log(
    `В течение 10 минут откройте ссылку и нажмите СТАРТ. Никому её не передавайте.\n${link}\nИли отправьте в личный чат @${username}: /start ${key}`,
  ));
}
export async function pair(token, showLink, api = telegram(token)) {
  config({ BOT_TOKEN: token, OWNER_ID: 1 });
  const me = await api('getMe');
  if ((await api('getWebhookInfo')).url)
    throw Error('Бот уже подключён к другому сервису. Нужен отдельный бот.');
  const key = randomBytes(16).toString('hex');
  showLink(`https://t.me/${me.username}?start=${key}`,me.username,key);
  const end = Date.now() + 600000;
  let offset = 0;
  while (Date.now() < end) {
    for (const u of await api('getUpdates', {
      offset,
      timeout: 15,
      allowed_updates: ['message', 'callback_query'],
    })) {
      offset = u.update_id + 1;
      const owner = ownerFrom(u, key);
      if (!owner) continue;
      const data = config({ BOT_TOKEN: token, OWNER_ID: owner });
      bindIdentity(me.id, owner);
      writeFileSync(path, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      console.log('Владелец Telegram подтверждён.');
      return data;
    }
  }
  throw Error('Время привязки истекло. Запустите ещё раз.');
}
export function notifier(api, chat_id) {
  return async (text, items, message_id) => {
    const body = {
      chat_id,
      text,
      link_preview_options: { is_disabled: true },
      reply_markup: items ? buttons(items) : undefined,
    };
    if (message_id && body.reply_markup?.inline_keyboard) {
      try {
        return await api('editMessageText', { ...body, message_id });
      } catch (e) {
        if (e.message !== 'Telegram: 400') throw e;
      }
    }
    return api('sendMessage', body);
  };
}
export async function run({ BOT_TOKEN, OWNER_ID }, report = () => {}, signal) {
  const api = telegram(BOT_TOKEN);
  const me = await api('getMe');
  if ((await api('getWebhookInfo')).url) throw Error('У бота настроен webhook. Нужен отдельный бот.');
  bindIdentity(me.id, OWNER_ID);
  const started = Math.floor(Date.now() / 1000);
  let lastPoll = 0,
    stopped = false;
  const notify = notifier(api, OWNER_ID);
  const shutdown = new AbortController();
  const bot = new Bot({
    file: '.local/state.sqlite',
    owner: OWNER_ID,
    signal: signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal,
    notify,
    healthy: () => !stopped && Date.now() - lastPoll < 30000,
  });
  const key = `tg:${me.id}:${OWNER_ID}`;
  let offset = Number(bot.sql('SELECT value FROM meta WHERE key=?').get(key)?.value || 0);
  console.log(`@${me.username} работает. Оставьте это окно открытым. Остановка: Ctrl+C.`);
  await publishMenu(api, OWNER_ID).catch((e) => console.warn('Меню команд: ' + safeError(e)));
  if (!bot.muted()) await bot.home();
  const timer = setInterval(() => bot.tick().catch((e) => console.error(safeError(e))), 1500);
  const sender = setInterval(() => bot.dispatch().catch((e) => console.error(safeError(e))), 5000);
  const stop = () => {
    stopped = true;
    shutdown.abort();
    clearInterval(timer);
    clearInterval(sender);
    console.log('Останавливаю…');
  };
  process.once('SIGINT', stop);
  while (!stopped) {
    try {
      const updates = await api('getUpdates', {
        offset,
        timeout: 10,
        allowed_updates: ['message', 'callback_query'],
      });
      for (const u of updates) {
        if (stopped) break;
        offset = u.update_id + 1;
        bot.sql('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, String(offset));
        if (u.callback_query)
          api('answerCallbackQuery', { callback_query_id: u.callback_query.id }).catch(() => {});
        if (!freshUpdate(u, started)) {
          if (u.callback_query?.from?.id === OWNER_ID)
            await notify('Кнопка устарела. Обновите список: /list');
          continue;
        }
        await bot.receive(u);
      }
      if (!lastPoll) report('online',me.username);
      lastPoll = Date.now();
    } catch (e) {
      report('offline');
      lastPoll = 0;
      console.error(safeError(e));
      if (/401|409/.test(e.message)) {
        stop();
        throw Error('Проверьте токен и убедитесь, что не запущена вторая копия бота.');
      }
      await delay(5000);
    }
  }
}
