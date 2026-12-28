"""Build offline, reproducible ZIPs from a source allowlist, Node and the locked npm tarball."""
import base64, concurrent.futures, hashlib, io, json, os, tarfile, tempfile, urllib.request, zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text())['version']
DIST = ROOT/'releases'/VERSION
NODE = 'v24.24.0'
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
PINS = {
    'win-x64.zip':'97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
    'win-arm64.zip':'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f',
    'darwin-arm64.tar.xz':'b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960',
    'darwin-x64.tar.xz':'9f749d88dc6e897408052afabe47634f9543b3f79a1e019324cbc8adba4c4862',
}
FILES = 'apple.js bot.js browser.js defaults.js editor.js filters.js instance.js kufar-link.js link-wizard.js listings.js main.js menu.js network.js search.js telegram.js package.json'.split()
CACHE = Path(tempfile.gettempdir())/'kufar-build-cache'


def fetch(url, digest, algorithm='sha256'):
    CACHE.mkdir(exist_ok=True, parents=True)
    path = CACHE/url.rsplit('/',1)[1]
    if path.exists() and hashlib.new(algorithm,path.read_bytes()).hexdigest()==digest:
        return path
    print('Fetching',path.name,flush=True)
    with urllib.request.urlopen(url,timeout=100) as response:
        data = response.read()
    if hashlib.new(algorithm,data).hexdigest()!=digest:
        raise ValueError(f'Checksum failed: {path.name}')
    path.write_bytes(data)
    return path


def runtime(target):
    prefix = f'node-{NODE}-'+target.split('.')[0]
    path = fetch(f'https://nodejs.org/dist/{NODE}/node-{NODE}-{target}', PINS[target])
    if target.startswith('win'):
        with zipfile.ZipFile(path) as z:
            return {'node.exe': z.read(prefix+'/node.exe'), 'NODE-LICENSE': z.read(prefix+'/LICENSE')}
    result = {}
    with tarfile.open(path,'r|xz') as t:
        for entry in t:
            if entry.name in (prefix+'/bin/node',prefix+'/LICENSE'):
                result['node' if entry.name.endswith('node') else 'NODE-LICENSE']=t.extractfile(entry).read()
    if len(result)!=2: raise ValueError('Missing Node.js runtime or license')
    return result


def playwright():
    lock=json.loads((ROOT/'package-lock.json').read_text())['packages']['node_modules/playwright-core']
    algo, digest=lock['integrity'].split('-',1)
    assert algo=='sha512' and lock['resolved'].startswith('https://registry.npmjs.org/playwright-core/')
    path=fetch(lock['resolved'],base64.b64decode(digest).hex(),algo)
    files={}
    with tarfile.open(path,'r:gz') as t:
        for e in t:
            if not e.isfile(): continue
            p=PurePosixPath(e.name)
            if p.parts[0]!='package' or '..' in p.parts or '\\' in e.name: raise ValueError(e.name)
            files['node_modules/playwright-core/'+str(p.relative_to('package'))]=t.extractfile(e).read()
    return files


def source(path):
    data=(ROOT/path).read_bytes().replace(b'\r\n',b'\n')
    return data.replace(b'\n',b'\r\n') if path.endswith('.cmd') else data


def build(target,common):
    win=target.startswith('win')
    platform='windows' if win else 'macos'
    arch=target.split('-')[1].split('.')[0]
    name=f'KufarAppleBot-{VERSION}-{platform}-{arch}.zip'
    ext='.cmd' if win else '.command'
    files=common|runtime(target)
    for key in ('Start','Login','Browse'):
        files[key+ext]=source('packaging/'+key+ext)
    files['.kufar-app']=VERSION.encode()
    manifest={k:hashlib.sha256(v).hexdigest() for k,v in sorted(files.items())}
    entries={'app/'+key:value for key,value in files.items()}
    entries.update({'Install'+ext:source('packaging/Install'+ext), 'install.mjs':source('packaging/install.mjs'),
                    'README.txt':source('packaging/README.txt'), 'manifest.json':json.dumps(manifest,sort_keys=True).encode()})
    with zipfile.ZipFile(DIST/name,'w') as z:
        for key,data in sorted(entries.items()):
            info=zipfile.ZipInfo(key,(2026,1,1,0,0,0))
            info.create_system=3
            info.external_attr=(0o100755 if key=='app/node' or key.endswith('.command') else 0o100644)<<16
            z.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED,compresslevel=6)
    print(name, (DIST/name).stat().st_size, flush=True)
    return hashlib.sha256((DIST/name).read_bytes()).hexdigest()+'  '+name+'\n'


if __name__=='__main__':
    DIST.mkdir(exist_ok=True,parents=True)
    common={key:source(key) for key in FILES}|playwright()
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        rows=list(pool.map(lambda target:build(target,common),PINS))
    (DIST/'SHA256SUMS.txt').write_bytes(''.join(rows).encode())
