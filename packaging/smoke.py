"""Install the native package in a throwaway account directory. Never use live credentials."""
import os, platform, sqlite3, subprocess, sys, tempfile, zipfile
from pathlib import Path
from urllib.parse import quote
from test_release import DIST, VERSION

win = sys.platform == 'win32'
arch = 'arm64' if platform.machine().lower() in ('aarch64','arm64') else 'x64'
name = f'KufarAppleBot-{VERSION}-{"windows" if win else "macos"}-{arch}.zip'
with tempfile.TemporaryDirectory(prefix='Kufar проверка 测试 ') as folder:
    work=Path(folder).resolve()
    files=work/'package'
    home=work/'account space'
    root=home/'KufarAppleBot'
    data=root/'.local'
    with zipfile.ZipFile(DIST/name) as z:
        z.extractall(files)
        if not win:
            for i in z.infolist(): (files/i.filename).chmod(i.external_attr>>16 & 0o777)
    env={**os.environ,'KUFAR_TEST_ROOT':str(home)}
    def run(cmd, cwd=files, ok=True):
        r=subprocess.run(cmd,env=env,cwd=cwd,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=60)
        if (r.returncode==0)!=ok: raise RuntimeError(r.stdout.decode('utf-8','replace'))
        return r.stdout
    def install(ok=True):
        cmd=[os.environ['COMSPEC'],'/d','/c',r'.\Install.cmd','--test-install'] if win else ['./Install.command','--test-install']
        r=run(cmd,ok=ok)
        if ok: assert b'KufarAppleBot OK' in r, r
        return r
    install()
    launcher=home/'Desktop'/('Kufar Apple Bot.lnk' if win else 'Kufar Apple Bot.command')
    assert launcher.is_file()
    if win:
        script=r"$p=(New-Object -ComObject Shell.Application).NameSpace((Join-Path $env:KUFAR_TEST_ROOT 'Desktop')).ParseName('Kufar Apple Bot.lnk').GetLink; if($p.Path -ne (Join-Path $env:KUFAR_TEST_ROOT 'KufarAppleBot\app\Start.cmd')){exit 3}; & $p.Path diagnose; exit $LASTEXITCODE"
        start=['powershell.exe','-NoProfile','-Command',script]
    else: start=[str(launcher),'diagnose']
    assert b'KufarAppleBot OK' in run(start,work)
    node=root/'app'/('node.exe' if win else 'node')
    run([node,'--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync('.local/state.sqlite'); db.exec('create table keep_this(n integer); insert into keep_this values (47)'); db.close()"],root)
    check=[node,'--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync('.local/state.sqlite',{readOnly:true}); if(db.prepare('select n from keep_this').get().n!==47)process.exit(1); db.close()"]
    guard=sqlite3.connect(data/'instance.sqlite')
    try:
        guard.execute('BEGIN EXCLUSIVE')
        assert 'уже запущен'.encode() in install(False)
        run(check,root)
    finally:
        guard.close()
    install();run(check,root)
    if win:
        # Reproduce the transient directory lock seen on hosted Windows ARM64.
        preload = '''
            import fs from 'node:fs';
            import { syncBuiltinESMExports } from 'node:module';
            import { basename } from 'node:path';
            const rename = fs.renameSync;
            let blocked = true;
            fs.renameSync = (src, dest) => {
              if (blocked && basename(src).startsWith('.install-') && basename(dest)==='app') {
                blocked = false;
                console.log('LOCK_INJECTED');
                throw Object.assign(new Error('temporary sharing violation'), {code:'EPERM'});
              }
              return rename(src, dest);
            };
            syncBuiltinESMExports();
        '''
        result=run([files/'app/node.exe','--import','data:text/javascript,'+quote(preload),'install.mjs','--test-install'])
        assert b'LOCK_INJECTED' in result
        run(check,root)
    damaged=files/'app'/'menu.js'
    damaged.write_bytes(b'')
    install(False);run(check,root)
    assert b'KufarAppleBot OK' in run(start,work)
    assert not (data/'telegram.json').exists()
    print(name,'OK: install, desktop launcher, SQLite, active lock, upgrade, corruption rejection, preserved data')
