"""Run with python -B packaging/mac/test_dmg.py. Set SEVENZIP for reader tests."""
import os
import plistlib
import runpy
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zlib
from pathlib import Path


SCRIPT = Path(__file__).with_name('dmg.py').resolve()
SEVENZIP = os.environ.get('SEVENZIP') or shutil.which('7zz') or shutil.which('7z')
LAUNCHER = 'Contents/MacOS/KufarAppleBot'
NODE = 'Contents/Helpers/node'


class DiskImageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='dmg test ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = self.root / 'Kufar Apple Bot.app'
        self.image = self.root / 'output image.dmg'
        self.files = {
            LAUNCHER: b'\xcf\xfa\xed\xfe\0test executable',
            NODE: bytes(range(256)) * 5000,
            'Contents/_CodeSignature/CodeResources': b'\x00signed\xff\r\n',
            'Contents/Resources/config.json': b'{}\n',
        }
        for name, data in self.files.items():
            path = self.app / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            path.chmod(0o644)

    def build(self):
        return subprocess.run([sys.executable, '-B', SCRIPT, self.app, self.image],
                              cwd=self.root, capture_output=True)

    def test_incomplete_app_does_not_replace_previous_image(self):
        self.image.write_bytes(b'previous image')
        for name in (NODE, LAUNCHER):
            with self.subTest(name=name):
                (self.app / name).unlink()
                result = self.build()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(name.encode(), result.stderr)
                self.assertEqual(self.image.read_bytes(), b'previous image')
                (self.app / name).write_bytes(self.files[name])

    def test_output_must_be_outside_signed_bundle(self):
        self.image = self.app / 'bad.dmg'
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.image.exists())

    def test_native_build_checks_hdiutil_before_publishing(self):
        build = runpy.run_path(str(SCRIPT))['build']

        def mac_command(command, *, check, **kwargs):
            self.assertTrue(check)
            if command[0] == '/usr/bin/ditto':
                shutil.copytree(*command[1:])
            elif command[:2] == ['/usr/bin/hdiutil', 'create']:
                self.assertIn('UDZO', command)
                self.assertIn('HFS+', command)
                stage = command[command.index('-srcfolder') + 1]
                self.assertTrue((stage / self.app.name / LAUNCHER).exists())
            else:
                self.assertEqual(command[:2], ['/usr/bin/hdiutil', 'verify'])
                raise subprocess.CalledProcessError(1, command)

        with mock.patch.object(sys, 'platform', 'darwin'), \
             mock.patch.object(subprocess, 'run', side_effect=mac_command), \
             mock.patch.object(os, 'symlink') as symlink, \
             self.assertRaises(subprocess.CalledProcessError):
            build(self.app, self.image)
        symlink.assert_called_once_with('/Applications', mock.ANY)
        self.assertEqual(symlink.call_args.args[1].name, 'Applications')
        self.assertFalse(self.image.exists())

    @unittest.skipUnless(SEVENZIP, 'install 7-Zip or set SEVENZIP to its CLI')
    def test_drag_install_with_independent_reader(self):
        resource_link = 'Contents/Resources/config.link'
        if os.name == 'posix':
            (self.app / resource_link).symlink_to('config.json')
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        listing = subprocess.check_output([SEVENZIP, 'l', '-slt', '-sccUTF-8', self.image],
                                          text=True, encoding='utf-8')
        self.assertIn('Type = Dmg', listing)
        self.assertIn('Type = HFS', listing)
        entries = {}
        for record in listing.split('----------\n')[-1].strip().split('\n\n'):
            fields = dict(line.split(' = ', 1) for line in record.splitlines() if ' = ' in line)
            entries[fields['Path'].replace('\\', '/')] = fields['Mode']

        def read(path):
            return subprocess.check_output([SEVENZIP, 'x', '-so', self.image, path])

        volume = 'Kufar Apple Bot'
        app = f'{volume}/{self.app.name}'
        link = f'{volume}/Applications'
        self.assertEqual({name for name in entries if name.count('/') == 1}, {app, link})
        self.assertEqual(entries[app], 'drwxr-xr-x')
        self.assertTrue(entries[link].startswith('l'))
        self.assertEqual(read(link), b'/Applications')
        if os.name == 'posix':
            self.assertTrue(entries[f'{app}/{resource_link}'].startswith('l'))
            self.assertEqual(read(f'{app}/{resource_link}'), b'config.json')
        for name, data in self.files.items():
            path = f'{app}/{name}'
            mode = '-rwxr-xr-x' if name in (NODE, LAUNCHER) else '-rw-r--r--'
            self.assertEqual(entries[path], mode, path)
            self.assertEqual(read(path), data, path)

    def test_compressed_udif_preserves_source(self):
        modes = {name: (self.app / name).stat().st_mode for name in self.files}
        # The launcher build may leave its cross-compilation settings exported.
        with mock.patch.dict(os.environ, GOOS='darwin', GOARCH='arm64'):
            result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name, data in self.files.items():
            self.assertEqual((self.app / name).read_bytes(), data)
            self.assertEqual((self.app / name).stat().st_mode, modes[name])
        image = self.image.read_bytes()
        trailer = image[-512:]
        self.assertEqual(trailer[:4], b'koly')
        offset, size = struct.unpack_from('>QQ', trailer, 216)
        plist = plistlib.loads(image[offset:offset + size])
        maps = plist['resource-fork']['blkx']
        self.assertTrue(any(b'mish' == entry['Data'][:4] and b'\x80\x00\x00\x05' in entry['Data']
                            for entry in maps), 'missing UDZO block map')
        start, length = struct.unpack_from('>QQ', trailer, 24)
        self.assertEqual(zlib.crc32(image[start:start + length]), struct.unpack_from('>I', trailer, 88)[0])

    @unittest.skipIf(sys.platform == 'darwin', 'regression specific to the cross writer')
    def test_folder_flags_and_index_links_pass_hfs_catalog_checks(self):
        # fsck_hfs rejects kHFSThreadExists on folder records (TN1150).
        # Force multiple index nodes, all within the first compressed MiB.
        for i in range(400):
            (self.app / 'Contents/Resources' / f'{i:075d}').mkdir()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        raw = zlib.decompress(self.image.read_bytes())
        self.assertEqual(raw[1024:1026], b'H+')
        block_size = struct.unpack_from('>I', raw, 1024 + 40)[0]
        catalog = struct.unpack_from('>I', raw, 1024 + 288)[0] * block_size
        first_leaf, last_leaf, size = struct.unpack_from('>IIH', raw, catalog + 24)
        flags = []
        index = first_leaf
        while index:
            node = raw[catalog + index * size:catalog + (index + 1) * size]
            count = struct.unpack_from('>H', node, 10)[0]
            for i in range(count):
                key = struct.unpack_from('>H', node, -2 * (i + 1))[0]
                record = key + 2 + struct.unpack_from('>H', node, key)[0]
                kind, bits = struct.unpack_from('>HH', node, record)
                if kind == 1:
                    flags.append(bits)
            index = struct.unpack_from('>I', node)[0]
        self.assertGreater(len(flags), 400)
        self.assertEqual(set(flags), {0})
        total = struct.unpack_from('>I', raw, catalog + 36)[0]
        siblings = range(last_leaf + 1, total - 1)  # exclude root
        self.assertGreater(len(siblings), 1)
        for index in siblings:
            links = struct.unpack_from('>II', raw, catalog + index * size)
            self.assertEqual(links, (index + 1 if index + 1 in siblings else 0,
                                     index - 1 if index - 1 in siblings else 0))


if __name__ == '__main__':
    unittest.main()
