import { menu, shortcut, card, summary } from './menu.js';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { search, rule, detail, match, money, offerText } from './search.js';
import { deliver } from './browser.js';
import { editSearch, migrateSettings } from './editor.js';
import { catalogText, families } from './apple.js';

const help = `Поиск Apple на Куфаре • BYN
/add iPhone 15 Pro | 1400 | память=128; акб=85; город=Минск
/add MacBook Air | 2100 | чип=M5; озу=16; память=512; диагональ=13; цвет=silver

Укажите модель | вашу цену | фильтры через ;
Доступны iPhone, iPad, MacBook, iMac, Mac mini/Studio/Pro, Apple Watch, AirPods.
Память и ОЗУ — ГБ, диагональ — дюймы, акб — минимум %, мм — корпус часов. Ещё: год, sim, чип, цвет, город, от, до, слова, исключить (через запятую), состояние=бу/новое, продавец=частник/магазин/все, доставка, cellular, торг (да/нет). По умолчанию частники, цена объявления не ниже предложения.

Через ; — все условия сразу. Через / — любой вариант: память=256/512; цвет=синий/чёрный; город=Минск/Гродно. Диапазон: год=2022..2025; озу>=16. Если АКБ не указана, акб?=85 пропустит товар, а акб=85 — нет. Известное значение ниже 85% не подходит в обоих случаях.
/models — справочник моделей Apple
/list — мои поиски и номера
/edit 1 — изменить условия, число результатов и интервал поиска №1
/scan — проверить сейчас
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
  const header = `№${id} · ${r.query} · предложение ${money(r.offer)} BYN`;
  let group = { text: header, items: [] };
  for (const a of items) {
    const line = `\n\n${a.title.slice(0, 240)}\n${money(a.price)} BYN · ${a.place.slice(0, 140)}\n${a.url}`;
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
    healthy = () => true,
  }) {
    Object.assign(this, { owner: String(owner), notify, find, lookup, send, healthy });
    this.pending = new Map();
    this.cursors = new Map();
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,active INTEGER DEFAULT 1,remaining INTEGER DEFAULT 0,due INTEGER DEFAULT 0,revision INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS visits(rule INTEGER,ad TEXT,until INTEGER,PRIMARY KEY(rule,ad));
      CREATE TABLE IF NOT EXISTS offers(ad TEXT PRIMARY KEY,seller TEXT UNIQUE NOT NULL,at INTEGER,price INTEGER,state TEXT);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`);
    migrateSettings(this.db);
    // Не возобновляем реальные отправки после сбоя или перезапуска без владельца.
    this.db.exec(
      `UPDATE rules SET remaining=0;UPDATE offers SET state='неизвестно' WHERE state='в работе'`,
    );
  }
  sql(s) {
    return this.db.prepare(s);
  }
  row(id) {
    return this.sql('SELECT * FROM rules WHERE id=?').get(id);
  }
  home() {
    const { total, active, armed } = this.sql(
      'SELECT count(*) total,count(*) FILTER (WHERE active) active,count(*) FILTER (WHERE remaining>0) armed FROM rules',
    ).get();
    return this.notify(
      `🍏 Куфар · Главное меню\n\nАктивные поиски: ${active} из ${total}\nАвтоотправка: ${armed ? 'включена для поисков: ' + armed : 'выключена'}\n\n${total ? 'Откройте «Мои поиски», чтобы изменить режим.' : 'Нажмите «Новый поиск», чтобы начать.'}`,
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
      reply('1 из 3 · Что ищем?\nВведите модель, например iPhone 15 Pro или MacBook Air.', [
        ['📖 Справочник моделей', '/models'],
        ['Отмена', '/cancel'],
      ]);
    const askPrice = () =>
      reply(`2 из 3 · ${this.wizard.model}\nСколько предложить продавцу в BYN? Например, 1400.`, back);
    const askFilters = (error = '') =>
      reply(
        `${error ? error + '\n\n' : ''}3 из 3 · ${this.wizard.model} · ${this.wizard.price} BYN\nВведите фильтры через точку с запятой или пропустите этот шаг.\n\nНапример: память=256/512; город=Минск/Гродно\nДля Mac: озу>=16; год=2022..2025\nПо умолчанию — только частные продавцы.`,
        [['Без фильтров', '/skip'], ...back],
      );
    let [cmd, ...args] = text.split(/\s+/);
    cmd = cmd.toLowerCase().split('@')[0];
    if (cmd !== '/erase') this.removal = null;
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
    if (cmd === '/back' && this.wizard) {
      if (this.wizard.price) {
        delete this.wizard.price;
        return askPrice();
      }
      this.wizard = {};
      return askModel();
    }
    if (this.wizard && (!text.startsWith('/') || (cmd === '/skip' && this.wizard.price))) {
      if (!this.wizard.model) {
        try {
          if (text.includes('|')) throw Error();
          rule(text + ' | 1');
        } catch {
          return reply('Введите только модель Apple, например MacBook Air.', [['Отмена', '/cancel']]);
        }
        this.wizard.model = text;
        return askPrice();
      }
      if (!this.wizard.price) {
        try {
          if (text.includes('|')) throw Error();
          rule(this.wizard.model + ' | ' + text);
        } catch {
          return reply('Введите сумму в BYN, например 1400 или 1400,50.', back);
        }
        this.wizard.price = text;
        return askFilters();
      }
      const parts = [this.wizard.model, this.wizard.price];
      if (text !== '-' && cmd !== '/skip') parts.push(text);
      args = [parts.join(' | ')];
      try {
        rule(args[0]);
      } catch (e) {
        return askFilters(safeError(e));
      }
      cmd = '/add';
    }
    this.wizard = null;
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
        r = rule(args.join(' '));
      } catch (e) {
        return reply(safeError(e), menu);
      }
      if (this.sql('SELECT count(*) n FROM rules').get().n >= 10)
        return reply('Максимум 10 поисков. Удалите лишние через /delete.');
      const id = this.sql('INSERT INTO rules(source) VALUES (?)').run(r.source).lastInsertRowid;
      return reply(
        `Поиск №${id}: ${r.source}\nТолько уведомления. Проверяю сейчас и далее раз в 5 минут.`,
        [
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
      return reply('Проверяю активные поиски. Режим отправки останется прежним.');
    }
    if (cmd === '/list' || cmd === '/status') {
      const rows = this.sql('SELECT * FROM rules ORDER BY id').all();
      if (!rows.length)
        return reply(
          'Поисков пока нет.',
          [
            ['🔎 Новый поиск', '/new'],
            ['🏠 Главное меню', '/menu'],
          ],
          true,
        );
      if (rows.length === 1) {
        const [title, keys] = card(rows[0], true);
        return reply(title, keys, true);
      }
      return reply(
        `📋 Мои поиски · ${rows.length}\nВыберите поиск, чтобы посмотреть условия и изменить режим.\n\n🔔 Уведомления   ✉️ Авто   ⏸ Пауза`,
        [...rows.map((row) => [summary(row), `/view ${row.id}`]), ['🏠 Главное меню', '/menu']],
        true,
      );
    }
    if (cmd === '/history')
      return reply(
        this.sql('SELECT * FROM offers ORDER BY at DESC LIMIT 10')
          .all()
          .map(
            (a) =>
              `${new Date(a.at).toLocaleString('ru-RU')} · ${money(a.price)} BYN · ${a.state}\nhttps://www.kufar.by/item/${a.ad}`,
          )
          .join('\n') || 'Отправок нет.',
      );
    if (
      ![
        '/view',
        '/limits',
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
    if (cmd === '/view') {
      const [text, keys] = card(row);
      return reply(text, keys, true);
    }
    if (cmd === '/limits') {
      if (!row.active || row.remaining) return reply(...card(row));
      return reply(`${summary(row)}\n\nСкольким продавцам написать? Вы увидите текст до включения.`, [
        ...[1, 2, 3].map((n) => [n === 1 ? '1 продавцу' : `${n} продавцам`, `/auto ${id} ${n}`]),
        ['‹ Назад', `/view ${id}`],
      ]);
    }
    if (cmd === '/auto') {
      const count = Number(args[1] ?? 1);
      if (![1, 2, 3].includes(count) || !row.active)
        return reply('Нужен активный поиск и лимит 1–3. Например /auto 1 1');
      const data = `/confirm ${id} ${count} ${randomBytes(16).toString('base64url')}`;
      this.pending.set(id, { count, data, until: Date.now() + 180000 });
      return reply(
        `№${id} · ${row.source}\n${offerText(rule(row.source), { title: 'название объявления' })}\nАвтоматически написать по ${count} подходящим объявлениям, включая уже найденные? Затем останутся уведомления. Не более 3 продавцов за 24 ч.`,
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
      this.removal = { data, until: Date.now() + 180000 };
      return reply(`Удалить поиск?\n${summary(row)}\nИстория отправок сохранится.`, [
        ['Да, удалить', data],
        ['‹ Отмена', `/view ${id}`],
      ]);
    }
    if (cmd === '/erase') {
      if (!this.removal || this.removal.data !== cb?.data || this.removal.until <= Date.now())
        return reply('Подтверждение устарело.', [['📋 Мои поиски', '/list']]);
      this.removal = null;
      this.cursors.delete(id);
      this.sql('DELETE FROM rules WHERE id=?').run(id);
      this.sql('DELETE FROM visits WHERE rule IN (?,?)').run(id, -id);
      return reply('Удалён поиск №' + id, [
        ['📋 Мои поиски', '/list'],
        ['🏠 Главное меню', '/menu'],
      ]);
    }
    if (cmd === '/confirm' && (pending.until <= Date.now() || !row.active))
      return reply('Сначала проверьте параметры: /auto ' + id);
    if (cmd === '/confirm' && !this.quota())
      return reply('Лимит за 24 часа исчерпан. Автоотправка не включена.');
    const count = cmd === '/confirm' ? pending.count : 0;
    const active = cmd === '/pause' ? 0 : cmd === '/resume' ? 1 : row.active;
    this.sql('UPDATE rules SET active=?,remaining=?,revision=revision+1,due=0 WHERE id=?').run(
      active,
      count,
      id,
    );
    return reply(...card(this.row(id)));
  }
  contacted(a) {
    return !!this.sql('SELECT 1 FROM offers WHERE ad=? OR seller=?').get(a.id, a.seller);
  }
  quota() {
    return this.sql('SELECT count(*) n FROM offers WHERE at>?').get(Date.now() - day).n < 3;
  }
  valid(row) {
    const now = this.row(row.id);
    return now?.active && now.revision === row.revision;
  }
  async offer(row, r, a) {
    const fresh = await this.lookup(a.id);
    if (
      !this.valid(row) ||
      !this.healthy() ||
      !match(r, fresh) ||
      fresh.id !== a.id ||
      fresh.seller !== a.seller ||
      fresh.title !== a.title ||
      fresh.price !== a.price ||
      this.contacted(a) ||
      !this.quota()
    )
      return;
    const message = offerText(r, fresh);
    let reserved = false;
    const authorize = () => {
      if (
        reserved ||
        !this.healthy() ||
        !this.valid(row) ||
        !this.row(row.id).remaining ||
        !this.quota()
      )
        return false;
      reserved = !!this.sql("INSERT OR IGNORE INTO offers VALUES(?,?,?,?,'в работе')").run(
        a.id,
        a.seller,
        Date.now(),
        r.offer,
      ).changes;
      return reserved;
    };
    try {
      await this.send(fresh, message, authorize);
      if (!reserved) throw Error('Нет подтверждения операции');
    } catch (e) {
      if (reserved) this.sql("UPDATE offers SET state='неизвестно' WHERE ad=?").run(a.id);
      this.db.exec('UPDATE rules SET remaining=0,revision=revision+1 WHERE remaining>0');
      return this.notify(
        `Автоотправка выключена. ${reserved ? 'Статус неизвестен, проверьте чат. Повтора не будет.' : 'Не отправлено.'} ${safeError(e)}\n${a.url}`,
      );
    }
    this.sql("UPDATE offers SET state='отправлено' WHERE ad=?").run(a.id);
    this.sql('UPDATE rules SET remaining=max(0,remaining-1) WHERE id=? AND revision=?').run(
      row.id,
      row.revision,
    );
    await this.notify(`Отправлено по №${row.id}: ${message}\n${a.url}`);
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
      const rows = this.sql('SELECT * FROM rules WHERE active AND due<=? ORDER BY due,id').all(
        force ? Number.MAX_SAFE_INTEGER : Date.now(),
      );
      for (const row of rows) {
        if (!this.valid(row)) continue;
        const r = rule(row.source),
          id = row.id;
        this.sql('UPDATE rules SET due=? WHERE id=?').run(Date.now() + row.interval_min * 60000, id);
        const mark = (a, life) =>
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(id, a.id, Date.now() + life);
        const auto = row.remaining > 0 && this.quota();
        const skip = (a, count = 0) =>
          !this.valid(row) ||
          !this.healthy() ||
          this.contacted(a) ||
          ((!auto || count > 0) &&
            !!this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(id, a.id)) ||
          !!this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(-id, a.id);
        const reject = (a) =>
          this.valid(row) &&
          this.healthy() &&
          !this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(id, a.id) &&
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(-id, a.id, Date.now() + 3600000);
        let hits;
        try {
          const progress=this.cursors.get(id)??{};
          this.cursors.set(id,progress);
          hits = await this.find(r, undefined, skip, row.max_results, reject,progress,()=>this.valid(row)&&this.healthy());
          if (report && this.valid(row) && progress.pages) {
            coverage.push(`№${id} · страниц: ${progress.pages} · получено: ${progress.received} · карточек: ${progress.details}`);
          }
        } catch (e) {
          this.sql('UPDATE rules SET due=max(due,?) WHERE active=1').run(Date.now() + backoff);
          await this.notify(`Поиск №${id}: ${safeError(e)}. Следующая проверка через 15 мин.`);
          return;
        }
        if (!this.valid(row) || !this.healthy()) continue;
        // Лимит выдачи не определяет число предложений: максимум один продавец за проход.
        if (auto && hits.length) {
          await this.offer(row, r, hits[0]);
          found++;
          hits = hits.slice(1);
        }
        const alerts = hits.filter(
          (a) =>
            !this.contacted(a) && !this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(id, a.id),
        );
        for (const group of digest(id, r, alerts)) {
          if (!this.valid(row) || !this.healthy()) break;
          await this.notify(group.text);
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
