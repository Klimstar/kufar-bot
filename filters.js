// A field is an AND clause; its alternatives are OR. No code or regular expressions from chat are executed.
const names={ram:'озу',ssd:'память',накопитель:'память',экран:'диагональ',батарея:'акб',процессор:'чип',регион:'город'};
const numeric={память:32768,озу:1024,акб:100,год:2100,мм:100,диагональ:50};
const choices={состояние:['бу','новое'],продавец:['частник','магазин','все'],доставка:['да','нет'],торг:['да','нет'],cellular:['да','нет']};
const many=['цвет','чип','город','sim','слова'];
const area=s=>s?.replace(/ обл\.?$/,' область');
export const regionName=area;
function alternatives(s){return s.split(/\s+или\s+|[,/]/i).map(x=>x.trim())}
function number(k,value,fail){
 let v=value.trim().toLowerCase().replace(',','.');
 let mul=1;
 if(k==='память'||k==='озу'){
   if(/(тб|tb)$/.test(v))mul=1024;
   v=v.replace(/\s*(тб|tb|гб|gb)$/,'');
 }else if(k==='акб')v=v.replace(/\s*%$/,'');
 else if(k==='мм')v=v.replace(/\s*(мм|mm)$/,'');
 else if(k==='диагональ')v=v.replace(/\s*[″"]$/,'');
 if(!/^\d+(?:\.\d+)?$/.test(v))fail();
 const n=Number(v)*mul;
 if(!n||n>numeric[k]||k!=='диагональ'&&!Number.isInteger(n))fail();
 return n;
}
function numericFilter(k,op,raw,fail){
 const input=k==='диагональ'?raw.replace(/(\d),(\d)/g,'$1.$2'):raw;
 const list=alternatives(input);if(op!=='='&&list.length!==1)fail();
 return list.map(v=>{
  const pair=v.split(/\.\.|[-–—]/);
  if(pair.length===2&&op==='='){
    const lo=number(k,pair[0],fail),hi=number(k,pair[1],fail);if(lo>hi)fail();return {lo,hi};
  }
  if(pair.length!==1)fail();
  if(v.endsWith('+')){if(op!=='=')fail();return {op:'>=',value:number(k,v.slice(0,-1),fail)}}
  const value=number(k,v,fail);
  return {op:k==='акб'&&op==='='&&list.length===1?'>=':op,value};
 });
}
export function parseFilters(entries,clean,amount){
 const f=Object.create(null),optional=[];
 for(const entry of entries){
  const fail=()=>{throw Error('Проверьте фильтр «'+entry.trim().slice(0,100)+'». Список: /help')};
  const parsed=entry.trim().match(/^([^?=<>]+?)\s*(\?)?\s*(>=|<=|>|<|=)\s*([^=<>]+)$/);
  if(!parsed)fail();
  const [,label,soft,op,raw]=parsed;
  const name=clean(label),k=Object.hasOwn(names,name)?names[name]:name;
  if(Object.hasOwn(f,k)||!raw.trim())fail();
  if(Object.hasOwn(numeric,k)){
    if(soft)optional.push(k);
    f[k]=numericFilter(k,op,raw,fail);continue;
  }
  if(soft||op!=='=')fail();
  if(k==='от'||k==='до')f[k]=amount(raw.trim());
  else if(Object.hasOwn(choices,k)){
   const v=k==='состояние'?clean(raw).replace('б/у','бу'):clean(raw);
   if(!choices[k].includes(v))fail();f[k]=v;
  }else if(k==='исключить'||many.includes(k)){
   const parts=(k==='исключить'?raw.split(','):alternatives(raw)).map(clean);
   if(parts.some(v=>!/[a-zа-я0-9]/i.test(v)))fail();
   if(k==='город')parts.forEach((v,i)=>{parts[i]=area(v)});
   f[k]=parts.length===1?parts[0]:parts;
  }else fail();
 }
 return {f:{продавец:'частник',...f},optional};
}
export const any=(values,predicate)=>(Array.isArray(values)?values:[values]).some(predicate);
export function accepts(r,k,v){
 if(!r.f[k])return true;
 if(!Number.isFinite(v))return r.optional.includes(k);
 return r.f[k].some(({lo,hi,op,value})=>{
  if(lo!==undefined)return v>=lo&&v<=hi;
  switch(op){case '>':return v>value;case '>=':return v>=value;case '<':return v<value;case '<=':return v<=value;default:return v===value||(k==='диагональ'&&Number.isInteger(value)&&Math.floor(v)===value)}
 });
}
export function acceptsAny(r,k,values){return values.length?values.some(v=>accepts(r,k,v)):accepts(r,k,undefined)}
