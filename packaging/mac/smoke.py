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
        env={'HOME':str(home),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','TMPDIR':folder}
        output=run(exe,'--offline-check',cwd=home,env=env)
        assert b'APPKIT_OK' in output, output
        data=home/'Library/Application Support/KufarAppleBot'
        assert data.is_dir() and not (data/'.local/telegram.json').exists()
        print('OK: image, Applications link, signatures, AppKit window and isolated first-run helper')

if __name__=='__main__':smoke(sys.argv[1])
