"""Build native macOS app bundles. No Apple account or changes to the old installers."""
import argparse
import hashlib
import os
import plistlib
import shutil
import subprocess as sp
import sys
import tempfile
import zipfile
from pathlib import Path

from test_bundle import HERE, ROOT, VERSION, DIST, verify
sys.path.insert(0,str(HERE.parent))
import build

# Reuse only the vendor payload of the tested distribution; application code comes from HEAD/worktree.
# If building without these exact archives, use the standard pinned upstream dependencies.
BASE = {
    'arm64':'17697fb2929ca0e24005131b79da0a3bd9596c1d10206f569245370dc864f449',
    'x64':'f39176c99b23591a2ba28449fe9c97107ebcf48700540b6ad04efd740b4208c8',
}
NAME='Kufar Apple Bot'
GO=os.getenv('GO_EXE','go')
LAUNCHER=HERE/'launcher'

def vendor(arch):
    path=DIST/f'KufarAppleBot-{VERSION}-macos-{arch}.zip'
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest()==BASE[arch]:
        with zipfile.ZipFile(path) as z:
            return {key[4:]:z.read(key) for key in z.namelist() if key in ['app/node','app/NODE-LICENSE'] or key.startswith('app/node_modules/playwright-core/')}
    return build.runtime(f'darwin-{arch}.tar.xz')|build.playwright()

def make_app(arch,work):
    app=work/arch/(NAME+'.app')
    if app.exists(): raise FileExistsError(f'Use a fresh staging directory: {app}')
    contents=app/'Contents'
    res=contents/'Resources'
    exe=contents/'MacOS'/'KufarAppleBot'
    helper=contents/'Helpers'/'node'
    for folder in [exe.parent,helper.parent,res/'bot']:folder.mkdir(parents=True)
    info={
        'CFBundleName':NAME, 'CFBundleDisplayName':NAME, 'CFBundleIdentifier':'by.klimstar.KufarAppleBot',
        'CFBundleExecutable':exe.name, 'CFBundleIconFile':'AppIcon.icns', 'CFBundlePackageType':'APPL',
        'CFBundleVersion':VERSION, 'CFBundleShortVersionString':VERSION, 'CFBundleInfoDictionaryVersion':'6.0',
        'CFBundleDevelopmentRegion':'ru', 'LSMinimumSystemVersion':'14.0', 'NSHighResolutionCapable':True,
        'NSPrincipalClass':'NSApplication', 'LSMultipleInstancesProhibited':True,
    }
    (contents/'Info.plist').write_bytes(plistlib.dumps(info))
    payload=vendor(arch)
    helper.write_bytes(payload.pop('node'));helper.chmod(0o755)
    for key in [*build.FILES,'mac-worker.js']:payload[key]=build.source(key)
    for name,data in payload.items():
        path=res/'bot'/name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(data)
    sp.run([sys.executable,'-B',HERE/'icon.py',res/'AppIcon.icns'],check=True)
    env=dict(os.environ,GOOS='darwin',GOARCH='amd64' if arch=='x64' else 'arm64',CGO_ENABLED='0')
    sp.run([GO,'build','-mod=readonly','-buildvcs=false','-trimpath','-ldflags',f'-s -w -X main.version={VERSION}','-o',exe,'.'],cwd=LAUNCHER,env=env,check=True)
    exe.chmod(0o755)
    def go_path(*args):return Path(sp.check_output([GO,*args],cwd=LAUNCHER,env=env,text=True).strip())
    shutil.copyfile(go_path('env','GOROOT')/'LICENSE',res/'Go-LICENSE.txt')
    shutil.copyfile(go_path('list','-m','-f','{{.Dir}}','github.com/ebitengine/purego')/'LICENSE',res/'Purego-LICENSE.txt')
    if sys.platform=='darwin':
        sp.run(['/usr/bin/codesign','--force','--sign','-','--timestamp=none',app],check=True)
        sp.run(['/usr/bin/codesign','--verify','--deep','--strict',app],check=True)
    else:
        signer=os.getenv('RCODESIGN','rcodesign')
        # --shallow alone still rewrites loose Mach-O helpers. Preserve Node's vendor signature.
        sp.run([signer,'sign','--exclude','Contents/Helpers/node',app],check=True)
        flags=sp.check_output([signer,'extract','code-directory',exe])
        if b'ADHOC' not in flags:raise ValueError('missing ad-hoc signature')
    verify(app,arch)
    return app

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--arch',choices=['arm64','x64','both'],default='both')
    p.add_argument('--stage',type=Path,help='Build only .app bundles under this empty directory')
    opts=p.parse_args()
    arches=['arm64','x64'] if opts.arch=='both' else [opts.arch]
    sp.run([GO,'mod','verify'],cwd=LAUNCHER,check=True)
    sp.run([GO,'test','-count=1','.'],cwd=LAUNCHER,check=True)
    for arch in arches:
        if opts.stage:
            print(make_app(arch,opts.stage.resolve()));continue
        DIST.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='Kufar Mac ') as stage:
            app=make_app(arch,Path(stage))
            name=f'KufarAppleBot-{VERSION}-macos-{arch}.dmg'
            image=Path(stage)/name
            sp.run([sys.executable,'-B',HERE/'dmg.py',app,image],check=True)
            if image.read_bytes()[-512:-508]!=b'koly': raise ValueError('missing UDIF trailer')
            if sys.platform=='darwin':sp.run(['hdiutil','verify',image],check=True)
            shutil.copyfile(image,DIST/name)
            checksum=hashlib.sha256((DIST/name).read_bytes()).hexdigest()
            (DIST/(name+'.sha256')).write_bytes(f'{checksum}  {name}\n'.encode('ascii'))
            print(name,checksum)
if __name__=='__main__':main()
