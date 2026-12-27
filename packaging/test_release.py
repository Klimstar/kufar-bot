"""Validate complete archives, including modes and architecture, on any build host."""
from pathlib import Path
import hashlib, json, struct, unittest, zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text())['version']
DIST = ROOT/'releases'/VERSION

class Release(unittest.TestCase):
    def test_packages(self):
        expected = {f'KufarAppleBot-{VERSION}-{os}-{arch}.zip' for os in ('windows','macos') for arch in ('arm64','x64')}
        self.assertEqual({f.name for f in DIST.glob('*.zip')}, expected)
        checksums = {name: digest for digest,name in (r.split() for r in (DIST/'SHA256SUMS.txt').read_text().splitlines())}
        self.assertEqual(set(checksums),expected)
        for name in sorted(expected):
            with self.subTest(name=name), zipfile.ZipFile(DIST/name) as z:
                self.assertEqual(hashlib.sha256((DIST/name).read_bytes()).hexdigest(),checksums[name])
                self.assertIsNone(z.testzip())
                names=set(z.namelist())
                self.assertEqual(len(names),len(z.namelist()))
                for path in names:
                    self.assertFalse(any(x in path.lower() for x in ('..','\\','.local/','.env','.sqlite','.log','cookies','telegram.json','identity.json','/.git/')),path)
                win='windows' in name
                arm='arm64' in name
                exe='app/node.exe' if win else 'app/node'
                for member in ['app/main.js','app/package.json','app/node_modules/playwright-core/index.mjs','app/node_modules/playwright-core/LICENSE','app/NODE-LICENSE','app/instance.js','install.mjs','README.txt']:
                    self.assertIn(member,names)
                self.assertEqual(json.loads(z.read('app/package.json'))['version'],VERSION)
                data=z.read(exe)
                if win:
                    self.assertIn('Install.cmd',names)
                    self.assertIn('app/Browse.cmd',names)
                    self.assertEqual(data[:2],b'MZ')
                    off=struct.unpack_from('<I',data,60)[0]
                    self.assertEqual(struct.unpack_from('<H',data,off+4)[0],0xaa64 if arm else 0x8664)
                else:
                    for entry in ['Install.command',exe,'app/Start.command','app/Login.command','app/Browse.command']:
                        self.assertTrue((z.getinfo(entry).external_attr>>16)&0o111,entry)
                        if entry.endswith('command'):
                            self.assertNotIn(b'\r',z.read(entry))
                    self.assertEqual(struct.unpack_from('<II',data), (0xfeedfacf,0x100000c if arm else 0x1000007))
                manifest=json.loads(z.read('manifest.json'))
                self.assertEqual(set(manifest),{p[4:] for p in names if p.startswith('app/')})
                for p,sha in manifest.items():
                    self.assertEqual(hashlib.sha256(z.read('app/'+p)).hexdigest(),sha,p)

if __name__=='__main__': unittest.main()
