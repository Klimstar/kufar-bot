"""macOS-only offline image and launcher checks. Never reads the owner's bot profile."""
import os, subprocess, sys, tempfile
from pathlib import Path
from test_bundle import verify


def run(*args, **kw):
    return subprocess.run(args, check=True, timeout=100, stdout=subprocess.PIPE,**kw).stdout


def smoke(path):
    if sys.platform!='darwin': raise SystemExit('Requires macOS with an interactive desktop')
    image=Path(path).resolve(strict=True)
    run('hdiutil','verify',image)
    with tempfile.TemporaryDirectory(prefix='Kufar Проверка ') as folder:
        home=Path(folder)
        mount=home/'mount'
        run('hdiutil','attach','-nobrowse','-readonly','-mountpoint',mount,image)
        try:
            assert (mount/'Applications').readlink()==Path('/Applications')
            app=home/'Kufar Apple Bot.app'
            run('ditto',mount/app.name,app)
        finally:
            run('hdiutil','detach',mount)
        contents=app/'Contents'
        verify(app,'arm64' if 'arm64' in image.name else 'x64')
        run('codesign','--verify','--deep','--strict',app)
        run('codesign','--verify','--strict',contents/'Helpers/node')
        exe=contents/'MacOS/KufarAppleBot'
        assert os.access(exe,os.X_OK) and os.access(contents/'Helpers/node',os.X_OK)
        # Keep the app outside its fake HOME and use the physical path on macOS (/var -> /private/var).
        profile=(home/'account').resolve()
        profile.mkdir()
        env={'HOME':str(profile),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','TMPDIR':str(home.resolve())+'/'}
        helper=run(contents/'Helpers/node',contents/'Resources/bot/mac-worker.js','status',cwd=profile,env=env,stdin=subprocess.DEVNULL)
        assert b'"event":"unpaired"' in helper, 'Bundled worker did not report first run'
        print('OK: isolated Node status; starting AppKit',flush=True)
        with subprocess.Popen([exe,'--offline-check'],cwd=profile,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE) as child:
            try:
                output=child.communicate(timeout=60)[0]
            except subprocess.TimeoutExpired:
                try:
                    # Restrict diagnostics to the launcher's main thread, never the system log.
                    sample=home/'launcher.sample'
                    subprocess.run(['/usr/bin/sample',str(child.pid),'1','-file',sample],timeout=10,check=False)
                    if sample.exists():
                        trace=sample.read_text(errors='replace').partition('Call graph:')[2]
                        print(trace[:3500],flush=True)
                finally:
                    child.kill()
                    child.communicate()
                raise
        assert child.returncode==0 and b'APPKIT_OK' in output, (child.returncode,output)
        data=profile/'Library/Application Support/KufarAppleBot'
        assert data.is_dir() and not (data/'.local/telegram.json').exists()
        print('OK: image, Applications link, signatures, AppKit window and isolated first-run helper')

if __name__=='__main__':smoke(sys.argv[1])
