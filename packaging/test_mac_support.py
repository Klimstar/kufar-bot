"""Exercise the instructions shipped separately so a broken launcher isn't required."""
import hashlib, shutil, subprocess, sys, tempfile, unittest, zipfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
GUIDE=ROOT/'packaging'/'Mac-Check.txt'

class MacSupport(unittest.TestCase):
    def test_check_without_starting_bot(self):
        self.assertTrue(GUIDE.is_file(), 'Missing external diagnostic for Finder failures')
        text=GUIDE.read_text(encoding='utf-8')
        script=text.split('---')[1].strip()
        for forbidden in ('sudo ', 'xattr -d', 'spctl --', 'chmod ', 'eval ', 'curl ', './app/node ./install.mjs'):
            self.assertNotIn(forbidden,script)
        for version in ('1.3.0','1.4.0'):
            archive=ROOT/'releases'/version/f'KufarAppleBot-{version}-macos-arm64.zip'
            if not archive.is_file(): continue
            with self.subTest(version=version), zipfile.ZipFile(archive) as z:
                for name in ['Install.command','app/node','install.mjs','app/instance.js','manifest.json']:
                    self.assertIn(hashlib.sha256(z.read(name)).hexdigest(),script)
                if sys.platform=='win32' or not shutil.which('shasum'): continue
                with tempfile.TemporaryDirectory(prefix='Kufar Тест ') as tmp:
                    def run():
                        result=subprocess.run(['/bin/bash'],input=script+'\n',text=True,encoding='utf-8',cwd=tmp,capture_output=True,timeout=30)
                        self.assertEqual(result.returncode,0,result.stderr)
                        return result.stdout
                    self.assertIn('FOLDER',run())
                    for entry in ['Install.command','app/node','install.mjs','app/instance.js','manifest.json']:
                        Path(z.extract(entry,tmp)).chmod(0o644)
                    self.assertIn('PERMISSIONS',run())
                    for entry in ['Install.command','app/node']: (Path(tmp)/entry).chmod(0o755)
                    self.assertIn('FILES_OK',run())
                    (Path(tmp)/'Install.command').write_bytes(b'#!/bin/bash\nexit 33\n')
                    self.assertIn('MISMATCH',run())

if __name__=='__main__': unittest.main()
