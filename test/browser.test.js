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
