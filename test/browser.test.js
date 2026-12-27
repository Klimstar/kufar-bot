import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { compose } from '../browser.js';

const item = { title: 'iPhone 15 Pro', id: '5050', seller: 'abc' };
const msg = 'Здравствуйте! 1200 BYN?';
let browser;
before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => browser?.close());

async function popup(t,{id='5050',destination=5050,login=false,draft='',receipt,notice=''}={}) {
  const page=await browser.newPage({serviceWorkers:'block'});
  t.after(()=>page.close());page.setDefaultTimeout(1800);
  const posts=[];
  await page.route('**/*',async route=>{
    const req=route.request();
    if(req.method()==='POST'){
      posts.push(req.postDataJSON());return route.fulfill(receipt ? {status:201,json:{conversation_id:'conv-1',message_id:'sent-1'}} : {json:{ok:true}});
    }
    if(req.url()==='https://www.kufar.by/account/messaging/conv-1')return route.fulfill({contentType:'text/html; charset=utf-8',body:`<a href="/item/5050">iPhone</a><script>fetch('https://api.kufar.by/messaging-api/v5/conversations/conv-1/messages').then(r=>r.json()).then(b=>{document.querySelector('p').innerText=b.messages[0].text})</script><section data-testid="messages-section"><div data-message-id="sent-1"><p></p></div></section>`});
    if(req.url().endsWith('/conv-1/messages'))return route.fulfill({json:receipt,headers:{'access-control-allow-origin':'*'}});
    if(req.url().includes('/conversations/check/'))return route.fulfill({status:404,json:{http:404},headers:{'access-control-allow-origin':'*'}});
    if(req.resourceType()!=='document')return route.abort();
    return route.fulfill({contentType:'text/html; charset=utf-8',body:`<h1>iPhone 15 Pro</h1><button>Отказаться</button><div>${notice}</div>
      <div class="example_seller_block"><p class="example_user_name">Продавец</p><p>На Куфаре с июня, 2021</p></div>
      <button data-cy="listings-sidebar-btn-write" id="write">Написать</button><div id="box"></div>
      <script>write.onclick=async()=>{
        if(${login}){box.innerHTML='<div>Вход по коду</div>';return}
        await fetch('https://api.kufar.by/messaging-api/v1/conversations/check/${id}');
        box.innerHTML='<div data-testid="modal-container"><textarea>${draft}</textarea><button data-cy="popup-messageForm-btn-send">Отправить</button></div>';
        box.querySelector('button').onclick=async()=>{
          const text=box.querySelector('textarea').value;
          await fetch('/messaging-api/v1/conversations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ad_id:${destination},message:{text,type:'text'}})});
          box.innerHTML=${receipt?"''":"'<div role=\"status\">Сообщение отправлено</div>'"};
        }
      }</script>`});
  });
  return {page,posts};
}
test('закрытое объявление с оставшейся кнопкой Написать: нет резерва и POST',async t=>{
  const {page,posts}=await popup(t,{notice:'Объявление снято с публикации'});let reserved=false;
  await assert.rejects(compose(page,{...item,sellerName:'Продавец'},msg,()=>{reserved=true;return true}),/закрыто/i);
  assert.equal(reserved,false);assert.equal(posts.length,0);
});
test('публикация закрылась во время заполнения формы: итоговая проверка страницы не разрешает POST',async t=>{
  const {page,posts}=await popup(t);
  await assert.rejects(compose(page,{...item,sellerName:'Продавец'},msg,async (key,check)=>{
    await page.evaluate(()=>{const n=document.createElement('p');n.textContent='Объявление закрыто';document.body.append(n)});
    await check();return true;
  }),/закрыто/i);
  assert.equal(posts.length,0);
});
test('popup: даже точный POST запрещён до завершения авторизации',async t=>{
  const {page,posts}=await popup(t);
  await compose(page,{...item,sellerName:'Продавец'},msg,async (key,check)=>{
    await page.evaluate(text=>fetch('/messaging-api/v1/conversations',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ad_id:5050,message:{text,type:'text'}}),
    }).catch(()=>null),msg);
    assert.equal(posts.length,0);
    await check();return true;
  });
  assert.equal(posts.length,1);
});
test('popup: ошибка установки перехвата не расходует резерв',async t=>{
  const {page,posts}=await popup(t);let reserved=false;
  page.route=async()=>{throw Error('route unavailable')};
  await assert.rejects(compose(page,{...item,sellerName:'Продавец'},msg,()=>{reserved=true;return true}),/route unavailable/);
  assert.equal(reserved,false);assert.equal(posts.length,0);
});
test('новый диалог Куфара без заголовка связан с проверкой ID и точным POST',async t=>{
  const {page,posts}=await popup(t);let key;await compose(page,{...item,sellerName:'Продавец'},msg,s=>{key=s;return true});
  assert.match(key,/^profile:[a-f0-9]{64}$/);
  assert.equal(posts.length,1);assert.equal(posts[0].message.text,msg);
});
test('пользовательский текст с переводом строки и пробелами: сверить POST и историю без изменений',async t=>{
  const text='Добрый день!\nПредложу  1400,50 BYN. Как вам?';
  const receipt={conversation_info:{ad_info:{id:5050},conversation_id:'conv-1'},messages:[{message_id:'sent-1',is_mine:true,rejected:false,deleted:false,text}]};
  const {page,posts}=await popup(t,{receipt});
  await compose(page,{...item,sellerName:'Продавец'},text,()=>true);
  assert.deepEqual(posts.map(p=>p.message.text),[text]);
});
test('чужая проверка, черновик или подмена назначения не допускают отправки',async t=>{
  for(const opts of [{id:'5051'},{draft:'мой черновик'},{destination:5051}]){
    const {page,posts}=await popup(t,opts);let authorized=false;
    await assert.rejects(compose(page,{...item,sellerName:'Продавец'},msg,()=>{authorized=true;return true}));
    if(!opts.destination)assert.equal(authorized,false);
    assert.equal(posts.length,0);
  }
});
test('окно входа распознаётся отдельно от ошибки формы',async t=>{
  const {page,posts}=await popup(t,{login:true});
  await assert.rejects(compose(page,item,msg,()=>true),e=>e.name==='LoginRequired');
  assert.equal(posts.length,0);
});
test('после закрытия формы: сверка ID, текста, направления и отказа в истории чата',async t=>{
  for(const change of [{},{message_id:'other'},{is_mine:false},{deleted:true},{rejected:true},{text:'other'}]){
    const receipt={conversation_info:{ad_info:{id:5050},conversation_id:'conv-1'},messages:[{message_id:'sent-1',is_mine:true,rejected:false,deleted:false,text:msg,...change}]};
    const {page,posts}=await popup(t,{receipt});
    const attempt=compose(page,{...item,sellerName:'Продавец'},msg,()=>true);
    if(Object.keys(change).length)await assert.rejects(attempt,/подтверждения в чате/);else await attempt;
    assert.equal(posts.length,1);
  }
});

