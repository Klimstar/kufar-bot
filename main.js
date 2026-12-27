import { search, rule, money } from './search.js';
import { withChrome, openItem, login } from './browser.js';
import { local, setup, run, bindIdentity } from './telegram.js';
import { safeError } from './bot.js';

async function check() {
  const lines = process.argv.slice(3);
  if (!lines.length)
    lines.push(
      'iPhone 15 Pro | 1400 | память=128',
      'MacBook Air | 2100 | чип=M5; озу=16; память=512; диагональ=13; цвет=silver',
    );
  let first;
  for (const line of lines) {
    const list = await search(rule(line), undefined, undefined, 1);
    console.log(line, '→', list.length ? '' : 'нет совпадений в выборке');
    for (const a of list) console.log(a.title, '·', money(a.price), 'BYN ·', a.place, a.url);
    first ??= list[0];
  }
  if (!first) throw Error('Не удалось проверить карточку: нет совпадений');
  await withChrome(
    async (page) => {
      await openItem(page, first);
      console.log('Chrome: заголовок совпал, кнопка «Написать» доступна.');
    },
    { temporary: true },
  );
  console.log('Проверка без отправки завершена.');
}
try {
  switch (process.argv[2]) {
    case 'check':
      await check();
      break;
    case 'login': {
      const cfg = local();
      if (!cfg) throw Error('Сначала привяжите Telegram через start.cmd.');
      bindIdentity(cfg.BOT_TOKEN.split(':')[0], cfg.OWNER_ID);
      await login();
      break;
    }
    case 'setup':
      if (local()) throw Error('Telegram уже настроен.');
      await setup();
      break;
    case 'launch': {
      let cfg = local();
      if (!cfg) {
        cfg = await setup();
        await login();
      }
      await run(cfg);
      break;
    }
    default: {
      const cfg = local();
      if (!cfg) throw Error('Требуется привязка. Запустите start.cmd.');
      await run(cfg);
    }
  }
} catch (e) {
  console.error(safeError(e));
  process.exitCode = 1;
}
