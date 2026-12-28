// Private stdio bridge for the native macOS window. No HTTP listener or shell.
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { local, config, pair, run, bindIdentity } from './telegram.js';
import { login } from './browser.js';
import { lock } from './instance.js';
import { safeError } from './bot.js';

const mode=process.argv[2];
const report=(event,value='')=>process.stdout.write('KUFAR:'+JSON.stringify({event,value})+'\n');
const cancel=new AbortController();
function stop() {
  cancel.abort();
  if (mode==='run' && process.listenerCount('SIGINT')) process.emit('SIGINT');
  else if (mode!=='login' && mode!=='browse') process.exit(0);
}
try {
  if (!['status','pair','run','login','browse'].includes(mode)) throw Error('Неизвестный режим.');
  if (mode!=='status' && mode!=='browse') {
    const guard=lock();
    process.once('exit',()=>guard.close());
  }
  const cfg=local();
  if (mode==='status') report(cfg?'ready':'unpaired');
  else {
    // The launcher keeps its write end open for the entire worker lifetime.
    process.stdin.once('end',stop);
    if (mode==='pair') {
      if (cfg) throw Error('Telegram уже настроен.');
      const input=createInterface({input:process.stdin,terminal:false});
      const [line]=await once(input,'line');
      const token=line.trim();
      try { config({BOT_TOKEN:token,OWNER_ID:1}); }
      catch { throw Error('Проверьте токен от @BotFather.'); }
      await pair(token,link=>report('pairing',link));
      report('ready');
      input.close();
    } else {
      process.stdin.resume();
      if (!cfg) throw Error('Сначала привяжите Telegram.');
      if (mode==='run') await run(cfg,report,cancel.signal);
      else {
        bindIdentity(cfg.BOT_TOKEN.split(':')[0],cfg.OWNER_ID);
        await login({browse:mode==='browse',signal:cancel.signal});
      }
    }
  }
} catch(e) {
  if (!cancel.signal.aborted) {
    const message=safeError(e).replace(/Настройте Telegram: запустите start.cmd/g,'Проверьте настройки Telegram.');
    report('error',message);
    process.exitCode=1;
  }
} finally {
  process.stdin.removeListener('end',stop);
  process.stdin.destroy();
}