// Никакого внешнего трафика: все запросы локально перехвачены Playwright.
async function fixture(
  t,
  {
    outside = '',
    open = 'chat.hidden = false',
    payload = 'JSON.stringify({text, ad_id: 5050, recipientId: "abc"})',
    endpoint = '/messaging-api/messages',
    result = { success: true },
    editor = '<textarea placeholder="Сообщение"></textarea>',
    button = '<button type="submit">Отправить</button>',
    headers = `{'Content-Type': 'application/json'}`,
    afterPost = `this.reset(); chat.querySelector('[role=log]').textContent = text;`,
  } = {},
) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(2000);
  const posts = [];
  await page.route('**/*', (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      posts.push(request.postData());
      return route.fulfill({ json: result });
    }
    if (request.resourceType() !== 'document') return route.abort();
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<h1>iPhone 15 Pro</h1><button>Отказаться</button>
        ${outside}
        <button data-name="write_button" onclick="${open}">Написать</button>
        <div role="dialog" id="chat" hidden data-seller-id="abc">
          <a href="/item/5050">iPhone 15 Pro</a>
          <form>
            ${editor}
            ${button}
          </form>
          <div role="log"></div>
        </div>
        <script>
          chat.querySelector('form').onsubmit = async function (event) {
            event.preventDefault();
            const field = this.querySelector('textarea,[contenteditable],input:not([type=hidden])');
            const text = field.value ?? field.innerText;
            await fetch('${endpoint}', {
              method: 'POST', headers: ${headers},
              body: ${payload}
            });
            ${afterPost}
          };
        </script>`,
    });
  });
  return { page, posts };
}

test('Chrome: проверка получателя, остановка перед кликом и подтверждение в UI', async (t) => {
  const { page, posts } = await fixture(t);
  await assert.rejects(
    compose(page, { ...item, title: 'iPhone 16' }, msg, () => true),
    /заголовок/i,
  );
  await assert.rejects(
    compose(page, item, msg, () => false),
    /отмен/i,
  );
  assert.equal(posts.length, 0);
  await compose(page, item, msg, () => true);
  assert.equal(posts.length, 1);
  assert.equal(await page.getByRole('log').textContent(), msg);
});

test('uses only the newly opened listing dialog, not a pre-existing chat', async (t) => {
  const { page, posts } = await fixture(t, {
    outside: `<form data-ad-id="5050"><textarea>unrelated</textarea><button>Отправить</button></form>`,
    open: 'setTimeout(() => chat.hidden = false, 100)',
  });
  await compose(page, item, msg, () => true);
  assert.equal(await page.locator('body > form textarea').inputValue(), 'unrelated');
  assert.equal(posts.length, 1);
});

for (const [reason, change] of [
  ['missing listing', `chat.querySelector('a').remove()`],
  ['wrong link despite matching title', `chat.querySelector('a').href='/item/50501'`],
  [
    'conflicting hidden ID',
    `const id = document.createElement('input'); id.type='hidden'; id.name='ad_id'; id.value=50501; chat.querySelector('form').append(id)`,
  ],
  ['wrong seller', `chat.dataset.sellerId='other'`],
  [
    'listing only in conversation history',
    `chat.querySelector('[role=log]').append(chat.querySelector('a'))`,
  ],
  ['editor for another recipient', `chat.querySelector('textarea').dataset.recipientId='other'`],
  [
    'different recipient in form action',
    `chat.querySelector('form').action='/messages?recipient_id=other'`,
  ],
  ['editor owned by a different form', `chat.querySelector('textarea').setAttribute('form','other')`],
]) {
  test(`rejects before filling: ${reason}`, async (t) => {
    const { page, posts } = await fixture(t, { open: `chat.hidden=false; ${change}` });
    let authorizations = 0;
    await assert.rejects(
      compose(page, item, msg, () => ++authorizations),
      /объявлен|получател/i,
    );
    assert.equal(authorizations, 0);
    assert.equal(await page.locator('textarea').inputValue(), '');
    assert.equal(posts.length, 0);
  });
}

for (const [reason, change] of [
  ['recipient', () => (document.querySelector('#chat').dataset.sellerId = 'other')],
  ['listing', () => (document.querySelector('h1').innerText = 'iPhone 16')],
  ['editor', () => (document.querySelector('textarea').value += '!')],
]) {
  test(`rechecks ${reason} after authorization and before click`, async (t) => {
    const { page, posts } = await fixture(t);
    await assert.rejects(
      compose(page, item, msg, async () => {
        await page.evaluate(change);
        return true;
      }),
      /измен|объявлен|получател/i,
    );
    assert.equal(posts.length, 0);
  });
}

for (const [reason, options] of [
  ['no destination', { payload: 'JSON.stringify({text})' }],
  ['other listing', { payload: 'JSON.stringify({text, adId: 50501, recipientId: "abc"})' }],
  ['other seller', { payload: 'JSON.stringify({text, adId: 5050, sellerId: "abcd"})' }],
  ['other message', { payload: 'JSON.stringify({text: text + "!", adId: 5050})' }],
  ['draft', { endpoint: '/messaging-api/drafts' }],
  ['conflicting URL destination', { endpoint: '/ads/50501/messages' }],
  ['application error', { result: { success: false } }],
]) {
  test(`a visible message cannot confirm an unrelated or failed POST: ${reason}`, async (t) => {
    const { page, posts } = await fixture(t, options);
    await assert.rejects(
      compose(page, item, msg, () => true),
      /нет подтверждения от сервера/i,
    );
    assert.equal(posts.length, 1);
  });
}

for (const [reason, options] of [
  ['visible draft', { editor: '<div contenteditable="true"></div>', afterPost: '' }],
  [
    'stale success',
    {
      open: `chat.hidden=false; chat.querySelector('[role=log]').textContent='Сообщение отправлено'`,
      afterPost: '',
    },
  ],
  [
    'new echo in unrelated chat',
    {
      outside: '<aside role="log"></aside>',
      afterPost: `document.querySelector('aside').textContent = text`,
    },
  ],
  ['draft preview', { afterPost: `this.insertAdjacentHTML('beforeend', '<p>' + text + '</p>')` }],
]) {
  test(`a matching POST alone is not enough: ${reason}`, async (t) => {
    const { page, posts } = await fixture(t, options);
    await assert.rejects(
      compose(page, item, msg, () => true),
      /нет подтверждения в чате/i,
    );
    assert.equal(posts.length, 1);
  });
}

test('standalone form, hidden ad ID, icon submit, form encoding and a new success toast', async (t) => {
  const { page, posts } = await fixture(t, {
    open: `chat.removeAttribute('role'); chat.hidden=false`,
    editor: '<input type="hidden" name="ad_id" value="5050"><input placeholder="Сообщение">',
    button: '<button aria-label="Отправить сообщение"></button>',
    headers: '{}',
    payload: 'new URLSearchParams({message: text, ad_id: 5050})',
    afterPost: `chat.remove(); document.body.insertAdjacentHTML('beforeend', '<div role="status">Сообщение успешно отправлено!</div>')`,
  });
  await compose(page, item, msg, () => true);
  assert.equal(posts.length, 1);
});

test('matches the dialog title outside the editor and handles a multipart reply', async (t) => {
  const { page, posts } = await fixture(t, {
    open: `chat.querySelector('a').outerHTML='<span>iPhone 15 Pro</span>'; chat.hidden=false`,
    editor: '<div contenteditable="true" role="textbox"></div>',
    headers: '{}',
    payload: `(() => { const data = new FormData(); data.set('text', text); data.set('recipient_id', 'abc'); return data; })()`,
    afterPost: `chat.querySelector('[role=log]').textContent = text`,
  });
  await compose(page, item, msg, () => true);
  assert.equal(posts.length, 1);
});

test('does not use a resend-code control as the send button', async (t) => {
  const { page, posts } = await fixture(t, {
    button: '<button data-cy="resend-code" type="submit">Повторить код</button>',
  });
  let authorizations = 0;
  await assert.rejects(compose(page, item, msg, () => ++authorizations));
  assert.equal(authorizations, 0);
  assert.equal(posts.length, 0);
});

test('recognizes a listing ID in a message endpoint with nested JSON text', async (t) => {
  const { page, posts } = await fixture(t, {
    endpoint: '/messaging-api/ads/5050/messages',
    payload: 'JSON.stringify({message: {text}})',
  });
  await compose(page, item, msg, () => true);
  assert.equal(posts.length, 1);
});

test('does not authorize when two listing forms open together', async (t) => {
  const { page, posts } = await fixture(t, {
    open: `chat.hidden=false; chat.after(chat.cloneNode(true))`,
  });
  let authorizations = 0;
  await assert.rejects(
    compose(page, item, msg, () => ++authorizations),
    /однозначно/i,
  );
  assert.equal(authorizations, 0);
  assert.equal(posts.length, 0);
});
