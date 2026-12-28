"""Build one native target in a clean checkout, or verify the four CI artifacts."""
import argparse
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
from pathlib import Path

import build

HERE = Path(__file__).resolve().parent
TARGETS = ('windows-x64', 'windows-arm64', 'macos-x64', 'macos-arm64')


def native_target(host, cpu):
    system = {'darwin': 'macos', 'win32': 'windows'}.get(host)
    arch = {'amd64': 'x64', 'x86_64': 'x64', 'arm64': 'arm64', 'aarch64': 'arm64'}.get(cpu.lower())
    if not system or not arch:
        raise ValueError(f'Unsupported runner: {host} {cpu}')
    return f'{system}-{arch}'


def prepare(dist, ref, version, locked):
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or locked != version:
        raise ValueError('Check package.json and package-lock.json versions')
    if ref.startswith('refs/tags/') and ref != 'refs/tags/v' + version:
        raise ValueError('Tag does not match package.json')
    # The checkout deliberately excludes releases/. Never reuse an earlier installer.
    dist.parent.mkdir()
    dist.mkdir()


def check_release_root(dist):
    # Upload globs match every directory under releases/, not just this version.
    if (dist.parent.is_symlink() or dist.is_symlink() or not dist.is_dir()
            or list(dist.parent.iterdir()) != [dist]):
        raise ValueError('Expected only the current version directory under releases/')


def checksum(path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return f'{digest}  {path.name}\n'.encode('ascii')


def collect(dist, version):
    check_release_root(dist)
    names = {f'KufarAppleBot-{version}-{target}.zip' for target in TARGETS}
    names.update(f'KufarAppleBot-{version}-{target}.dmg' for target in TARGETS if target.startswith('macos-'))
    expected = names | {name+'.sha256' for name in names}
    if {p.name for p in dist.iterdir()} != expected or any(p.is_symlink() or not p.is_file() for p in dist.iterdir()):
        raise ValueError('Missing or unexpected artifact')
    rows = []
    for name in sorted(names):
        row = checksum(dist/name)
        if row != (dist/(name+'.sha256')).read_bytes():
            raise ValueError(f'Checksum failed: {name}')
        if name.endswith('.zip'):
            rows.append(row)
    (dist/'SHA256SUMS.txt').write_bytes(b''.join(rows))
    for name in names:
        if name.endswith('.zip'):
            (dist/(name+'.sha256')).unlink()
    print('Checksums verified:', len(names), 'packages')


def run(script, *args):
    subprocess.run([sys.executable, '-B', HERE/script, *args], check=True)


def native(target):
    actual = native_target(sys.platform, platform.machine())
    if target != actual:
        raise ValueError(f'Expected {target}, got {actual}')
    lock = json.loads((build.ROOT/'package-lock.json').read_bytes())
    prepare(build.DIST, os.getenv('GITHUB_REF', ''), build.VERSION, lock['packages']['']['version'])
    system, arch = target.split('-')
    runtime = f'win-{arch}.zip' if system == 'windows' else f'darwin-{arch}.tar.xz'
    common = {key: build.source(key) for key in build.FILES} | build.playwright()
    row = build.build(runtime, common)
    name = f'KufarAppleBot-{build.VERSION}-{target}'
    (build.DIST/(name+'.zip.sha256')).write_bytes(row.encode('ascii'))
    run('smoke.py')
    if system == 'macos':
        run('mac/build_app.py', '--arch', arch)
        run('mac/smoke.py', build.DIST/(name+'.dmg'))
    check_release_root(build.DIST)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=(*TARGETS, 'collect'))
    args = parser.parse_args()
    if not __debug__:
        parser.error('Python assertions must be enabled')
    if args.target == 'collect':
        collect(build.DIST, build.VERSION)
        run('test_release.py')
    else:
        native(args.target)
