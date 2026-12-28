import { randomBytes } from 'node:crypto';
import { importSearch } from './search.js';
import { listingRange } from './menu.js';
import { validName } from './editor.js';
import { searchDefaults } from './defaults.js';

// Only a single-use callback can turn a preview into a saved search.
export async function linkWizard(bot,cmd,args,input,cb,reply) {
  const back=[['‹ К вводу модели','/new'],['Отмена','/cancel']];
  if (cmd==='/link') {
    bot.wizard={byLink:true};
    await reply('Настройте поиск на сайте Куфара и скопируйте сюда адрес страницы с результатами. Например: https://www.kufar.by/l?query=iPhone+15',back,true);
    return;
  }
  if (cmd==='/linksave') {
    const draft=bot.wizard;
    if (!cb || !draft?.rule || draft.key!==args[0] || draft.until<=Date.now()) {
      await reply('Ссылка устарела. Начните новый поиск.',[['🔎 Новый поиск','/new']]);
      return;
    }
    bot.wizard=null;
    return draft;
  }
  if (!cb && /^https?:\/\//i.test(input)) {
    bot.wizard={byLink:true};
    try {
      const rule=await importSearch(input);
      bot.wizard={byLink:true,rule,name:'',until:Date.now()+900000};
    } catch (e) {
      await reply(e.message.slice(0,200),back);
      return;
    }
  } else if (bot.wizard?.rule && validName(input)) bot.wizard.name=input;
  else {
    await reply(bot.wizard?.rule ? 'Введите название в одну строку до 40 символов.' : 'Пришлите ссылку https://www.kufar.by/l…',back);
    return;
  }
  const draft=bot.wizard;
  const {form}=draft.rule;
  draft.key=randomBytes(10).toString('base64url');
  const settings=searchDefaults(bot);
  const alerts=bot.muted()?'отключены для всех':settings.notifications?'включены':'выключены';
  await reply(`🔗 Поиск Куфара · ${form.model}\n${form.filters}\nЦена объявления: ${listingRange(form)}\nСначала новые · только техника Apple\n\nКаждые ${settings.interval_min} мин, до ${settings.max_results} за прогон. Уведомления: ${alerts}. Автоотправка выключена.\n\nНазвание: ${draft.name || 'автоматически'}\nВведите своё название или сразу нажмите «Сохранить».`,
    [['✅ Сохранить поиск',`/linksave ${draft.key}`],['🔗 Другая ссылка','/link'],['Отмена','/cancel']]);
}
