"""Build the launcher icon and refresh icon.png: python packaging/mac/icon.py PATH.icns"""

import argparse
import math
import struct
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps


# Work in 1024-point coordinates, supersampling only the silhouette masks.
SIZE = (1024, 1024)
SCALE = 3


def mask():
    return Image.new('L', (1024 * SCALE,) * 2)


def circle(draw, x, y, radius, value=255):
    draw.ellipse(tuple(v * SCALE for v in (x - radius, y - radius, x + radius, y + radius)), value)


def squircle(radius):
    shape = mask()
    points = []
    for i in range(720):
        angle = math.tau * i / 720
        x, y = math.cos(angle), math.sin(angle)
        distance = radius / (abs(x) ** 5 + abs(y) ** 5) ** 0.2
        points.append(((512 + distance * x) * SCALE, (512 + distance * y) * SCALE))
    ImageDraw.Draw(shape).polygon(points, 255)
    return shape.resize(SIZE, Image.Resampling.LANCZOS)


def gradient(top, bottom):
    return ImageOps.colorize(Image.linear_gradient('L').resize(SIZE), top, bottom)


def shade(canvas, shape, color, strength, blur=0, drop=0):
    if drop:
        shifted = Image.new('L', SIZE)
        shifted.paste(shape, (0, drop))
        shape = shifted
    if blur:
        shape = shape.filter(ImageFilter.GaussianBlur(blur))
    canvas.paste(color, (0, 0, *SIZE), shape.point(lambda p: p * strength))


def magnifier():
    shape = mask()
    pen = ImageDraw.Draw(shape)
    circle(pen, 454, 453, 236)
    circle(pen, 454, 453, 159, 0)
    pen.line((599 * SCALE, 598 * SCALE, 737 * SCALE, 736 * SCALE), 255, 96 * SCALE)
    circle(pen, 737, 736, 48)
    return shape.resize(SIZE, Image.Resampling.LANCZOS)


def price_tag():
    # Round each vertex of the five-sided ticket, then punch out its eyelet.
    shape = mask()
    pen = ImageDraw.Draw(shape)
    vertices = [(355, 463), (454, 364), (537, 364), (537, 447), (438, 546)]
    points = [(SCALE * x, SCALE * y) for x, y in vertices]
    pen.polygon(points, 255)
    pen.line(points + points[:1], 255, 35 * SCALE, joint='curve')
    circle(pen, *vertices[0], 17)
    circle(pen, 493, 408, 22, 0)
    return shape.resize(SIZE, Image.Resampling.LANCZOS)


def artwork():
    tile = squircle(412)
    canvas = gradient('#16e88b', '#007782')
    glow = Image.new('L', SIZE)
    ImageDraw.Draw(glow).ellipse((-110, -285, 755, 450), 255)
    shade(canvas, glow, '#8bffab', 0.52, blur=185)
    edge = ImageChops.subtract(tile, squircle(405))
    shade(canvas, edge, gradient('#e9ffec', '#004550'), 0.52, blur=2)

    rim = magnifier()
    shade(canvas, rim, '#004445', 0.36, blur=22, drop=18)
    shade(canvas, rim, '#005c57', 0.54, blur=4, drop=6)
    lens = mask()
    circle(ImageDraw.Draw(lens), 454, 453, 169)
    lens = lens.resize(SIZE, Image.Resampling.LANCZOS)
    shade(canvas, lens, gradient('#008681', '#10c9a0'), 1)
    glint = Image.new('L', SIZE)
    ImageDraw.Draw(glint).ellipse((105, 99, 684, 451), 255)
    shade(canvas, ImageChops.multiply(glint, lens), 'white', 0.15, blur=1)
    shade(canvas, rim, gradient('#ffffff', '#eafff9'), 1)

    tag = price_tag()
    shade(canvas, tag, '#00534b', 0.45, blur=9, drop=8)
    shade(canvas, tag, gradient('#fffc91', '#ff9c00'), 1)
    canvas.putalpha(tile)
    canvas.paste((0, 0, 0, 0), (0, 0, *SIZE), tile.point(lambda p: 0 if p else 255))
    return canvas


def write_icns(image, path):
    # Pillow's ICNS writer omits 16x16 @1x. Store PNG chunks explicitly so
    # Finder has both standard and Retina representations at every size.
    sizes = {b'icp4': 16, b'icp5': 32, b'icp6': 64, b'ic07': 128, b'ic08': 256,
             b'ic09': 512, b'ic11': 32, b'ic12': 64, b'ic13': 256, b'ic14': 512, b'ic10': 1024}
    pngs = {}
    chunks = []
    for code, size in sizes.items():
        if size not in pngs:
            stream = BytesIO()
            # At menu size, trade the Dock padding for a single clear pixel.
            source = image.crop((44, 44, 980, 980)) if size == 16 else image
            source.resize((size, size), Image.Resampling.LANCZOS).save(stream, 'PNG')
            pngs[size] = stream.getvalue()
        data = pngs[size]
        chunks.append(struct.pack('>4sI', code, len(data) + 8) + data)
    body = b''.join(chunks)
    path.write_bytes(struct.pack('>4sI', b'icns', len(body) + 8) + body)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, metavar='PATH.icns')
    output = parser.parse_args().output
    if output.suffix.lower() != '.icns':
        parser.error('expected an .icns output path')
    icon = artwork()
    output.parent.mkdir(parents=True, exist_ok=True)
    write_icns(icon, output)
    icon.save(Path(__file__).with_suffix('.png'))
