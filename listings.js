import { money } from './search.js';

const retention = 30 * 86400000;
const pageSize = 7;
// A listing belongs to a search, but an actual contact is global across searches.
// Never copy an offer state into this table: a receipt can arrive after discovery.
export class Listings {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS listings(
      rule INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
      ad TEXT NOT NULL, found INTEGER NOT NULL, snapshot TEXT, reason TEXT,
      PRIMARY KEY(rule,ad));
      CREATE INDEX IF NOT EXISTS newest ON listings(rule,found DESC);
      CREATE TABLE IF NOT EXISTS offer_aliases(
        seller TEXT PRIMARY KEY NOT NULL, ad TEXT NOT NULL REFERENCES offers(ad));
      -- Recover account IDs for older profile-only reservations while snapshots exist.
      INSERT OR IGNORE INTO offer_aliases(seller,ad)
        SELECT json_extract(l.snapshot,'$.seller'),o.ad FROM listings l JOIN offers o ON o.ad=l.ad
        WHERE o.seller GLOB 'profile:*' AND l.snapshot IS NOT NULL`);
    if (!db.prepare("SELECT 1 FROM meta WHERE key='listings_v1'").get()) {
      // Legacy visits contain only IDs. Never dispatch from an ID without a matching snapshot.
      db.prepare(`INSERT OR IGNORE INTO listings(rule,ad,found)
        SELECT v.rule,v.ad,v.until-? FROM visits v JOIN rules r ON r.id=v.rule
        WHERE v.until>? AND v.ad<>'' AND v.ad NOT GLOB '*[^0-9]*'`).run(retention,Date.now());
      db.exec("INSERT INTO meta VALUES('listings_v1','1')");
    }
  }
  expire() {
    this.db.prepare('DELETE FROM listings WHERE found<=?').run(Date.now()-retention);
  }
  known(id,ad) {
    return !!this.db.prepare('SELECT 1 FROM listings WHERE rule=? AND ad=? AND snapshot IS NOT NULL').get(id,ad);
  }
  save(id,items) {
    const save=this.db.prepare(`INSERT INTO listings(rule,ad,found,snapshot) VALUES(?,?,?,?)
      ON CONFLICT(rule,ad) DO UPDATE SET snapshot=excluded.snapshot WHERE listings.snapshot IS NULL`);
    const now=Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const {id:ad,title,price,place,seller,sellerName,listingVersion} of items) {
        if (!/^\d+$/.test(ad)) continue;
        save.run(id,ad,now,JSON.stringify({id:ad,title,price,place,seller,sellerName,listingVersion}));
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  exclude(id,ad,reason) {
    this.db.prepare('UPDATE listings SET reason=? WHERE rule=? AND ad=?').run(reason,id,ad);
  }
  candidates(id,minimum,limit) {
    return this.db.prepare(`SELECT l.snapshot FROM listings l WHERE l.rule=? AND l.found>?
      AND l.snapshot IS NOT NULL AND l.reason IS NULL AND json_extract(l.snapshot,'$.price')>=?
      AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.ad=l.ad OR o.seller IN (
        json_extract(l.snapshot,'$.seller'),
        CASE WHEN json_type(l.snapshot,'$.seller')='integer' THEN CAST(json_extract(l.snapshot,'$.seller') AS REAL) END))
      AND NOT EXISTS (SELECT 1 FROM offer_aliases a WHERE a.seller=json_extract(l.snapshot,'$.seller'))
      ORDER BY l.found DESC,l.rowid LIMIT ?`).all(id,Date.now()-retention,minimum,limit).map(x=>JSON.parse(x.snapshot));
  }
  alerts(id,limit) {
    return this.db.prepare(`SELECT l.ad,l.snapshot,l.reason,o.state FROM listings l
      LEFT JOIN offers o ON o.ad=l.ad LEFT JOIN visits v ON v.rule=l.rule AND v.ad=l.ad
      WHERE l.rule=? AND l.snapshot IS NOT NULL AND v.ad IS NULL
      ORDER BY l.found DESC,l.rowid LIMIT ?`).all(id,limit).map(listing);
  }
  page(id,index) {
    const {total,sent,unsent}=this.db.prepare(`SELECT count(*) total,count(*) FILTER(WHERE o.state='отправлено') sent,
      count(*) FILTER(WHERE o.ad IS NULL) unsent FROM listings l LEFT JOIN offers o ON o.ad=l.ad WHERE l.rule=?`).get(id);
    const pages=Math.max(1,Math.ceil(total/pageSize));
    const page=Number.isSafeInteger(index) && index>=0 ? Math.min(index,pages-1) : 0;
    const items=this.db.prepare(`SELECT l.ad,l.snapshot,l.reason,o.state FROM listings l LEFT JOIN offers o ON o.ad=l.ad
      WHERE l.rule=? ORDER BY l.found DESC,l.rowid LIMIT ? OFFSET ?`).all(id,pageSize,page*pageSize).map(listing);
    const lines=[`№${id} · Найденные за 30 дней: ${total} · ${page+1}/${pages}`,
      `Отправлено: ${sent} · Не отправлено: ${unsent}`];
    if (total>sent+unsent) lines.push(`В работе или статус неизвестен: ${total-sent-unsent}`);
    if (!items.length) lines.push('Пока нет объявлений.');
    for (const a of items) lines.push('',a.status,a.title.slice(0,160),description(a),a.url);
    const cmd=n=>`/results ${id} ${n}`;
    const keys=[];
    if(page>0)keys.push(['‹ Предыдущая',cmd(page-1)]);
    if(page+1<pages)keys.push(['Далее ›',cmd(page+1)]);
    keys.push(['🔄 Обновить статусы',cmd(page)],['‹ К поиску',`/view ${id}`]);
    return [lines.join('\n'),keys];
  }
}
function listing({ad,snapshot,reason,state}) {
  const a=snapshot ? JSON.parse(snapshot) : {id:ad,title:`Объявление №${ad}`};
  const note=reason || (!snapshot && 'архив, без повторной проверки');
  const status=state==='отправлено' ? '✅ Отправлено' : state==='в работе' ? '⏳ В работе' :
    state ? '⚠️ Неизвестно · проверьте чат, повтора не будет' : `▫️ Не отправлено${note ? ' · '+note : ''}`;
  return {...a,status,url:`https://www.kufar.by/item/${ad}`};
}
export function description(a) {
  return [a.price == null ? '' : money(a.price)+' BYN', a.place?.slice(0,120)].filter(Boolean).join(' · ');
}
