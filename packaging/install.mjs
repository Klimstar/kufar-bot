import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { lock } from './app/instance.js';

const win = process.platform === 'win32';
const src = import.meta.dirname;
const sandbox = process.argv[2] === '--test-install' ? process.env.KUFAR_TEST_ROOT : null;
if (process.argv[2] === '--test-install' && (!sandbox || !isAbsolute(sandbox))) throw Error('Test root required');
const base = sandbox || (win ? process.env.LOCALAPPDATA : join(homedir(), 'Library', 'Application Support'));
const root = join(base, 'KufarAppleBot');
const app = join(root, 'app');
const previous = join(root, '.previous');
const start = join(app, win ? 'Start.cmd' : 'Start.command');

function shortcut() {
  const desktop = sandbox ? join(sandbox, 'Desktop') : join(homedir(), 'Desktop');
  if (sandbox) mkdirSync(desktop, { recursive: true });
  if (win) {
    // Pass the paths as data, not interpolated into a PowerShell command.
    const script = `
      $ErrorActionPreference='Stop'
      $desk = [Environment]::GetFolderPath('DesktopDirectory')
      if ($env:KUFAR_TEST_DESK) { $desk=$env:KUFAR_TEST_DESK }
      # WScript.Shell converts paths through the current ANSI code page.
      $folder=(New-Object -ComObject Shell.Application).NameSpace($desk)
      $name='Kufar Apple Bot.lnk'
      $path=Join-Path $desk $name
      if (Test-Path -LiteralPath $path) {
        if ($folder.ParseName($name).GetLink.Path -ne $env:KUFAR_START) { throw 'Shortcut name already in use' }
        exit 0
      }
      $tmpName=[guid]::NewGuid().ToString()+'.lnk'
      $tmp=Join-Path $desk $tmpName
      [IO.File]::Open($tmp, 'CreateNew').Dispose()
      try {
        $link=$folder.ParseName($tmpName).GetLink
        $link.Path=$env:KUFAR_START
        $link.WorkingDirectory=$env:KUFAR_HOME
        $link.Arguments=''
        $link.Description='Kufar Apple Bot'
        $link.Save($tmp)
        if ($folder.ParseName($tmpName).GetLink.Path -ne $env:KUFAR_START) { throw 'Shortcut verification failed' }
        [IO.File]::Move($tmp,$path)
      } finally {
        if (Test-Path -LiteralPath $tmp) { [IO.File]::Delete($tmp) }
      }`;
    const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, KUFAR_START: start, KUFAR_HOME: root, KUFAR_TEST_DESK: sandbox ? desktop : '' },
    });
  } else {
    const path = join(desktop, 'Kufar Apple Bot.command');
    const script = `#!/bin/bash\nexec '${start.replaceAll("'", "'\\''")}' "$@"\n`;
    if (existsSync(path)) {
      if (!lstatSync(path).isFile() || readFileSync(path, 'utf8') !== script) throw Error('Shortcut name already in use');
      return;
    }
    writeFileSync(path, script, { flag: 'wx', mode: 0o700 });
  }
}

// Windows can briefly retain handles after the staged runtime exits. Keep the
// installer lock during retries, including when restoring the previous copy.
function moveDirectory(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return renameSync(from, to); }
    catch (err) {
      if (!win || attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || existsSync(to)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (attempt + 1));
    }
  }
}

function install() {
  if (!['darwin', 'win32'].includes(process.platform)) throw Error('Требуется Windows или macOS.');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (lstatSync(root).isSymbolicLink()) throw Error('Папка установки не должна быть ссылкой.');
  const guard = lock(join(root, '.local'));
  let stage;
  try {
    for (const dir of [app, previous]) {
      if (existsSync(dir) && (lstatSync(dir).isSymbolicLink() || !existsSync(join(dir, '.kufar-app'))))
        throw Error('В папке установки есть посторонние файлы. Установка прервана.');
    }
    if (!existsSync(app) && existsSync(previous)) moveDirectory(previous, app);
    stage = mkdtempSync(join(root, '.install-'));
    const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
    for (const [key, hash] of Object.entries(manifest)) {
      if (key.split('/').some(part => !part || part === '..' || part === '.' || /[:\\]/.test(part)))
        throw Error('Неверный путь в пакете.');
      const data = readFileSync(join(src, 'app', key));
      if (createHash('sha256').update(data).digest('hex') !== hash) throw Error(`Повреждён файл: ${key}`);
      const dest = join(stage, key);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data, {flag: 'wx', mode: key==='node'||key.endsWith('.command') ? 0o700 : 0o600});
    }
    if (!existsSync(join(stage, '.kufar-app'))) throw Error('Неполный пакет');
    execFileSync(join(stage, win ? 'node.exe' : 'node'), ['main.js', 'diagnose'], { cwd:stage, stdio:'inherit' });
    if (existsSync(previous)) rmSync(previous, {recursive:true, maxRetries:5});
    if (existsSync(app)) moveDirectory(app,previous);
    try { moveDirectory(stage, app); }
    catch (err) {
      if (existsSync(previous)) moveDirectory(previous,app);
      throw err;
    }
    stage = null;
    if (existsSync(previous)) rmSync(previous, {recursive:true, maxRetries:5});
    console.log('Установлено:', app);
    try { shortcut(); console.log('На рабочем столе: Kufar Apple Bot'); }
    catch (e) {
      if (sandbox) throw e;
      console.warn('Не удалось создать ярлык. Запускайте файл:', start);
    }
  } finally {
    guard.close();
    if (stage) rmSync(stage, { recursive:true, force:true, maxRetries:5 });
  }
}

try {
  install();
  if (!sandbox && process.argv[2] !== '--no-launch') {
    const child = spawnSync(join(app, win ? 'node.exe' : 'node'), ['app/main.js', 'launch'], {cwd:root, stdio:'inherit'});
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  }
} catch (e) {
  console.error('Установка не завершена:', e.message);
  process.exitCode = 1;
}
