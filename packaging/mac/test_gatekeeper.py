"""Check the standalone Mac support snippet against the shipped 1.4.0 bundles."""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
GUIDE = HERE / 'Kufar-Mac-Check.txt'


class ReadOnlyCheck(unittest.TestCase):
    def test_pasteable_diagnostic(self):
        self.assertTrue(GUIDE.is_file(), 'missing standalone DMG diagnostic')
        body = GUIDE.read_text(encoding='utf-8')
        for forbidden in ('sudo ', 'xattr -d', 'spctl --disable', 'chmod ', 'eval ', 'curl ', 'open ', 'codesign --force', 'rm ', '|| true'):
            self.assertNotIn(forbidden, body)
        for check in ('/usr/bin/codesign --verify --deep --strict', '/usr/sbin/spctl --assess', '/usr/bin/sw_vers', '/usr/bin/shasum'):
            self.assertIn(check, body)
        if sys.platform == 'win32':
            return
        subprocess.run(['/bin/bash', '-n'], input=body, text=True, check=True)
        with tempfile.TemporaryDirectory(prefix='Kufar test ') as folder:
            app = Path(folder) / 'Kufar Apple Bot.app'
            snippet = body.replace('/Applications/Kufar Apple Bot.app', str(app))
            def run():
                return subprocess.run(['/bin/bash'], input=snippet, text=True, capture_output=True, check=True, timeout=30).stdout
            self.assertIn('APP_NOT_FOUND', run())
            launcher = app / 'Contents/MacOS/KufarAppleBot'
            launcher.parent.mkdir(parents=True)
            launcher.write_bytes(b'#!/bin/sh\necho WRONG_EXECUTION\n')
            launcher.chmod(0o755)
            result = run()
            self.assertNotIn('WRONG_EXECUTION', result)
            self.assertIn('UNKNOWN_BUILD', result)
            for arch in ('arm64', 'x64'):
                dmg = HERE.parents[1] / 'releases/1.4.0' / ('KufarAppleBot-1.4.0-macos-' + arch + '.dmg')
                if dmg.is_file():
                    self.assertIn(hashlib.sha256(dmg.read_bytes()).hexdigest(), body)


if __name__ == '__main__':
    unittest.main()
