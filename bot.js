import { menu, shortcut, card, summary, sendSchedule, priceInfo, listingRange, searchTable } from './menu.js';
import { editDefaults, searchDefaults } from './defaults.js';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { search, rule, detail, match, money, offerText, amount, searchSource, usesPrice } from './search.js';
import { deliver, login, LoginRequired, ListingClosed, loginWarning, chromeBusy, busyWarning } from './browser.js';
import { Listings, description } from './listings.js';
import { editSearch, editDaily, migrateSettings } from './editor.js';
import { linkWizard } from './link-wizard.js';
import { catalogText, families } from './apple.js';

const help = `Поиск Apple на Куфаре • BYN
Пришлите ссылку на поиск Куфара (https://www.kufar.by/l…) или введите модель вручную.
/defaults — как часто проверять новые поиски, сколько показывать и нужно ли уведомлять
/add iPhone 15 Pro | 1400 | память=128; акб=85; город=Минск
/add MacBook Air | 2100 | чип=M5; озу=16; память=512; диагональ=13; цвет=silver

Обязательна только модель. Дополнительные фильтры разделяйте точкой с запятой.
Пример без предложения: /add iPhone 15 | город=Брест; от=700; до=1300
«от» и «до» — независимые границы цены объявления. Ваше предложение влияет только на {цена} в сообщении, а не на поиск.
Доступны iPhone, iPad, MacBook, iMac, Mac mini/Studio/Pro, Apple Watch, AirPods.
Память и ОЗУ — ГБ, диагональ — дюймы, акб — минимум %, мм — корпус часов. Ещё: год, sim, чип, цвет, город, от, до, слова, исключить (через запятую), состояние=бу/новое, продавец=частник/магазин/все, доставка, cellular, торг (да/нет). По умолчанию частники.

Через ; — все условия сразу. Через / — любой вариант: память=256/512; цвет=синий/чёрный; город=Минск/Гродно. Диапазон: год=2022..2025; озу>=16. Если АКБ не указана, акб?=85 пропустит товар, а акб=85 — нет. Известное значение ниже 85% не подходит в обоих случаях.
/models — справочник моделей Apple
/list — мои поиски и номера
/edit 1 — условия, текст продавцу, лимиты и интервалы поиска и отправок
Подстановки: {цена} — сумма без валюты, {название} — заголовок
/daily — общий лимит попыток за 24 часа
/notifications — все уведомления; для одного поиска — в карточке
/scan — только поиск, без запуска отправки
/results 1 — найденные объявления и статусы по поиску №1
/auto 1 — подготовить автоотправку для №1 (с подтверждением режима)
/off 1 — оставить только уведомления
/pause 1 · /resume 1 · /delete 1
/history — последние попытки
/stop — остановить всё`;
const backoff = 900000,
  day = 86400000;
export const safeError = (e) =>
  e.message
    ?.split('\n')[0]
    .replace(/\d{5,}:[\w-]{15,}/g, '…')
    .slice(0, 200) || 'Ошибка соединения';
