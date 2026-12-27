import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { search, rule, detail, match, money, offerText } from './search.js';
import { deliver } from './browser.js';

const help = `Поиск Apple на Куфаре • BYN
/add iPhone 15 Pro | 1400 | память=128; акб=85; город=Минск
/add MacBook Air | 2100 | чип=M5; озу=16; память=512; диагональ=13; цвет=silver

Укажите модель | вашу цену | фильтры через ;
Доступны iPhone, iPad, MacBook, iMac, Mac mini/Studio/Pro, Apple Watch, AirPods.
Память и ОЗУ — ГБ, диагональ — дюймы, акб — минимум %, мм — корпус часов. Ещё: год, sim, чип, цвет, город, от, до, слова, исключить (через запятую), состояние=бу/новое, продавец=частник/магазин/все, доставка, cellular, торг (да/нет). По умолчанию частники, цена объявления не ниже предложения.

/list — мои поиски и номера
/scan — проверить сейчас
/auto 1 — подготовить автоотправку для №1 (с подтверждением режима)
/off 1 — оставить только уведомления
/pause 1 · /resume 1 · /delete 1
/history — последние попытки
/stop — остановить всё`;
const menu = [
  ['＋ Новый поиск', '/new'],
  ['Мои поиски', '/list'],
  ['Проверить', '/scan'],
  ['Стоп', '/stop'],
];
const interval = 300000,
  day = 86400000;
export const safeError = (e) =>
  e.message
    ?.split('\n')[0]
    .replace(/\d{5,}:[\w-]{15,}/g, '…')
    .slice(0, 200) || 'Ошибка соединения';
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
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,active INTEGER DEFAULT 1,remaining INTEGER DEFAULT 0,due INTEGER DEFAULT 0,revision INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS visits(rule INTEGER,ad TEXT,until INTEGER,PRIMARY KEY(rule,ad));
      CREATE TABLE IF NOT EXISTS offers(ad TEXT PRIMARY KEY,seller TEXT UNIQUE NOT NULL,at INTEGER,price INTEGER,state TEXT);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`);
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
  async receive(u) {
    const cb = u.callback_query,
      m = cb?.message ?? u.message;
    if (
      m?.chat?.type !== 'private' ||
      String(m.chat.id) !== this.owner ||
      String((cb?.from ?? m.from)?.id) !== this.owner
    )
      return;
    const text = (cb?.data ?? m.text ?? '').trim();
    if (!text) return;
    const reply = (s, buttons) => this.notify(s, buttons);
    if (this.wizard && !text.startsWith('/')) {
      if (!this.wizard.model) {
        this.wizard.model = text;
        return reply('Какую фиксированную сумму предложить в BYN? Например: 1400');
      }
      if (!this.wizard.price) {
        this.wizard.price = text;
        return reply('Укажите фильтры, например: память=256; город=Минск; до=2000. Или отправьте «-».', [
          ['Без фильтров', '/skip'],
        ]);
      }
    }
    let [cmd, ...args] = text.split(/\s+/);
    cmd = cmd.toLowerCase().split('@')[0];
    if (this.wizard?.price && (cmd === '/skip' || !text.startsWith('/'))) {
      args = [this.wizard.model, this.wizard.price, text === '-' || cmd === '/skip' ? '' : text]
        .join(' | ')
        .split(' ');
      cmd = '/add';
    }
    this.wizard = null;
    if (cmd === '/new') {
      this.wizard = {};
      return reply('Что ищем? Например: iPhone 15 Pro или MacBook Air. Отмена: /cancel');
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
          ['Список', '/list'],
        ],
      );
    }
    if (cmd === '/stop') {
      this.pending.clear();
      this.db.exec('UPDATE rules SET active=0,remaining=0,revision=revision+1');
      return reply('Все поиски и новые отправки остановлены. Возобновить: /resume номер.');
    }
    if (cmd === '/scan') {
      this.db.exec('UPDATE rules SET due=0 WHERE active=1');
      this.report = true;
      return reply('Проверю активные поиски, включая включённую автоотправку.');
    }
    if (cmd === '/list' || cmd === '/status') {
      const rows = this.sql('SELECT * FROM rules ORDER BY id').all();
      if (!rows.length) return reply('Поисков пока нет.', menu);
      for (const row of rows) {
        const id = row.id;
        await reply(
          `№${id} · ${!row.active ? 'пауза' : row.remaining ? 'авто: осталось ' + row.remaining : 'уведомления'}\n${row.source}`,
          row.active
            ? [
                [
                  row.remaining ? 'Выключить авто' : 'Автоотправка',
                  `/${row.remaining ? 'off' : 'auto'} ${id}`,
                ],
                ['Пауза', `/pause ${id}`],
              ]
            : [
                ['Продолжить', `/resume ${id}`],
                ['Удалить', `/delete ${id}`],
              ],
        );
      }
      return;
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
    if (!['/pause', '/resume', '/delete', '/auto', '/confirm', '/off'].includes(cmd))
      return reply(help, menu);
    const id = Number(args[0]),
      row = Number.isSafeInteger(id) && this.row(id);
    if (!row) return reply('Укажите номер поиска из /list.');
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
      this.sql('DELETE FROM rules WHERE id=?').run(id);
      this.sql('DELETE FROM visits WHERE rule=?').run(id);
      return reply('Удалён поиск №' + id);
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
    return reply(
      `№${id} · ${!active ? 'пауза' : count ? 'авто включено, осталось: ' + count : 'только уведомления'}`,
    );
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
        this.sql('UPDATE rules SET due=? WHERE id=?').run(Date.now() + interval, id);
        const mark = (a, life) =>
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(id, a.id, Date.now() + life);
        const auto = row.remaining > 0 && this.quota();
        const skip = (a) =>
          this.contacted(a) ||
          (!auto && !!this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(id, a.id)) ||
          !!this.sql('SELECT 1 FROM visits WHERE rule=? AND ad=?').get(-id, a.id);
        const reject = (a) =>
          this.sql('INSERT OR REPLACE INTO visits VALUES(?,?,?)').run(-id, a.id, Date.now() + 3600000);
        let hits;
        try {
          hits = await this.find(r, undefined, skip, auto ? 1 : 3, reject);
        } catch (e) {
          this.sql('UPDATE rules SET due=? WHERE active=1').run(Date.now() + interval * 3);
          await this.notify(`Поиск №${id}: ${safeError(e)}. Следующая проверка через 15 мин.`);
          break;
        }
        for (const a of hits) {
          if (!this.valid(row) || !this.healthy()) break;
          found++;
          if (auto) {
            await this.offer(row, r, a);
            break;
          }
          await this.notify(
            `№${id} · ${a.title}\n${money(a.price)} BYN · ${a.place}\nВаше предложение: ${money(r.offer)} BYN\n${a.url}`,
          );
          mark(a, day * 30);
        }
      }
      if (report) await this.notify(`Проверка: совпадений в этой выборке — ${found}.`);
    } finally {
      this.busy = false;
    }
  }
}
