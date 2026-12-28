"""Offline checks for the native build and cross-runner handoff."""
import hashlib
import tempfile
import unittest
from pathlib import Path

import ci


class DesktopCI(unittest.TestCase):
    def test_native_architecture_and_platform_must_match(self):
        for host, cpu, target in [('win32', 'AMD64', 'windows-x64'), ('win32', 'ARM64', 'windows-arm64'),
                                  ('darwin', 'x86_64', 'macos-x64'), ('darwin', 'arm64', 'macos-arm64')]:
            self.assertEqual(ci.native_target(host, cpu), target)
        for host, cpu in [('linux', 'x86_64'), ('darwin', 'i386')]:
            with self.assertRaises(ValueError):
                ci.native_target(host, cpu)

    def test_refuse_existing_output_and_tag_mismatch(self):
        with tempfile.TemporaryDirectory() as temp:
            dist = Path(temp) / 'releases' / '1.4.0'
            with self.assertRaises(ValueError):
                ci.prepare(dist, 'refs/tags/v9.9.9', '1.4.0', '1.4.0')
            with self.assertRaises(ValueError):
                ci.prepare(dist, 'refs/heads/main', '1.4.0', '1.3.0')
            ci.prepare(dist, 'refs/tags/v1.4.0', '1.4.0', '1.4.0')
            with self.assertRaises(FileExistsError):
                ci.prepare(dist, 'refs/heads/main', '1.4.0', '1.4.0')
            dist.rename(dist.parent/'old')
            with self.assertRaises(FileExistsError):
                ci.prepare(dist, 'refs/heads/main', '1.4.0', '1.4.0')

    def test_collect_exact_six_packages_and_verify_each_digest(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)/'releases'/'1.4.0'
            folder.mkdir(parents=True)
            names = [f'KufarAppleBot-1.4.0-{os}-{arch}.{ext}' for arch in ('x64', 'arm64')
                     for os, ext in [('windows', 'zip'), ('macos', 'zip'), ('macos', 'dmg')]]
            for name in names:
                payload = name.encode()
                (folder/name).write_bytes(payload)
                (folder/(name+'.sha256')).write_bytes((hashlib.sha256(payload).hexdigest()+'  '+name+'\n').encode())
            for bad in ['extra', 'missing', 'altered', 'swapped', 'sibling']:
                with self.subTest(bad=bad), tempfile.TemporaryDirectory() as scratch:
                    root = Path(scratch)/'releases'/'1.4.0'
                    root.mkdir(parents=True)
                    for entry in folder.iterdir():
                        (root/entry.name).write_bytes(entry.read_bytes())
                    if bad == 'sibling':
                        (root.parent/'old').mkdir()
                        (root.parent/'old'/'unverified.zip').touch()
                    if bad == 'extra': (root/'state.sqlite').touch()
                    if bad == 'missing': (root/names[0]).unlink()
                    if bad == 'altered': (root/names[-1]).write_bytes(b'changed')
                    if bad == 'swapped': (root/(names[0]+'.sha256')).write_bytes((root/(names[1]+'.sha256')).read_bytes())
                    with self.assertRaises(ValueError):
                        ci.collect(root, '1.4.0')
                    self.assertFalse((root/'SHA256SUMS.txt').exists())
            ci.collect(folder, '1.4.0')
            sums = (folder/'SHA256SUMS.txt').read_text().splitlines()
            self.assertEqual(sums, [hashlib.sha256(n.encode()).hexdigest()+'  '+n for n in sorted(names) if n.endswith('.zip')])
            self.assertEqual({p.name for p in folder.iterdir()}, set(names) | {n+'.sha256' for n in names if n.endswith('.dmg')} | {'SHA256SUMS.txt'})


if __name__ == '__main__':
    unittest.main()
