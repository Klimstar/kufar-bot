"""Validate the built app's layout without executing a macOS binary on the build host."""
import hashlib, json, plistlib, struct, sys
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
VERSION=json.loads((ROOT/'package.json').read_bytes())['version']
DIST=ROOT/'releases'/VERSION

def signature(contents, data, pos):
    # Check the ad-hoc CodeDirectory, not a CMS certificate (ad-hoc has no issuer).
    slot,offset=struct.unpack_from('>II',data,pos+12)
    assert slot==0
    cd=data[pos+offset:]
    assert cd[:4]==bytes.fromhex('fade0c02') and struct.unpack_from('>I',cd,12)[0]&2
    base,_,special,pages,limit=struct.unpack_from('>IIIII',cd,16)
    assert special>=3 and cd[36:38]==bytes((32,2)) and limit==pos
    step=1<<cd[39]
    assert pages==(limit+step-1)//step
    for i,name in ((1,'Info.plist'),(3,'_CodeSignature/CodeResources')):
        assert hashlib.sha256((contents/name).read_bytes()).digest()==cd[base-i*32:base-(i-1)*32],name
    for i in range(pages):
        assert hashlib.sha256(data[i*step:min(limit,(i+1)*step)]).digest()==cd[base+i*32:base+(i+1)*32],i

def verify(app,arch):
    contents=app/'Contents'
    info=plistlib.loads((contents/'Info.plist').read_bytes())
    assert info['CFBundlePackageType']=='APPL' and info['CFBundleExecutable']=='KufarAppleBot'
    assert info['CFBundleShortVersionString']==VERSION and info['CFBundleIdentifier']=='by.klimstar.KufarAppleBot'
    icon=(contents/'Resources'/info['CFBundleIconFile']).read_bytes()
    assert icon[:4]==b'icns' and int.from_bytes(icon[4:8],'big')==len(icon)
    files=[f.relative_to(contents).as_posix() for f in contents.rglob('*') if f.is_file()]
    assert all(not x.endswith(('.command','.cmd','.sqlite','.log')) and '.local/' not in x and '.env' not in x for x in files)
    for key in ('MacOS/KufarAppleBot','Helpers/node'):
        data=(contents/key).read_bytes()
        assert struct.unpack_from('<II',data)==(0xfeedfacf,0x100000c if arch=='arm64' else 0x1000007)
        off=32
        for _ in range(struct.unpack_from('<I',data,16)[0]):
            kind,size=struct.unpack_from('<II',data,off)
            if kind==0x1d:
                pos,n=struct.unpack_from('<II',data,off+8)
                assert pos+n<=len(data) and data[pos:pos+4]==bytes.fromhex('fade0cc0')
                if key.startswith('MacOS/'):signature(contents,data,pos)
                break
            off+=size
        else: raise AssertionError('no signature: '+key)
    code=plistlib.loads((contents/'_CodeSignature/CodeResources').read_bytes())['files2']
    for key in files:
        if key.startswith('Resources/'):
            assert code[key]['hash2']==hashlib.sha256((contents/key).read_bytes()).digest(),key
    resources=contents/'Resources'/'bot'
    for name in ['mac-worker.js','bot.js','browser.js','telegram.js','instance.js','menu.js','package.json','node_modules/playwright-core/index.mjs']:
        payload=(resources/name).read_bytes()
        if '/' not in name: assert payload==(ROOT/name).read_bytes().replace(b'\r\n',b'\n'),name
        assert code['Resources/bot/'+name]['hash2']==hashlib.sha256(payload).digest(),name
    expected={'arm64':'83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37',
              'x64':'2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1'}
    assert hashlib.sha256((contents/'Helpers/node').read_bytes()).hexdigest()==expected[arch], 'original Node signature changed'
    assert 'Helpers/node' in code, 'unsigned helper reference'
    print(arch,'verified',len(files),'files and native executable headers')

if __name__=='__main__':
    verify(Path(sys.argv[1]),sys.argv[2])
