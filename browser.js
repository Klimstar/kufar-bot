import { chromium } from 'playwright-core';
import { route, isKufar } from './network.js';
import { resolve, posix, win32 } from 'node:path';
import { homedir, hostname } from 'node:os';
import { mkdirSync, existsSync, openSync, closeSync, readlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

const equal = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
export class LoginRequired extends Error {
  constructor() {
    super('Требуется вход в Куфар.');
    this.name = 'LoginRequired';
  }
}
export const loginWarning = 'Не закрывайте Chrome до завершения входа и не выходите из аккаунта Куфара. После входа закройте только окно Chrome: бот откроет его снова сам. Окно запуска бота оставьте открытым.';
const write = 'button[data-name="write_button"]:visible,button[data-cy$="-btn-write"]:visible';
export const busyWarning = 'Профиль Chrome для отправки занят. Закройте окно входа Куфара, не выходя из аккаунта, и подтвердите автоотправку заново. Для просмотра используйте Browse.';
export function chromeBusy() {
  // Probe Chrome's own lock without creating, changing or deleting any files.
  try {
    if (process.platform === 'win32') {
      closeSync(openSync(resolve('.local/chrome/lockfile'), 'r+'));
    } else {
      const owner = readlinkSync(resolve('.local/chrome/SingletonLock'));
      const match = /^(.*)-([1-9]\d*)$/.exec(owner);
      if (!match || match[1] !== hostname()) return true;
      process.kill(Number(match[2]), 0);
      return true;
    }
  } catch (e) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) return true;
    if (!['ENOENT', 'ESRCH'].includes(e.code)) throw e;
  }
  return false;
}
export async function withChrome(fn, { visible = false, temporary = false } = {}) {
  if (!temporary && chromeBusy()) throw Error(busyWarning);
  const link = await route();
  let ctx, b;
  try {
    const executablePath = findChrome();
    const opts = {
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      headless: !visible,
      serviceWorkers: 'block',
      proxy: {
        server: link.server,
      },
      args: ['--disable-quic'],
    };
    if (temporary) {
      b = await chromium.launch(opts);
      ctx = await b.newContext({ locale: 'ru-RU' });
    } else {
      mkdirSync('.local', { recursive: true });
      ctx = await chromium.launchPersistentContext(resolve('.local/chrome'), {
        ...opts,
        locale: 'ru-RU',
      }).catch(error => {
        // Chrome may acquire the lock between preflight and launch.
        if (chromeBusy() || /exitCode=21\b|ProcessSingleton|user data directory is already in use/i.test(error.message))
          throw Error(busyWarning);
        throw error;
      });
    }
    ctx.setDefaultTimeout(12500);
    return await fn(ctx.pages()[0] || (await ctx.newPage()));
  } finally {
    await ctx?.close().catch(() => {});
    await b?.close().catch(() => {});
    await link.close();
  }
}
async function cookies(page) {
  const decline = page.getByRole('button', { name: 'Отказаться', exact: true });
  await decline.click({ timeout: 2200 }).catch(() => {});
}
// Human login only. No browser control connection, credentials or CAPTCHA handling.
export async function manualLogin(link, executable, launch = spawn, { browse = false, signal } = {}) {
  let stop;
  try {
    signal?.throwIfAborted();
    const child = launch(
      executable,
      [
        '--user-data-dir=' + resolve(browse ? '.local/chrome-browse' : '.local/chrome'),
        '--proxy-server=' + link.server,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--disable-quic',
        '--new-window',
        'https://www.kufar.by/l',
      ],
      { stdio: 'ignore', shell: false },
    );
    if (browse) console.log('Куфар · отдельный профиль просмотра. Окно можно оставить открытым. Вход здесь не меняет сессию бота.');
    else console.log('В отдельном Chrome нажмите «Войти». ' + loginWarning +
      (process.platform === 'darwin' ? ' На Mac завершите отдельный Chrome через ⌘Q.' : ''));
    stop=()=>child.kill();
    signal?.addEventListener('abort',stop,{once:true});
    const [code] = await once(child, 'exit');
    if (code !== 0 && !signal?.aborted)
      throw Error('Chrome завершился с ошибкой. Закройте окно входа и повторите вход.');
  } finally {
    if (stop) signal?.removeEventListener('abort',stop);
    await link.close();
  }
}
export function findChrome(platform = process.platform, env = process.env, home = homedir(), exists = existsSync) {
  if (platform === 'darwin') {
    return ['/Applications', posix.join(home, 'Applications')]
      .map(base => posix.join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome'))
      .find(file => exists(file));
  }
  if (platform === 'win32') return [env.ProgramFiles, env.LOCALAPPDATA, env['ProgramFiles(x86)']]
    .filter(Boolean).map(base => win32.join(base, 'Google/Chrome/Application/chrome.exe'))
    .find(file => exists(file));
}
export async function login({ browse = false, signal } = {}) {
  const chrome = findChrome();
  if (!chrome) throw Error('Не найден Google Chrome.');
  mkdirSync('.local', { recursive: true });
  return manualLogin(await route(), chrome, spawn, { browse, signal });
}
function onItem(page, item) {
  const u = new URL(page.url());
  return u.origin === 'https://www.kufar.by' && u.pathname === `/item/${item.id}`;
}
export class ListingClosed extends Error {
  constructor() { super('Объявление закрыто или снято с публикации'); }
}
async function checkListing(page, item) {
  if (!onItem(page,item)) throw Error('Изменилась страница объявления');
  const notice = /^(?:(?:это )?объявление (?:уже )?(?:закрыто|удалено|неактивно|недоступно|в архиве|деактивировано|снято с (?:публикации|продажи))|товар (?:уже )?продан|продано|срок действия объявления ист[её]к)(?:[.!]|$)/i;
  if (await page.getByText(notice).filter({visible:true}).count()) throw new ListingClosed();
}
export async function openItem(page, item) {
  if (!/^\d+$/.test(item.id)) throw Error('Неверный ID объявления');
  const res = await page.goto('https://www.kufar.by/item/' + item.id, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });
  if ([404,410].includes(res?.status())) throw new ListingClosed();
  if (!res?.ok() || !onItem(page, item)) throw Error('Куфар не открыл объявление: ' + res?.status());
  await checkListing(page,item);
  const title = await page.locator('h1').first().innerText();
  if (equal(title) !== equal(item.title)) throw Error('Изменился заголовок объявления');
  await cookies(page);
  await page.locator(write).first().waitFor({ state: 'visible' });
}
// Keep DOM identities in the page: a locator re-resolved after a render could
// silently switch from the listing composer to an unrelated open chat.
const listingKeys = ['adid', 'listingid', 'itemid'];
const sellerKeys = [
  'seller',
  'sellerid',
  'recipient',
  'recipientid',
  'receiverid',
  'accountid',
  'toaccountid',
];
function watchComposer({ id, title, seller, sellerName, message, listingKeys, sellerKeys }) {
  const popup = '[data-testid="modal-container"]';
  const dialogs = `dialog,[role=dialog],[aria-modal=true],${popup}`;
  const editors =
    'textarea,[contenteditable=true],[contenteditable=""],[contenteditable="plaintext-only"],input[placeholder*="сообщен"],input[placeholder*="Сообщен"],input[name=message]';
  const sent =
    '[role=log],[data-message-id],[data-direction=outgoing],[data-cy*="message-text" i],[class*="messageBubble" i],[class*="outgoing" i]';
  const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length;
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const before = new Set(shown(document, `${dialogs},form,${editors}`));
  function locate() {
    const candidates = shown(document, editors).filter((el) => {
      const root = el.closest(dialogs) || el.closest('form');
      return root && !before.has(root) && !before.has(el);
    });
    if (!candidates.length) return null;
    if (candidates.length !== 1) throw Error('Не удалось однозначно определить чат объявления');
    const editor = candidates[0];
    const form = editor.closest('form');
    const root = editor.closest(dialogs) || form;
    if ('form' in editor && editor.form !== form) throw Error('Изменилась форма объявления');
    return { root, form, editor };
  }
  function button({ root, form }) {
    const buttons = shown(form || root, 'button,input[type=submit]').filter((el) => {
      if (el.form !== form || el.closest(dialogs) !== root.closest(dialogs)) return false;
      const label = (el.ariaLabel || el.innerText || (el.tagName === 'INPUT' && el.value) || '').trim();
      if (label) return /^отправить( сообщение)?$/i.test(label);
      return (
        /(?:^|[-_])send(?:$|[-_])/i.test(el.dataset.cy || '') || (form && el.matches('[type=submit]'))
      );
    });
    if (buttons.length > 1) throw Error('Не удалось определить кнопку отправки');
    return buttons[0];
  }
  const normalize = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  function context({ root, form }) {
    const ads = [],
      sellers = [];
    function field(name, value) {
      const key = name.replace(/[-_]/g, '').toLowerCase();
      if (listingKeys.includes(key)) ads.push(value);
      if (sellerKeys.includes(key)) sellers.push(value);
    }
    let hasTitle = false;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const owner = el.closest('form');
      if (el.closest(sent) || (owner && owner !== form) || el.closest(dialogs) !== root.closest(dialogs))
        continue;
      for (const [key, value] of Object.entries(el.dataset)) field(key, value);
      if (el.closest(editors)) continue;
      if (el.matches('input[name]')) field(el.name, el.value);
      if (el.matches('form[action],button[formaction],input[formaction]')) {
        const action = new URL(el.formAction || el.action);
        if (action.protocol !== 'https:' || !/(^|\.)kufar\.by$/.test(action.hostname))
          throw Error('Изменилась форма объявления');
        for (const [key, value] of action.searchParams) field(key, value);
      }
      if (el.matches('a[href]') && el.pathname.startsWith('/item/')) {
        ads.push(el.origin === location.origin && el.pathname.match(/^\/item\/(\d+)\/?$/)?.[1]);
      }
      if (!el.matches('button') && !el.querySelector(`${sent},${editors}`) && visible(el))
        hasTitle ||= normalize(el.innerText || '') === normalize(title);
    }
    if (
      location.origin !== 'https://www.kufar.by' ||
      location.pathname !== `/item/${id}` ||
      normalize(document.querySelector('h1')?.innerText || '') !== normalize(title) ||
      (!ads.length && !hasTitle && !isPopup(root)) ||
      ads.some((x) => x !== id) ||
      sellers.some((x) => !seller || x !== String(seller))
    )
      throw Error('Не удалось подтвердить получателя объявления');
    return JSON.stringify([ads, sellers, hasTitle, isPopup(root) ? profile() : null]);
  }
  // account_id in API responses rotates. Compare the public seller card with
  // the listing and use name + membership month as a conservative duplicate filter.
  function profile() {
    const blocks = shown(document, '[class$="_seller_block"]');
    const names = blocks.length===1 ? shown(blocks[0], '[class*="_user_name"]') : [];
    const name = names.length===1 ? normalize(names[0].innerText) : '';
    const joined = blocks[0]?.innerText.match(/на куфаре с\s+([а-яё]+),?\s+(\d{4})/i);
    if (!name || !sellerName || name!==normalize(sellerName) || !joined)
      throw Error('Не удалось сверить профиль продавца');
    return JSON.stringify([name,joined[1].toLowerCase(),joined[2]]);
  }
  let chat, recipient, send, prior;
  function isPopup(root) {
    return root.matches(popup) && root.querySelectorAll('button[data-cy="popup-messageForm-btn-send"]').length === 1;
  }
  function evidence() {
    const { root, editor } = chat;
    const matches = new Set();
    const success = /^(ваше )?сообщение (успешно )?отправлено[.!]?$/i;
    for (const el of shown(document, '[role=status],[role=alert]')) {
      if (
        !el.closest(`${dialogs},form,[contenteditable],[role=log]`) &&
        success.test(el.innerText?.trim())
      )
        matches.add('success');
    }
    for (const el of shown(root, '*')) {
      if (el.contains(editor) || el.closest('input,textarea,[contenteditable],[role=textbox],button'))
        continue;
      if (el.closest(dialogs) !== root.closest(dialogs)) continue;
      const text = el.innerText;
      if (text === message && el.closest(sent)) matches.add('message');
      if (success.test(text?.trim())) matches.add('success');
    }
    return matches;
  }
  function open() {
    if (document.body.innerText.includes('Вход по коду')) throw Error('KUFAR_LOGIN_REQUIRED');
    chat = locate();
    if (!chat) return null;
    recipient = context(chat);
    if ((chat.editor.value ?? chat.editor.innerText ?? '').trim()) throw Error('В чате есть черновик. Не меняю его.');
    if (chat.root.innerText.includes(message)) throw Error('Предложение уже есть в чате');
    return chat.editor;
  }
  function check() {
    const current = locate();
    if (
      current?.root !== chat.root ||
      current.form !== chat.form ||
      current.editor !== chat.editor ||
      context(chat) !== recipient ||
      button(chat) !== send ||
      send.matches(':disabled,[aria-disabled=true]') ||
      (chat.editor.value ?? chat.editor.innerText) !== message
    )
      throw Error('Изменился чат объявления или текст сообщения');
  }
  return {
    open,
    popup: () => isPopup(chat.root),
    profile,
    ready: () => (send = button(chat)),
    check,
    click() {
      // Validate and dispatch in one browser task, without locator retries.
      check();
      prior = evidence();
      if (prior.has('message')) throw Error('Предложение уже есть в чате');
      send.click();
    },
    confirmed() {
      return [...evidence()].some((kind) => !prior.has(kind));
    },
  };
}
// Only interpret known fields, never substring-match IDs or search arbitrary
// metadata for the offer. Keep repeated form fields so conflicts fail closed.
async function matchesPost(request, item, message) {
  const url = new URL(request.url());
  if (
    request.method() !== 'POST' ||
    url.protocol !== 'https:' ||
    !isKufar(url.hostname) ||
    !/\/(?:messages?|conversations?|ad[-_]?reply|send[-_]?message)(?:\/send)?\/?$/i.test(url.pathname)
  )
    return false;
  const type = request.headers()['content-type'] || '';
  const fields = [];
  if (type.startsWith('application/x-www-form-urlencoded')) {
    fields.push(...new URLSearchParams(request.postData()));
  } else if (type.startsWith('multipart/form-data')) {
    const body = new Response(request.postDataBuffer(), { headers: { 'content-type': type } });
    fields.push(...(await body.formData()));
  } else {
    function collect(obj) {
      for (const [name, value] of Object.entries(obj)) {
        if (
          ['data', 'message', 'payload', 'content'].includes(name) &&
          value &&
          typeof value === 'object' &&
          !Array.isArray(value)
        )
          collect(value);
        else fields.push([name, value]);
      }
    }
    collect(request.postDataJSON());
  }
  for (const [, kind, value] of url.pathname.matchAll(
    /\/(ads?|items?|listings?|sellers?|recipients?)\/([^/]+)/gi,
  )) {
    fields.push([/^(seller|recipient)/i.test(kind) ? 'sellerId' : 'adId', decodeURIComponent(value)]);
  }
  let exact = false,
    destination = false;
  for (const [name, value] of [...fields, ...url.searchParams]) {
    const key = name.replace(/[-_]/g, '').toLowerCase();
    if (listingKeys.includes(key) || sellerKeys.includes(key)) {
      const expected = listingKeys.includes(key) ? item.id : item.seller;
      if (
        !expected ||
        !['string', 'number'].includes(typeof value) ||
        String(value) !== String(expected)
      )
        return false;
      destination = true;
    } else if (['message', 'text', 'body', 'content', 'messagetext'].includes(key)) {
      if (value !== message) return false;
      exact = true;
    }
  }
  return exact && destination;
}
// Reopen only the conversation named in the create receipt. This path never
// composes, clicks Send or retries a write. A message preview alone is not proof.
export async function verifyConversation(page, item, message, receipt) {
  const {conversation_id:chat, message_id:sent} = receipt;
  const failure = () => Error('Нет подтверждения в чате');
  if (typeof chat!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(chat) || typeof sent!=='string' || !sent) throw failure();
  const target=`https://www.kufar.by/account/messaging/${chat}`;
  const [response] = await Promise.all([
    page.waitForResponse(r=>{
      const u=new URL(r.url());
      return u.origin==='https://api.kufar.by' && u.pathname===`/messaging-api/v5/conversations/${chat}/messages` &&
        r.request().method()==='GET' && r.request().frame()===page.mainFrame();
    }),
    page.goto(target,{waitUntil:'domcontentloaded'}),
  ]).catch(()=>{throw failure()});
  if(!response.ok() || page.url().split('?')[0]!==target)throw failure();
  const history=await response.json().catch(()=>null);
  const info=history?.conversation_info;
  if(info?.conversation_id!==chat || String(info.ad_info?.id)!==String(item.id) ||
     !Array.isArray(history.messages) || !history.messages.some(m=>m.message_id===sent && m.text===message &&
       m.is_mine===true && m.rejected===false && m.deleted===false))throw failure();
  await page.waitForFunction(({chat,message,id,sent})=>{
    // History and POST must match exactly. Only the rendered bubble collapses whitespace.
    const displayed = text => text.replace(/\s+/g,' ').trim();
    const listing=[...document.querySelectorAll('a[href]')].some(a=>a.origin===location.origin && a.pathname===`/item/${id}`);
    const bubble=[...document.querySelectorAll('[data-testid="messages-section"] [data-message-id]')].some(e=>e.dataset.messageId===sent &&
      e.getClientRects().length && displayed(e.innerText).includes(displayed(message)));
    return listing && bubble && location.pathname===`/account/messaging/${chat}`;
  },{chat,message,id:item.id,sent}).catch(()=>{throw failure()});
}
export async function compose(page, item, message, authorize) {
  await openItem(page, item);
  const watch = await page.evaluateHandle(watchComposer, {
    id: String(item.id),
    title: item.title,
    seller: item.seller,
    sellerName: item.sellerName,
    message,
    listingKeys,
    sellerKeys,
  });
  // The actual new-conversation popup contains neither a title nor an item link.
  // Only trust it after the site's own check on this exact listing, during this click.
  const checks = [];
  const observe = response => {
    const url = new URL(response.url());
    if (url.origin === 'https://api.kufar.by' && url.pathname.startsWith('/messaging-api/v1/conversations/check/') &&
        response.request().method() === 'GET' && response.request().frame() === page.mainFrame()) {
      checks.push({path:url.pathname,status:response.status()});
    }
  };
  page.on('response', observe);
  let editor, popup;
  try {
    await page.locator(write).first().click();
    editor = await page.waitForFunction((w) => w.open(), watch);
    popup = await watch.evaluate(w=>w.popup());
    if (popup && (checks.length !== 1 || checks[0].status !== 404 ||
      checks[0].path !== `/messaging-api/v1/conversations/check/${item.id}`))
      throw Error('Не удалось подтвердить новый диалог объявления');
  } catch (e) {
    if (e.message.includes('KUFAR_LOGIN_REQUIRED') || checks.some(c=>c.status===401)) throw new LoginRequired();
    throw e;
  } finally {
    page.off('response', observe);
  }
  // Only requests started after authorization can be forwarded or acknowledged.
  const started = new WeakSet();
  const track = (request) => started.add(request);
  let forwarded = false;
  if (popup) await page.route('**/*', async route => {
    const req = route.request();
    if (['GET','HEAD','OPTIONS'].includes(req.method())) return route.fallback();
    if (!started.has(req)) return route.abort();
    const url = new URL(req.url());
    let payload;
    try { payload=req.postDataJSON(); } catch { return route.abort(); }
    if (!['https://api.kufar.by','https://www.kufar.by'].includes(url.origin) ||
        String(payload?.ad_id)!==String(item.id) || payload?.message?.text!==message ||
        url.pathname !== '/messaging-api/v1/conversations' || req.frame() !== page.mainFrame() ||
        !(await matchesPost(req,item,message).catch(()=>false)) || forwarded) return route.abort();
    forwarded = true;
    return route.fallback();
  });
  await editor.fill(message);
  const send = await page.waitForFunction((w) => w.ready(), watch);
  await send.click({ trial: true });
  await watch.evaluate((w) => w.check());
  const profileKey = popup ? 'profile:'+createHash('sha256').update(await watch.evaluate(w=>w.profile())).digest('hex') : undefined;
  await checkListing(page,item);
  if (!(await authorize(profileKey, async () => {
    await checkListing(page,item);
    await watch.evaluate(w=>w.check());
  }))) throw Error('Отменено до отправки');
  page.on('request', track);
  try {
    const ack = page
      .waitForResponse(async (response) => {
        const req = response.request();
        return (
          started.has(req) &&
          req.frame() === page.mainFrame() &&
          (await matchesPost(req, item, message).catch(() => false))
        );
      })
      .catch(() => null);
    await watch.evaluate((w) => w.click());
    const response = await ack;
    if (!response?.ok()) throw Error('Нет подтверждения от сервера');
    if (response.headers()['content-type']?.includes('json')) {
      const result = await response.json().catch(() => null);
      if (!result || result.error || result.success === false || result.ok === false)
        throw Error('Нет подтверждения от сервера');
      if (popup && response.status()===201) return await verifyConversation(page,item,message,result);
    }
  } finally {
    page.off('request', track);
  }
  await page
    .waitForFunction((w) => w.confirmed(), watch)
    .catch(() => {
      throw Error('Нет подтверждения в чате');
    });
}
export async function deliver(item, message, authorize, launch = withChrome, writeMessage = compose) {
  let reachedAuthorization = false;
  const attempt = () => launch(p=>writeMessage(p,item,message,(profileKey,check)=>{
    reachedAuthorization = true;
    return authorize(profileKey,check);
  }));
  try { return await attempt(); }
  catch(e) {
    if (reachedAuthorization || !/Target page, context or browser has been closed|Browser closed|Target closed/i.test(e.message)) throw e;
    return attempt();
  }
}