function* digest(id, r, items) {
  const header = `№${id} · ${r.query} · цена объявления: ${listingRange(r.form)}`;
  let group = { text: header, items: [] };
  for (const a of items) {
    const line = `\n\n${a.status}\n${a.title.slice(0, 240)}\n${description(a)}\n${a.url}`;
    if (group.items.length >= 10 || group.text.length + line.length > 3900) {
      yield group;
      group = { text: header, items: [] };
    }
    group.text += line;
    group.items.push(a);
  }
  if (group.items.length) yield group;
}
export class Bot {
  constructor({
    file,
    owner,
    notify,
    find = search,
    lookup = detail,
    send = deliver,
    relogin = login,
    signal,
    profileBusy = chromeBusy,
    healthy = () => true,
  }) {
    Object.assign(this, { owner: String(owner), notify, find, lookup, send, healthy, relogin, signal, profileBusy });
    this.pending = new Map();
    this.sendBackoff = 0;
    this.cursors = new Map();
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,active INTEGER DEFAULT 1,remaining INTEGER DEFAULT 0,due INTEGER DEFAULT 0,revision INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS visits(rule INTEGER,ad TEXT,until INTEGER,PRIMARY KEY(rule,ad));
      CREATE TABLE IF NOT EXISTS offers(ad TEXT PRIMARY KEY,seller TEXT UNIQUE NOT NULL,at INTEGER,price INTEGER,state TEXT);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`);
    migrateSettings(this.db);
    this.listings = new Listings(this.db);
    // Не возобновляем реальные отправки после сбоя или перезапуска без владельца.
    this.db.exec(
      `UPDATE rules SET remaining=0;UPDATE offers SET state='неизвестно' WHERE state='в работе'`,
    );
  }
  sql(s) {
    return this.db.prepare(s);
  }
  row(id) {
    const row = this.sql('SELECT * FROM rules WHERE id=?').get(id);
    if (row) row.globallyMuted = this.muted();
    return row;
  }
  muted() {
    return this.sql("SELECT value FROM meta WHERE key='muted'").get()?.value === '1';
  }
  alertsEnabled(id) {
    const row = this.row(id);
    return row?.notifications && !row.globallyMuted;
  }
  table(reply) {
    const rows=this.sql('SELECT * FROM rules ORDER BY id').all();
    return reply(...searchTable(rows,this.muted()),true);
  }
  home() {
    const { total, active, armed } = this.sql(
      'SELECT count(*) total,count(*) FILTER (WHERE active) active,count(*) FILTER (WHERE remaining>0) armed FROM rules',
    ).get();
    return this.notify(
      `🍏 Куфар · Главное меню\n\nАктивные поиски: ${active} из ${total}\nАвтоотправка: ${armed ? 'включена для поисков: ' + armed : 'выключена'}\nПопыток за 24 ч: ${this.usedToday()} из ${this.dailyLimit()}\nУведомления: ${this.muted() ? 'отключены для всех' : 'по настройкам поисков'}\n\n${total ? 'Откройте «Мои поиски», чтобы изменить режим.' : 'Нажмите «Новый поиск», чтобы начать.'}`,
      menu,
    );
  }
  async receive(u) {
    const cb = u.callback_query,
      m = cb?.message ?? u.message;
    if (
      m?.chat?.type !== 'private' ||
      String(m.chat.id) !== this.owner ||
      String((cb?.from ?? m.from)?.id) !== this.owner
    )
      return;
    const text = shortcut((cb?.data ?? m.text ?? '').trim());
    if (!text) return;
    const reply = (s, buttons, edit = false) =>
      this.notify(s, buttons, edit ? cb?.message?.message_id : undefined);
    const back = [
      ['‹ Назад', '/back'],
      ['Отмена', '/cancel'],
    ];
    const askModel = () =>
      reply('1 из 3 · Что ищем?\nПришлите ссылку на результаты поиска Куфара или введите модель, например iPhone 15 Pro или MacBook Air.', [
        ['🔗 Вставить ссылку Куфара', '/link'],
        ['📖 Справочник моделей', '/models'],
        ['⚙️ Настройки новых поисков', '/defaults'],
        ['Отмена', '/cancel'],
      ]);
    const askPrice = (error = '') =>
      reply(`${error ? error+'\n' : ''}2 из 3 · ${this.wizard.model}\nЦена предложения в BYN, например 1400. Нужна только для {цена} в сообщении, поиск не ограничивает.`, [['Без предложения', '/skip'], ...back]);
    const askBound = (error = '') => reply(
      `${error ? error+'\n' : ''}${this.wizard.bound === 'minimum' ? 'Минимальная' : 'Максимальная'} цена объявления в BYN, включительно.`,
      [['Очистить поле','/skip'], ...back]);
    const askFilters = (error = '') =>
      reply(
        `${error ? error + '\n\n' : ''}3 из 3 · ${this.wizard.model}\nЦена предложения: ${this.wizard.price ? this.wizard.price+' BYN' : 'не задана'}\nЦена объявления: ${listingRange(this.wizard)}\n\nМожно задать любую границу кнопкой. Затем введите фильтры через точку с запятой или завершите поиск без дополнительных фильтров.\nНапример: память=256/512; город=Минск/Гродно\nДля Mac: озу>=16; год=2022..2025\nПо умолчанию — только частные продавцы.`,
        [['Мин. цена объявления', '/bound minimum'], ['Макс. цена объявления', '/bound maximum'], ['Без фильтров · сохранить цены', '/skip'], ...back],
      );
    let [cmd, ...args] = text.split(/\s+/);
    cmd = cmd.toLowerCase().split('@')[0];
    if (cmd !== '/erase') this.removal = null;
    if (cmd==='/defaults' || cmd==='/def' || (this.defaultsDraft && !text.startsWith('/'))) {
      this.wizard=this.draft=this.dailyDraft=this.countDraft=null;
      return editDefaults(this,cmd,args,text,cb,reply);
    }
    this.defaultsDraft=null;
    if (['/daily','/daypick','/daysave'].includes(cmd) || (this.dailyDraft && !text.startsWith('/'))) {
      this.wizard = this.draft = this.countDraft = null;
      return editDaily(this, cmd, args, text, cb, reply);
    }
    this.dailyDraft = null;
    if (this.countDraft && !text.startsWith('/')) {
      const {id, revision, until} = this.countDraft;
      if (until <= Date.now() || this.row(id)?.revision !== revision) {
        this.countDraft = null;
        return reply('Поиск изменился или время истекло. Откройте /list заново.');
      }
      if (!/^\d+$/.test(text) || +text < 1 || +text > this.dailyLimit())
        return reply(`Введите целое число от 1 до ${this.dailyLimit()}.`, [['Отмена','/cancel']]);
      cmd = '/auto';
      args = [String(id), text];
    }
    this.countDraft = null;
    if (cmd === '/models') {
      const family=args.join(' ').toLowerCase();
      const picking=this.wizard && !this.wizard.model;
      const keys=Object.hasOwn(families,family)
        ? [['‹ Все семейства','/models']]
        : ['iPhone','iPad','MacBook','Apple Watch','AirPods','Mac mini','Mac Studio','Mac Pro','iMac'].map(name=>[name,`/models ${name.toLowerCase()}`]);
      keys.push(picking ? ['‹ Ввести модель','/new'] : ['🔎 Новый поиск','/new'],['🏠 Главное меню','/menu']);
      return reply(catalogText(family)+(picking?'\n\nОтправьте название модели прямо сейчас.':''),keys,true);
    }
    if (cmd === '/edit' || cmd === '/draft' || (this.draft && !text.startsWith('/'))) {
      this.wizard = null;
      return editSearch(this, cmd, args, text, cb, reply);
    }
    this.draft = null;
    const input=cmd==='/add'?args.join(' '):text;
    let imported;
    if (cmd==='/link' || cmd==='/linksave' || /^https?:\/\//i.test(input) || (this.wizard?.byLink && !text.startsWith('/'))) {
      imported=await linkWizard(this,cmd,args,input,cb,reply);
      if (!imported) return;
      cmd='/add';
    }
    if (cmd === '/bound' && this.wizard?.price !== undefined && ['minimum','maximum'].includes(args[0])) {
      this.wizard.bound = args[0];
      return askBound();
    }
    if (cmd === '/back' && this.wizard) {
      if (this.wizard.bound) {
        delete this.wizard.bound;
        return askFilters();
      }
      if (this.wizard.price !== undefined) {
        delete this.wizard.price;
        return askPrice();
      }
      this.wizard = {};
      return askModel();
    }
    if (this.wizard && (!text.startsWith('/') || (cmd === '/skip' && this.wizard.model))) {
      if (!this.wizard.model) {
        try {
          if (text.includes('|') || text.startsWith('kufar:')) throw Error();
          rule(text);
        } catch {
          return reply('Введите только модель Apple, например MacBook Air.', [['Отмена', '/cancel']]);
        }
        this.wizard.model = text;
        return askPrice();
      }
      const value = cmd === '/skip' || text === '-' ? '' : text;
      if (this.wizard.price === undefined || this.wizard.bound) {
        const field = this.wizard.bound || 'price';
        try {
          if (value) amount(value);
          rule(searchSource({...this.wizard, [field]:value}));
        } catch (e) {
          return field === 'price' ? askPrice(safeError(e)) : askBound(safeError(e));
        }
        this.wizard[field] = value;
        delete this.wizard.bound;
        return askFilters();
      }
      args = [searchSource({...this.wizard, filters:value})];
      try {
        rule(args[0]);
      } catch (e) {
        return askFilters(safeError(e));
      }
      cmd = '/add';
    }
    this.wizard = null;
    if (cmd === '/notifications') {
      if (cb && ['0','1'].includes(args[0]))
        this.sql("INSERT OR REPLACE INTO meta VALUES('muted', ?)").run(args[0] === '0' ? '1' : '0');
      const muted = this.muted();
      return reply(`Уведомления: ${muted ? 'отключены для всех' : 'по настройкам каждого поиска'}.\n\nТихий режим скрывает подборки и сообщения об успешных отправках. Поиск и автоотправка продолжаются. Ошибки, запросы входа и ответы на команды останутся.`, [
        muted ? ['🔔 Включить для всех', '/notifications 1'] : ['🔕 Отключить для всех', '/notifications 0'],
        ['📋 По отдельным поискам', '/list'], ['🏠 Главное меню', '/menu'],
      ], true);
    }
    if (cmd === '/start' || cmd === '/menu') {
      this.pending.clear();
      return this.home();
    }
    if (cmd === '/new') {
      this.wizard = {};
      return askModel();
    }
    if (cmd === '/cancel') {
      this.pending.clear();
      return reply('Отменено.', menu);
    }
    if (cmd === '/add') {
      let r;
      try {
        if (!imported && args.join(' ').startsWith('kufar:')) throw Error('Вставьте ссылку на поиск или введите модель Apple.');
        r = imported?.rule ?? rule(args.join(' '));
      } catch (e) {
        return reply(safeError(e), menu);
      }
      if (this.sql('SELECT count(*) n FROM rules').get().n >= 10)
        return reply('Максимум 10 поисков. Удалите лишние через /delete.');
      const {max_results,interval_min,notifications}=searchDefaults(this);
      const name=imported?.name||'';
      const id=this.sql('INSERT INTO rules(source,name,max_results,interval_min,notifications,remaining) VALUES(?,?,?,?,?,0)')
        .run(r.source,name,max_results,interval_min,notifications).lastInsertRowid;
      const alerts=this.muted() ? 'Уведомления отключены для всех.' : notifications ? 'Уведомления включены.' : 'Уведомления отключены.';
      return reply(
        `Поиск №${id}: ${name ? name+' · ' : ''}${r.form.model}\n${priceInfo(r.form)}\n${r.form.filters}\nПроверяю сейчас и далее каждые ${interval_min} мин · до ${max_results} за прогон.\n${alerts}\nАвтоотправка выключена.\n${r.offer == null ? 'Для отправки без предложения задайте текст без {цена}.' : 'Можно задать свой текст продавцу или оставить стандартный.'}`,
        [
          ['💬 Текст продавцу', `/edit ${id} text`],
          ['Автоотправка', `/auto ${id}`],
          ['✏️ Редактировать', `/edit ${id}`],
          ['Список', '/list'],
        ],
      );
    }
    if (cmd === '/stop') {
      this.pending.clear();
      this.db.exec('UPDATE rules SET active=0,remaining=0,revision=revision+1');
      return reply(
        'Все поиски и новые отправки остановлены. Чтобы возобновить поиск, выберите его в списке.',
        [['📋 Мои поиски', '/list']],
      );
    }
    if (cmd === '/scan') {
      if (!this.sql('SELECT 1 FROM rules WHERE active=1').get())
        return reply('Нет активных поисков. Создайте новый или возобновите поиск в списке.', menu);
      this.db.exec('UPDATE rules SET due=0 WHERE active=1');
      this.report = true;
      return reply('Проверяю активные поиски. Проверка не запускает отправку. Включённая автоотправка работает отдельно.');
    }
    if (cmd === '/list' || cmd === '/status') return this.table(reply);
    if (cmd === '/history')
      return reply(
        this.sql('SELECT * FROM offers ORDER BY at DESC LIMIT 10')
          .all()
          .map(
            (a) =>
              `${new Date(a.at).toLocaleString('ru-RU')} · ${a.price == null ? 'без подстановки цены' : money(a.price)+' BYN'} · ${a.state}\nhttps://www.kufar.by/item/${a.ad}`,
          )
          .join('\n') || 'Отправок нет.',
      );
    if (
      ![
        '/view',
        '/results',
        '/limits',
        '/count',
        '/alerts',
        '/erase',
        '/pause',
        '/resume',
        '/delete',
        '/auto',
        '/confirm',
        '/off',
      ].includes(cmd)
    )
      return reply(help, menu);
    const id = Number(args[0]),
      row = Number.isSafeInteger(id) && this.row(id);
    if (!row) return reply('Поиск не найден. Откройте актуальный список.', [['📋 Мои поиски', '/list']]);
    if (cmd === '/results') {
      this.listings.expire();
      return reply(...this.listings.page(id,Number(args[1])), args[2] !== 'open');
    }
    if (cmd === '/view') {
      const [text, keys] = card(row);
      return reply(text, keys, true);
    }
    if (cmd === '/alerts') {
      if (cb && ['0','1'].includes(args[1]))
        this.sql('UPDATE rules SET notifications=? WHERE id=?').run(Number(args[1]), id);
      return reply(...card(this.row(id)), true);
    }
    if (cmd === '/count') {
      this.pending.delete(id);
      this.countDraft = {id, revision: row.revision, until: Date.now()+900000};
      return reply(`Скольким продавцам всего написать по поиску №${id}? Введите число от 1 до ${this.dailyLimit()}. Затем подтвердите текст.`, [['Отмена','/cancel']]);
    }
    if (['/limits','/auto'].includes(cmd) && rule(row.source).offer == null && usesPrice(row.message_template)) {
      this.pending.delete(id);
      return reply('Для отправки укажите цену предложения или задайте свой текст без {цена}. Для поиска сумма не нужна.', [
        ['💰 Цена предложения', `/edit ${id} price`], ['💬 Текст продавцу', `/edit ${id} text`], ['‹ Назад', `/view ${id}`],
      ]);
    }
    if (cmd === '/limits') {
      if (!row.active || row.remaining) return reply(...card(row));
      this.pending.delete(id);
      const daily = this.dailyLimit();
      const available = this.available();
      return reply(`${summary(row)}\n${sendSchedule(row)}\nЗа 24 ч по всем поискам использовано ${this.usedToday()} из ${daily}. Свободно с учётом других поисков: ${available}.\n\nСкольким продавцам написать всего? Вы увидите текст до включения.`, [
        ...[1, 2, 3, 5, 10, 20, 50].filter(n=>n<=available).map(n => [String(n), `/auto ${id} ${n}`]),
        ['Своё число', `/count ${id}`],
        [`⚙️ Общий лимит за 24 ч: ${daily}`, '/daily'],
        ['‹ Назад', `/view ${id}`],
      ]);
    }
    if (this.loginPending && ['/auto','/confirm'].includes(cmd))
      return reply('Сначала завершите вход в Куфар и закройте окно Chrome.');
    if (cmd === '/auto') {
      if (row.remaining) return reply(...card(row));
      const count = Number(args[1] ?? 1);
      this.pending.delete(id);
      if (!Number.isInteger(count) || count < 1 || count > this.dailyLimit() || !row.active)
        return reply(`Нужен активный поиск и лимит 1–${this.dailyLimit()}. Общий лимит: /daily`);
      const data = `/confirm ${id} ${count} ${randomBytes(16).toString('base64url')}`;
      const r = rule(row.source);
      const preview = offerText(r, {title:'название объявления'}, row.message_template);
      const warning = !usesPrice(row.message_template) ? '⚠️ Без цены из поиска: числа в тексте не проверяются и не меняются.' : 'Не отправляю предложение выше цены продавца или при неизвестной цене.';
      this.pending.set(id, { count, data, revision:row.revision, until: Date.now() + 180000 });
      return reply(
        `№${id} · ${r.form.model}\n${priceInfo(r.form, row.message_template)}\n${r.form.filters}\n\nПример сообщения:\n${preview}\n${warning}\nНаписать по ${count} подходящим объявлениям всего, включая уже найденные?\n${sendSchedule(row)}\nОбщий лимит за 24 ч: ${this.dailyLimit()}, использовано: ${this.usedToday()}.${this.alertsEnabled(id) ? '' : '\n🔕 Уведомления выключены. Результаты — в /history.'}\n\n⚠️ ${loginWarning}`,
        [
          ['Включить', data],
          ['Отмена', '/cancel'],
        ],
      );
    }
    const pending = this.pending.get(id);
    if (cmd === '/confirm' && (!pending || cb?.data !== pending.data))
      return reply('Сначала проверьте параметры: /auto ' + id);
    this.pending.delete(id);
    if (cmd === '/delete') {
      const data = `/erase ${id} ${randomBytes(12).toString('base64url')}`;
      this.removal = { data, table:args[1]==='table',revision:row.revision, until: Date.now() + 180000 };
      return reply(`Удалить поиск?\n${summary(row)}\nИстория отправок сохранится.`, [
        ['Да, удалить', data],
        ['‹ Отмена', this.removal.table ? '/list' : `/view ${id}`],
      ]);
    }
    if (cmd === '/erase') {
      if (!this.removal || this.removal.data !== cb?.data || this.removal.revision!==row.revision || this.removal.until <= Date.now())
        return reply('Подтверждение устарело.', [['📋 Мои поиски', '/list']]);
      const {table}=this.removal;
      this.removal = null;
      this.cursors.delete(id);
      this.sql('DELETE FROM rules WHERE id=?').run(id);
      this.sql('DELETE FROM visits WHERE rule IN (?,?)').run(id, -id);
      if (table) return this.table(reply);
      return reply('Удалён поиск №' + id, [
        ['📋 Мои поиски', '/list'],
        ['🏠 Главное меню', '/menu'],
      ]);
    }
    if (cmd === '/confirm' && (pending.until <= Date.now() || pending.revision !== row.revision || !row.active))
      return reply('Сначала проверьте параметры: /auto ' + id);
    if (cmd === '/confirm' && !this.quota())
      return reply('Лимит за 24 часа исчерпан. Автоотправка не включена.');
    if (cmd === '/confirm' && pending.count > this.available())
      return reply(`С учётом других поисков доступно: ${this.available()}. Автоотправка не включена.`, [['Изменить количество', `/limits ${id}`]]);
    if (cmd === '/confirm' && this.profileBusy())
      return reply(`Автоотправка не включена. ${busyWarning}`, [['К поиску', `/view ${id}`]]);
    const count = cmd === '/confirm' ? pending.count : 0;
    const fromTable = args[1]==='table' && ['/pause','/resume'].includes(cmd);
    if (fromTable && (!cb || Number(args[2])!==row.revision)) return this.table(reply);
    const active = cmd === '/pause' ? 0 : cmd === '/resume' ? 1 : row.active;
    this.sql('UPDATE rules SET active=?,remaining=?,revision=revision+1,due=CASE WHEN active<>? THEN 0 ELSE due END WHERE id=?').run(
      active,
      count,
      active,
      id,
    );
    if (fromTable) return this.table(reply);
    return reply(...card(this.row(id)));
  }
  contacted(a) {
    // Older node:sqlite writes bound numeric IDs as REAL (e.g. '42.0' in TEXT).
    const seller = String(a.seller);
    return !!this.sql(`SELECT 1 FROM offers WHERE ad=? OR seller IN (?,?)
      UNION ALL SELECT 1 FROM offer_aliases WHERE seller=? LIMIT 1`).get(a.id, seller, a.seller, seller);
  }
  reserve(row, ad, price, profileKey, accounts) {
    // Keep the five-column ledger; the profile and every observed account ID
    // must be checked and claimed under the same write lock as the offer.
    const seller = profileKey || String(accounts[0]);
    const keys = new Set([profileKey || accounts[0], ...accounts]);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const key of keys) {
        if (this.contacted({id:ad, seller:key})) {
          this.db.exec('ROLLBACK');
          return false;
        }
      }
      const now = Date.now();
      this.sql("INSERT INTO offers VALUES(?,?,?,?,'в работе')").run(ad,seller,now,price);
      for (const key of new Set(accounts.map(String))) {
        if (key !== seller) this.sql('INSERT INTO offer_aliases(seller,ad) VALUES(?,?)').run(key,ad);
      }
      this.sql('UPDATE rules SET last_send=? WHERE id=?').run(now,row.id);
      this.db.exec('COMMIT');
      return true;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  dailyLimit() {
    const n = Number(this.sql("SELECT value FROM meta WHERE key='daily_limit'").get()?.value);
    return Number.isInteger(n) && n >= 1 && n <= 50 ? n : 3;
  }
  usedToday() {
    return this.sql('SELECT count(*) n FROM offers WHERE at>?').get(Date.now() - day).n;
  }
  quota() {
    return this.usedToday() < this.dailyLimit();
  }
  available() {
    const {armed} = this.sql('SELECT coalesce(sum(remaining),0) armed FROM rules').get();
    return Math.max(0, this.dailyLimit() - this.usedToday() - armed);
  }
  valid(row) {
    const now = this.row(row.id);
    return now?.active && now.revision === row.revision;
  }
  // Independent, single-flight sender. No discovery, no change to the next search time.
  async dispatch() {
    if (this.sending || !this.healthy() || Date.now()<this.sendBackoff) return;
    this.sending = true;
    try {
      const rows = this.sql('SELECT * FROM rules WHERE active AND remaining>0 ORDER BY last_send,id').all();
      for (const row of rows) {
        if (!this.healthy() || !this.quota()) break;
        const interval = row.send_interval || row.interval_min;
        if (!this.valid(row) || (row.last_send && Date.now()<row.last_send+interval*60000)) continue;
        const r = rule(row.source);
        const minimum = usesPrice(row.message_template) ? r.offer : 0;
        if (minimum == null) continue;
        const limit = Math.min(row.max_sends,row.remaining,this.dailyLimit()-this.usedToday());
        const candidates = this.listings.candidates(row.id,minimum,Math.max(8,limit));
        let sent = 0;
        for (const a of candidates) {
          if (sent>=limit || !this.canOffer(row)) break;
          if (this.contacted(a)) continue;
          if (await this.offer(row,r,a)) sent++;
          if (Date.now()<this.sendBackoff) return;
        }
      }
    } finally { this.sending=false; }
  }
  canOffer(row) {
    return this.healthy() && this.valid(row) && this.row(row.id).remaining>0 && this.quota();
  }
  async offer(row, r, a) {
    const price = usesPrice(row.message_template) ? r.offer : null;
    const url = `https://www.kufar.by/item/${a.id}`;
    let skipped, checkError;
    const verify = async () => {
      let fresh;
      try { fresh = await this.lookup(a.id); }
      catch (e) {
        if (/HTTP (404|410)\b/.test(e.message)) throw new ListingClosed();
        checkError=e;
        throw e;
      }
      if (!this.canOffer(row)) return;
      if (fresh?.unavailable) throw new ListingClosed();
      if (!fresh || fresh.id!==a.id || fresh.title!==a.title || fresh.price!==a.price ||
          fresh.sellerName!==a.sellerName || fresh.listingVersion!==a.listingVersion ||
          (fresh.seller!==a.seller && (!fresh.sellerName || !fresh.listingVersion)) ||
          !match(r,fresh) || (price!=null && price>fresh.price)) {
        skipped='условия изменились';
        return;
      }
      if (this.contacted(fresh)) { skipped='уже был контакт'; return; }
      return fresh;
    };
    let reserved = false;
    let fresh, message;
    const authorize = async (profileKey, checkPage) => {
      if (reserved || !this.canOffer(row)) return false;
      // The listing may have closed while Chrome was loading the conversation.
      const latest=await verify();
      if (!latest) return false;
      if ((fresh.seller!==a.seller || latest.seller!==a.seller) && !profileKey) {
        skipped='не подтверждён продавец';
        return false;
      }
      if (checkPage) await checkPage();
      if (reserved || !this.canOffer(row)) return false;
      reserved = this.reserve(row,a.id,price,profileKey,[a.seller,fresh.seller,latest.seller]);
      if (!reserved) skipped='уже был контакт';
      return reserved;
    };
    try {
      fresh = await verify();
      if (!fresh) {
        if (skipped) this.listings.exclude(row.id,a.id,skipped);
        return false;
      }
      message = offerText(r, fresh, row.message_template);
      await this.send(fresh, message, authorize);
      if (!reserved) throw Error('Нет подтверждения операции');
    } catch (e) {
      if (!reserved) {
        if (!this.canOffer(row)) return false;
        if (e instanceof ListingClosed || skipped) {
          this.listings.exclude(row.id,a.id,skipped || 'закрыто или недоступно');
          return false;
        }
        if (checkError) {
          this.sendBackoff=Date.now()+backoff;
          await this.notify(`Не отправлено · №${row.id}: не удалось проверить объявление. ${safeError(checkError)}. Проверка перед отправкой приостановлена на 15 мин.\n${url}`);
          return false;
        }
      }
      if (reserved) this.sql("UPDATE offers SET state='неизвестно' WHERE ad=?").run(a.id);
      this.db.exec('UPDATE rules SET remaining=0,revision=revision+1 WHERE remaining>0');
      this.pending.clear();
      if (!reserved && e instanceof LoginRequired && !this.loginPending) {
        this.loginPending = true;
        try {
          await this.notify(`Не отправлено: сессия Куфара закончилась. Автоотправка выключена. Войдите в открывшемся Chrome. ${loginWarning}`);
        } catch (error) {
          this.loginPending = false;
          throw error;
        }
        // Login is manual; don't suspend other searches or Telegram while Chrome is open.
        const { signal } = this;
        void Promise.resolve().then(() => !signal?.aborted && this.relogin({ signal })).then(
          () => !signal?.aborted && this.notify('Окно входа закрыто. Если вошли в Куфар, подтвердите автоотправку заново в «Мои поиски». Без подтверждения не отправляю.'),
          error => !signal?.aborted && this.notify(`Не удалось открыть вход: ${safeError(error)}. Автоотправка выключена.`),
        ).catch(error => console.error(safeError(error))).finally(() => { this.loginPending = false; });
        return;
      }
      await this.notify(
        `Автоотправка выключена. ${reserved ? 'Статус неизвестен, проверьте чат. Повтора не будет.' : 'Не отправлено.'} ${safeError(e)}\n${url}`,
      );
      return false;
    }
    this.sql("UPDATE offers SET state='отправлено' WHERE ad=?").run(a.id);
    this.sql('UPDATE rules SET remaining=max(0,remaining-1) WHERE id=? AND revision=?').run(
      row.id,
      row.revision,
    );
    if (this.alertsEnabled(row.id)) await this.notify(`✅ Отправлено по №${row.id}: ${message}\n${url}`);
    return true;
  }
  async tick(force = false) {
    if (this.busy || !this.healthy()) return;
    this.busy = true;
    const report = this.report;
    this.report = false;
    const coverage=[];
    let found = 0;
    try {
      this.sql('DELETE FROM visits WHERE until<?').run(Date.now());
      this.listings.expire();
      const rows = this.sql('SELECT * FROM rules WHERE active AND due<=? ORDER BY due,id').all(
        force ? Number.MAX_SAFE_INTEGER : Date.now(),
      );
      for (const row of rows) {
        const r = rule(row.source),
          id = row.id;
        // Arming or disarming the sender changes its revision, not the scan criteria.
        const validScan = () => {
          const current = this.row(id);
          return current?.active && this.healthy() && current.source===row.source &&
            current.max_results===row.max_results && current.interval_min===row.interval_min;
        };
        if (!validScan()) continue;
        this.sql('UPDATE rules SET due=? WHERE id=?').run(Date.now() + row.interval_min * 60000, id);
        const mark = (a, life) =>
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(id, a.id, Date.now() + life);
        const skip = (a) =>
          !validScan() ||
          this.listings.known(id,a.id) ||
          !!this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(-id, a.id);
        const reject = (a) =>
          validScan() &&
          !this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(id, a.id) &&
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(-id, a.id, Date.now() + 3600000);
        let hits;
        try {
          const progress=this.cursors.get(id)??{};
          this.cursors.set(id,progress);
          hits = await this.find(r, undefined, skip, row.max_results, reject,progress,validScan);
          if (report && validScan() && progress.pages) {
            coverage.push(`№${id} · страниц: ${progress.pages} · получено: ${progress.received} · карточек: ${progress.details}`);
          }
        } catch (e) {
          this.sql('UPDATE rules SET due=max(due,?) WHERE active=1').run(Date.now() + backoff);
          await this.notify(`Поиск №${id}: ${safeError(e)}. Следующая проверка через 15 мин.`);
          return;
        }
        if (!validScan()) continue;
        this.listings.save(id,hits);
        const alerts = this.listings.alerts(id,row.max_results);
        for (const group of digest(id, r, alerts)) {
          if (!validScan() || (!report && !this.alertsEnabled(id))) break;
          await this.notify(group.text, [['📋 Актуальные статусы', `/results ${id} 0 open`]]);
          for (const a of group.items) mark(a, day * 30);
          found += group.items.length;
        }
      }
      if (report) await this.notify([`Проверка: совпадений в этой выборке — ${found}.`,...coverage].join('\n'));
    } finally {
      this.busy = false;
    }
  }
}
