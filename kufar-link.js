import https from 'node:https';
import { pickAddress } from './network.js';
import { families, normalizeModel } from './apple.js';

// Resolve the website's SEO path once. No account data, redirects, cookies or JS execution.
function listingPage(path) {
  return new Promise((resolve,reject)=>{
    const req=https.get({hostname:'www.kufar.by',path,family:4,localAddress:pickAddress(),
      signal:AbortSignal.timeout(15000),headers:{Accept:'text/html'}},res=>{
      if(res.statusCode!==200){res.resume();reject(Error(`Куфар HTTP ${res.statusCode}. Скопируйте конечную ссылку из браузера или повторите позже.`));return}
      let text='';res.setEncoding('utf8');
      res.on('data',part=>{text+=part;if(text.length>5000000)req.destroy(Error('Страница Куфара слишком большая.'))});
      res.on('end',()=>resolve(text));res.on('error',reject);
    });
    req.on('error',reject);
  });
}
const invalid='Нужна ссылка на результаты поиска https://www.kufar.by/l… Не ссылка на товар.';
const unsupported=key=>Error(`Не удалось перенести фильтр «${key}». Уберите его на Куфаре или создайте поиск вручную.`);
const skip=/^(utm_\w+|gclid|fbclid|yclid|elementType|cursor|size|page|offset|sort|ref|source|view|from|tracking)$/i;
const standard=new Set(['query','cat','prc','cmp','cnd','dle','rgn','ar','oph']);
const attributeNames={rgn:'region',ar:'area',pb:'phones_brand',phm:'phones_model',ppm:'phablet_phones_memory',ppr:'phablet_phones_ram'};
const familyTitles=['iPhone','iPad','MacBook','Apple Watch','AirPods','Mac mini','Mac Studio','Mac Pro','iMac'];
function parseUrl(input) {
  const text=input.trim();
  if(text.length>1800 || !/^https:\/\/(?:www\.)?kufar\.by\/l(?:[/?]|$)/i.test(text) || /[\s\\#]|%(?![\da-f]{2})/i.test(text)) throw Error(invalid);
  const u=new URL(text);
  if(!/^\/l(?:\/[a-z\d~_-]+)*\/?$/i.test(u.pathname))throw Error(invalid);
  u.hostname='www.kufar.by';
  for(const key of new Set(u.searchParams.keys())) {
    if(skip.test(key)){u.searchParams.delete(key);continue}
    if(!/^[a-z][a-z0-9_]{0,15}$/.test(key)||/token|password|auth|secret|session|cookie|key|redirect|url/.test(key)||
       u.searchParams.getAll(key).length!==1||/[\u0000-\u001f\ufffd]/.test(u.searchParams.get(key)))throw Error(invalid);
  }
  return u;
}
function siteFilters(html) {
  try {
    const raw=html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    const data=JSON.parse(raw);
    if(data.page==='/listings' && data.query && Array.isArray(data.props?.initialState?.filters?.currentFilters))
      return {query:data.query,fields:data.props.initialState.filters.currentFilters};
  } catch { /* An error page is never an empty search. */ }
  throw Error('Куфар не вернул параметры поиска. Проверьте ссылку или повторите позже.');
}
export async function resolveLink(input,load=listingPage) {
  const u=parseUrl(input);
  if(u.href.length>1600)throw Error('Слишком длинная ссылка. Сократите параметры поиска.');
  const requested=Object.fromEntries(u.searchParams);
  const simple=/^\/l\/?$/.test(u.pathname) && Object.keys(requested).every(k=>standard.has(k));
  const {query,fields}=simple ? {query:requested,fields:[]} : siteFilters(await load(u.pathname+u.search));
  for(const [key,value] of Object.entries(requested)) {
    if(String(query[key])!==value)throw unsupported(key);
  }
  const params={},checks=[],summary=[];
  let model='', brand='', location='';
  const search=String(query.query||'').trim();
  if(search.length>100||/[\n\r|]/.test(search))throw unsupported('query');
  for(const [key,value] of Object.entries(query)) {
    if(skip.test(key))continue;
    if(typeof value!=='string'||!value||value.length>500||!/^[a-z][a-z0-9_]{0,15}$/.test(key))throw unsupported(key);
    if(key==='gtsy') {
      // Single-location SEO slugs duplicate rgn/ar; passing both to the API can return zero ads.
      if(!query.rgn || (!query.ar && !(query.rgn==='7'&&value.endsWith('locality-minsk'))) ||
        !/^country-belarus~province-[\w-]+~locality-[\w-]+$/.test(value))throw unsupported(key);
      continue;
    }
    const field=fields.find(x=>x.url_name===key);
    if(!standard.has(key)&&!field)throw unsupported(key);
    params[key]=value;
    if(['query','cat','prc','cmp','cnd','dle','oph'].includes(key))continue;
    const name=field?.name||attributeNames[key];
    if(!name||!/^[a-z][a-z0-9_]+$/.test(name)||!/^(?:v\.or:)?\d+(?:,\d+)*$/.test(value))throw unsupported(key);
    const ids=value.replace(/^v\.or:/,'').split(',');
    const labels=ids.map(id=>field?.values?.find(v=>String(v.value)===id)?.labels?.ru||id);
    checks.push({name,ids});
    if(name.endsWith('_model') && ids.length===1)model=labels[0];
    if(name.endsWith('_brand'))brand=labels.join(', ');
    if(key==='ar'||(key==='rgn'&&!location))location=labels.join(', ');
    summary.push(`${field?.labels?.name?.ru||name}: ${labels.join(', ')}`);
  }
  for(const k of ['cmp','dle','oph'])if(params[k]!=null && !/^[01]$/.test(params[k]))throw unsupported(k);
  if(params.cnd && !/^[12]$/.test(params.cnd))throw unsupported('cnd');
  if(params.prc){
    const m=/^r:(\d*),(\d*)$/.exec(params.prc);
    if(!m||Number(m[1])>99999999||Number(m[2])>100000000000||(+m[2] && +m[1]>+m[2]))throw unsupported('prc');
    params.prc=`r:${Number(m[1])},${Number(m[2])||100000000000}`;
  }
  const family=Object.keys(families).find(k=>[model,search].some(s=>{const n=normalizeModel(s);return n===k||n.startsWith(k+' ')}));
  const category=Number(params.cat||families[family]);
  const allowed=Object.keys(families).filter(k=>families[k]===category);
  if(!allowed.length || (family && !allowed.includes(family)) || (brand && !/^apple$/i.test(brand)) ||
    (!family && !brand && !/apple|эппл|эпл/i.test(search) && !params.phm))
    throw Error('Выберите технику Apple или добавьте модель в строку поиска Куфара.');
  params.cat=String(category);
  if (search && model) summary.unshift(`Запрос: ${search}`);
  if(params.cnd)summary.push(params.cnd==='1'?'Б/у':'Новое');
  if(params.dle)summary.push(params.dle==='1'?'С доставкой':'Без доставки');
  if(params.oph)summary.push(params.oph==='1'?'С фото':'Без фото');
  summary.push(params.cmp==='0'?'Частные продавцы':params.cmp==='1'?'Компании':'Все продавцы');
  if(summary.join('; ').length>620)throw Error('Слишком много фильтров для предпросмотра. Сократите поиск.');
  const title=(model||search||familyTitles.filter(x=>allowed.includes(x.toLowerCase())).join(' / ')).slice(0,100);
  return {url:u.href,params,checks,summary:summary.join('; '),title,location,family:family||'',allowed};
}

export function linkMatches(link,a) {
  if(link.params.oph!=null && a.hasPhoto!==(link.params.oph==='1'))return false;
  return link.checks.every(({name,ids})=>a.attributes[name]?.some(value=>ids.includes(value)));
}
