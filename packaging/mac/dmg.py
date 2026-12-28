"""Package a pre-signed Kufar Apple Bot.app, without changing its contents.

python -B packaging/mac/dmg.py "path/to/Kufar Apple Bot.app" output.dmg
Non-Mac hosts need Go 1.24+ on PATH (or set GO to the executable).
The first build downloads the pinned module in dmgwriter/go.mod unless cached.
"""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile


VOLUME = 'Kufar Apple Bot'
EXECUTABLES = ('Contents/MacOS/KufarAppleBot', 'Contents/Helpers/node')
WRITER = Path(__file__).resolve().with_name('dmgwriter')


def cross_build(app, image):
    env = dict(os.environ, GOWORK='off', CGO_ENABLED='0')
    # Build the writer for this host even when the launcher targets another OS.
    env.pop('GOOS', None)
    env.pop('GOARCH', None)
    subprocess.run([os.environ.get('GO', 'go'), 'run', '-mod=readonly', '-buildvcs=false',
                    '.', app, image, VOLUME, *EXECUTABLES], cwd=WRITER, check=True, env=env)


def native_build(app, image):
    stage = image.parent / 'volume'
    stage.mkdir()
    copy = stage / app.name
    subprocess.run(['/usr/bin/ditto', app, copy], check=True)
    for name in EXECUTABLES:
        (copy / name).chmod(0o755)
    os.symlink('/Applications', stage / 'Applications')
    subprocess.run(['/usr/bin/hdiutil', 'create', '-volname', VOLUME, '-srcfolder', stage,
                    '-fs', 'HFS+', '-format', 'UDZO', '-layout', 'NONE', image], check=True)
    subprocess.run(['/usr/bin/hdiutil', 'verify', image], check=True)


def build(app, output):
    app = app.resolve(strict=True)
    if not app.is_dir() or app.name != VOLUME + '.app':
        raise ValueError(f'expected a directory named {VOLUME}.app')
    for name in EXECUTABLES:
        path = app
        for component in name.split('/'):
            # Windows also finds differently cased names; the HFS catalog must be exact.
            if not path.is_dir() or component not in os.listdir(path):
                raise ValueError(f'missing executable: {name}')
            path = path / component
            if path.is_symlink():
                raise ValueError(f'unexpected link in executable path: {name}')
        if not path.is_file():
            raise ValueError(f'not a file: {name}')
    output = output.absolute()
    if output.suffix.lower() != '.dmg' or output.parent.resolve().is_relative_to(app):
        raise ValueError('output must be a .dmg outside the app bundle')
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        image = Path(tmp) / 'image.dmg'
        if sys.platform == 'darwin':
            native_build(app, image)
        else:
            cross_build(app, image)
        image.replace(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    try:
        build(args.app, args.output)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
