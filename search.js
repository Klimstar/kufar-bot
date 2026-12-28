import { getJSON } from './network.js';
import { resolveLink, linkMatches } from './kufar-link.js';
import { setTimeout as delay } from 'node:timers/promises';

import { families, normalizeModel, matchesModel } from './apple.js';
import {parseFilters,any,accepts,acceptsAny,regionName} from './filters.js';
const clean = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/айфон/g, 'iphone')
    .replace(/макбук/g, 'macbook')
    .replace(/айпад/g, 'ipad')
    .replace(/про(?=\s|$)/g, 'pro')
    .replace(/макс(?=\s|$)/g, 'max')
    .replace(/м(?=\d)/g, 'm')
    .replace(/(iphone|ipad|macbook|airpods)(?=\d|pro|air)/g, '$1 ')
    .replace(/(\d)(?=pro|plus|mini|max)/g, '$1 ')
    .replace(/promax/g, 'pro max')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\s+/g, ' ')
    .trim();
const words = (s) =>
  clean(s)
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .trim();
const contains = (text, key) => (' ' + words(text) + ' ').includes(' ' + words(key) + ' ');
export const money = (n) =>
  String(Math.floor(n / 100)) + (n % 100 ? ',' + String(n % 100).padStart(2, '0') : '');
export function amount(s) {
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(s) || !(Number(s.replace(',', '.')) > 0))
    throw Error('Цена в BYN: например 1400 или 1400,50.');
  return Math.round(Number(s.replace(',', '.')) * 100);
}
// Keep the legacy middle slot for the buyer's offer. Only от/до filter listings.
export function searchSource({model, price, minimum, maximum, filters, link}) {
  if (link) return 'kufar:'+JSON.stringify({link,price:price||''});
  const tail = [minimum && `от=${minimum}`, maximum && `до=${maximum}`, filters].filter(Boolean).join('; ');
  if (!price && !tail) return model;
  return [model, price || '-', tail].filter(Boolean).join(' | ');
}
export async function importSearch(url,load) {
  return rule(searchSource({link:await resolveLink(url,load)}));
}
export function rule(source) {
  if (source.startsWith('kufar:')) {
    const {link,price}=JSON.parse(source.slice(6));
    const {params:p}=link;
    const [min,max]=p.prc ? p.prc.slice(2).split(',').map(Number) : [];
    const f={продавец:p.cmp==='0'?'частник':p.cmp==='1'?'магазин':'все'};
    if(min) f.от=min;
    if(max && max<100000000000) f.до=max;
    if(p.cnd) f.состояние=p.cnd==='1'?'бу':'новое';
    if(p.dle) f.доставка=p.dle==='1'?'да':'нет';
    const form={link,model:link.title,price,minimum:min?money(min):'',maximum:f.до?money(max):'',filters:link.summary};
    return {source,link,form,query:link.title,family:link.family,cat:Number(p.cat),f,optional:[],offer:price?amount(price):null};
  }
  const parts = source
    .trim()
    .split('|')
    .map((s) => s.trim());
  const [query, second = '', ...tail] = parts;
  const filtersOnly = /[=<>]/.test(second);
  if (filtersOnly) tail.unshift(second);
  const q = normalizeModel(query);
  const family = Object.keys(families).find((k) => q === k || q.startsWith(k + ' '));
  if (!family || query.length > 70 || source.length > 500)
    throw Error('Формат: iPhone 15 Pro | 1400 | память=128; город=Минск');
  const offer = !second || second === '-' || filtersOnly ? null : amount(second);
  const entries = tail.join(';').split(';').map(s=>s.trim()).filter(Boolean);
  const {f,optional}=parseFilters(entries,clean,amount);
  if (f.от != null && f.до != null && f.от > f.до)
    throw Error('Минимальная цена объявления выше максимальной. Проверьте границы.');
  const form = {
    model: query, price: offer == null ? '' : money(offer),
    minimum: f.от == null ? '' : money(f.от), maximum: f.до == null ? '' : money(f.до),
    filters: entries.filter(s=>!/^(от|до)\s*=/i.test(s)).join('; '),
  };
  return { source, query: q, family, cat: families[family], offer, f, optional, form };
}
// Rendered active ads currently omit status entirely. If present, require a known live state.
function unavailable(raw) {
  const off = ['is_closed','closed','is_archived','archived','deleted','is_deleted','is_blocked','is_removed','removed','is_expired','expired','is_sold','sold','is_deactivated'];
  const on = ['active','is_active','is_published','is_available'];
  return off.some(k=>raw[k]!=null && ![false,0,'0','false'].includes(raw[k])) ||
    on.some(k=>k in raw && ![true,1,'1','true'].includes(raw[k])) ||
    ['status','ad_status','state'].some(k=>k in raw && !/^(active|published|available|live|open)$/i.test(String(raw[k]))) ||
    /^(?:продано?|снято с продажи|не актуально|неактуально)$/i.test(String(raw.subject||'').trim());
}
export function ad(raw) {
  const p = Object.fromEntries(
    (raw.ad_parameters || []).map((x) => [x.p, clean([x.vl].flat().join(' '))]),
  );
  const id = String(raw.ad_id),
    title = String(raw.subject || '').trim();
  return {
    id,
    unavailable: unavailable(raw),
    attributes: Object.fromEntries((raw.ad_parameters||[]).map(x=>[x.p,[x.v].flat().map(v=>typeof v==='boolean'?String(Number(v)):String(v))])),
    hasPhoto: !!raw.images?.length,
    title,
    url: `https://www.kufar.by/item/${id}`,
    seller: raw.account_id,
    sellerName: String(raw.account_parameters?.find(field=>field.p==='name')?.v || '').trim(),
    listingVersion: raw.message_id,
    cat: Number(raw.category),
    price: raw.price_byn == null ? null : Number(raw.price_byn),
    company: raw.company_ad,
    own: raw.is_mine,
    type: raw.type,
    p,
    body: clean(raw.body),
    place: [p.region, p.area].filter(Boolean).join(' · '),
  };
}
function basic(r, a) {
  const { p, price, cat, company, title } = a,
    { f } = r;
  if (
    !/^\d+$/.test(a.id) ||
    !a.seller ||
    a.unavailable ||
    a.own ||
    a.type !== 'sell' ||
    cat !== r.cat ||
    !Number.isSafeInteger(price) || price <= 0 ||
    price < (f.от ?? 0) || price > (f.до ?? Infinity)
  )
    return false;
  if (f.продавец !== 'все' && company !== (f.продавец === 'магазин')) return false;
  if (Object.entries(p).some(([k, v]) => k.endsWith('_brand') && v && v !== 'apple')) return false;
  const t = words(title);
  if (
    /^(?:коробка|кейс|правый|левый|чехол|ремешок|ремонт|куплю|выкуп|дисплей|стекло|запчасти)|(?:^| )(?:копия|реплика|муляж|на запчасти|нерабочий|под восстановление|для iphone|для ipad|для macbook|только обмен|заблокирован)(?: |$)/.test(
      t,
    )
  )
    return false;
  const model = Object.entries(p).find(([key,value])=>key.endsWith('_model') && value)?.[1];
  if (r.link) {
    const devices=r.family ? [r.family] : r.link.allowed;
    const query=normalizeModel(r.link.params.query);
    if (!devices.some(device=>matchesModel(query.startsWith(device+' ')?query:device,title,model))) return false;
  } else if (!matchesModel(r.query,title,model)) return false;
  if (f.город && !any(f.город,v=>[p.area,regionName(p.region)].includes(v))) return false;
  if (f.состояние && p.condition?.replace('б/у', 'бу') !== f.состояние) return false;
  if (f.доставка && (p.delivery_enabled === 'да' || p.delivery_pro === 'да') !== (f.доставка === 'да'))
    return false;
  if (f.sim && p.phablet_phones_sim && !any(f.sim,v=>contains(p.phablet_phones_sim,v))) return false;
  return true;
}
const colors = {
  синий: 'blue син(?:ий|ем|его|яя|яя|юю)',
  черный: 'black черн(?:ый|ом|ая|ого|ую)',
  белый: 'white бел(?:ый|ом|ая|ого|ую)',
  серый: 'gray grey сер(?:ый|ом|ая|ого)',
  серебристый: 'silver серебрист(?:ый|ом|ая|ого)',
  золотой: 'gold золот(?:ой|ом|ая|ого)',
  зеленый: 'green зелен(?:ый|ом|ая|ого)',
  розовый: 'pink розов(?:ый|ом|ая|ого)',
  красный: 'red красн(?:ый|ом|ая|ого)',
  фиолетовый: 'purple фиолетов(?:ый|ом|ая|ого)',
  голубой: 'голуб(?:ой|ом|ая|ого)',
};
function hasColor(text, v) {
  const alternatives = Object.entries(colors).find(
    ([key, list]) => key === v || list.split(' ').includes(v),
  )?.[1];
  return alternatives
    ? new RegExp(`(?:^| )(?:${alternatives.replaceAll(' ', '|')})(?: |$)`).test(words(text))
    : contains(text, v);
}
function capacity(s) {
  const m = s?.match(/(\d+)\s*(tb|тб|gb|гб)/);
  return m ? +m[1] * (/tb|тб/.test(m[2]) ? 1024 : 1) : null;
}
export function match(r, a) {
  if (!basic(r, a)) return false;
  if (r.link && !linkMatches(r.link,a)) return false;
  const { f } = r,
    { p } = a,
    title = clean(a.title),
    text = title + ' ' + a.body;
  const param = (re) => Object.entries(p).find(([k]) => re.test(k))?.[1];
  if (
    /не включается|на запчасти|не работает|неисправен|только обмен|icloud lock|левый наушник|правый наушник|под восстановление/.test(
      text,
    ) ||
    /(?:128|256|512|1024)\s*\/\s*(?:128|256|512|1024)/.test(title)
  )
    return false;
  if (f.исключить && any(f.исключить,s=>text.includes(s)))
    return false;
  if (f.слова && !any(f.слова,v=>contains(text,v))) return false;
  if (f.цвет && !any(f.цвет,v=>hasColor(param(/_color$/)||text,v))) return false;
  if (f.sim && !any(f.sim,v=>contains(p.phablet_phones_sim||text,v))) return false;
  if (
    f.торг &&
    (p.auction === 'торг уместен' || /торг уместен|возможен торг/.test(text)) !== (f.торг === 'да')
  )
    return false;
  if (
    f.cellular &&
    (p.phablet_tablets_cellular === 'да' || contains(title, 'cellular')) !== (f.cellular === 'да')
  )
    return false;
  if(f.год&&!acceptsAny(r,'год',[...text.matchAll(/(?<!\d)(19\d\d|20\d\d|2100)(?!\d)/g)].map(m=>Number(m[1]))))return false;
  if(f.мм&&!acceptsAny(r,'мм',[...text.matchAll(/(?<!\d)(\d{1,3})\s*(?:мм|mm)/g)].map(m=>Number(m[1]))))return false;
  if(f.чип){
    const chip=words(normalizeModel(param(/_processor$/)||text));
    if(!any(f.чип,value=>{
      const v=words(normalizeModel(value));
      return contains(chip,v)&&!(/^m\d+$/.test(v)&&new RegExp(`\\b${v} (max|pro|ultra)\\b`).test(chip));
    }))return false;
  }
  const pair = text.match(
    /(?:^|\D)(4|8|12|16|18|24|32|36|48|64|96|128)\s*(?:gb|гб)?\s*\/\s*(64|128|256|512|1024|2048|4096|8192)(?!\d)/,
  );
  // Выделяем подписи ОЗУ до поиска накопителя, независимо от порядка единиц и метки.
  const ramLabel = /(?:оперативн[а-я]*(?:\s+памят[а-я]*)?|ram|озу|unified memory)/.source;
  const ramSize = /(\d{1,3})(?!\d)\s*(?:gb|гб)?/.source;
  const ramPattern = new RegExp(
    `(?:${ramLabel}\\s*[:=-]?\\s*${ramSize}|(?<!\\d)${ramSize}\\s*${ramLabel})`,
    'g',
  );
  let labeledRam;
  const storageText = text.replace(ramPattern, (_, after, before) => {
    labeledRam ??= Number(after || before);
    return ' ';
  });
  const ram = capacity(param(/_ram$/)) || Number(pair?.[1]) || labeledRam;
  if (!accepts(r,'озу',ram))return false;
  if (f.память) {
    const fromField = capacity(param(/_memory$|_hdd_volume$/));
    const sizes = [
      ...storageText.matchAll(
        /(?:^|[^\d])((?:64|128|256|512|1024|2048|4096|8192)\s*(?:гб|gb)|[1248]\s*(?:tb|тб))(?!\d)/g,
      ),
    ].map((m) => capacity(m[1]) || Number(m[1]));
    const disk = fromField || Number(pair?.[2]) || ([...new Set(sizes)].length === 1 ? sizes[0] : null);
    if ((!disk&&sizes.length)||!accepts(r,'память',disk))return false;
  }
  if (f.диагональ) {
    const field = param(/_diagonal$/) || '';
    const exact = /более|менее|от |до | - /.test(field) ? null : parseFloat(field);
    const d =
      exact ||
      Number(
        text.match(/(\d{1,2}(?:\.\d)?)\s*(?:["“”″]|''|дюйм)/)?.[1] ||
          title.match(/(?:macbook|ipad)(?: air| pro| mini)? (1[013456](?:\.\d)?)(?!\d)/)?.[1],
      );
    if (!accepts(r,'диагональ',d))
      return false;
  }
  if (f.акб) {
    const battery = Number(
      text.match(/(?:акб|батаре\S*|емкост\S*|battery|аккум\S*)[^\d%]{0,20}(100|\d{2})\s*%/)?.[1] ||
        text.match(/(100|\d{2})\s*%\s*(?:акб|батаре|аккум)/)?.[1],
    );
    if (!accepts(r,'акб',battery)) return false;
  }
  return true;
}
export const defaultTemplate = 'Здравствуйте! Рассмотрите, пожалуйста, {цена} BYN за «{название}»?';
export const usesPrice = template => (template || defaultTemplate).includes('{цена}');
export function validateTemplate(template) {
  const text = template || defaultTemplate;
  if (text.length > 1000 || !text.trim()) throw Error('Введите текст длиной от 1 до 1000 символов.');
  if (/[{}]/.test(text.replace(/\{(цена|название)\}/g, '')))
    throw Error('Неизвестная подстановка. Доступны {цена} и {название}.');
  if (text.replaceAll('{название}', 'x'.repeat(100)).replaceAll('{цена}', '999999,99').length > 1500)
    throw Error('Слишком много подстановок: сократите текст.');
  return text;
}
export function offerText(r, a, template = '') {
  const text = validateTemplate(template);
  if (usesPrice(text) && r.offer == null)
    throw Error('Для {цена} укажите цену предложения или задайте свой текст без этой подстановки.');
  // Substitute once: a listing title must never be treated as a template.
  return text.replace(/\{(цена|название)\}/g, (_, key) => key === 'название'
    ? a.title.replace(/\s+/g, ' ').slice(0, 100) : money(r.offer));
}
let gate = Promise.resolve();
function request(path) {
  const call = gate.then(() => getJSON(path));
  gate = call.catch(() => {}).then(() => delay(2100));
  return call;
}
export async function detail(id, get = request) {
  if (!/^\d+$/.test(id)) throw Error('Неверный ID');
  const { result } = await get(`/search-api/v2/item/${id}/rendered`);
  if (String(result?.ad_id) !== String(id)) throw Error('Карточка недоступна');
  return ad(result);
}
const regions = new Map(['брестская область','гомельская область','гродненская область','могилевская область','минская область','витебская область','минск'].map((name,i)=>[name,String(i+1)]));
export function serverQuery(r){
  if (r.link) return new URLSearchParams({...r.link.params,size:100,sort:'lst.d'});
  const {f}=r;
  const query=new URLSearchParams({query:r.query,cat:r.cat,size:100,sort:'lst.d'});
  if (f.от != null || f.до != null) query.set('prc', `r:${f.от ?? 0},${f.до ?? 100000000000}`);
  if(f.продавец==='частник'||f.продавец==='магазин')query.set('cmp',f.продавец==='частник'?'0':'1');
  if(f.состояние==='бу'||f.состояние==='новое')query.set('cnd',f.состояние==='бу'?'1':'2');
  if(regions.has(f.город))query.set('rgn',regions.get(f.город));
  if(f.доставка==='да'&&f.продавец==='частник')query.set('dle','1');
  return query;
}
// Start with the newest page on every pass; a bounded continuation never replaces it.
export async function search(r,get=request,skip=()=>false,limit=5,reject=()=>{},state={},valid=()=>true){
 const query=serverQuery(r);
 const key=JSON.stringify([r.source,query.toString()]);
 const resume=state.key===key&&state.until>Date.now()?state.cursor:null;
 Object.assign(state,{key,cursor:null,until:Date.now()+30*60*1000,pages:0,received:0,details:0});
 const checked=new Set(),cursors=new Set(),rows=[];
 const budget=limit<=5?8:Math.min(75,limit+Math.ceil(limit/2));
 let cursor=null;
 while(state.pages<4 && valid()){
   if(cursor){query.set('cursor',cursor);cursors.add(cursor)}
   const path='/search-api/v2/search/rendered-paginated?'+query;
   let data;
   try{data=await get(path)}catch(e){
     if(cursor && cursor===resume && /HTTP (400|422)/.test(e.message))break;
     throw e;
   }
   if(!Array.isArray(data.ads))throw Error('Изменился формат поиска');
   state.pages++; state.received+=data.ads.length;
   if(!data.ads.length)break;
   for(const raw of data.ads){
     if(!valid())return [];
     const item=ad(raw);
     if(!basic(r,item)||checked.has(item.id)||skip(item,rows.length))continue;
     checked.add(item.id);state.details++;
     let full;
     try{full=await detail(item.id,get)}catch(e){if(!/HTTP 404|HTTP 410/.test(e.message))throw e;}
     if(!valid())return [];
     if(full&&match(r,full)&&!skip(full,rows.length))rows.push(full);else reject(item);
     if(state.details>=budget||rows.length>=limit){state.cursor=cursor||resume||null;return rows;}
   }
   const next=data.pagination?.pages?.find(p=>p.label==='next')?.token;
   if(typeof next!=='string'||!next||next.length>2048||cursors.has(next))break;
   cursor=state.pages===1&&resume?resume:next;
   if(state.pages===4)state.cursor=cursor;
 }
 return rows;
}
