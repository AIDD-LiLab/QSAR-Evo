"""Build the application's geometric vector mark and desktop icon formats.

The mark is a benzene-like hexagon whose tail makes it a "Q", with an improving trend line inside it.

Development-only: pycairo and Pillow. No downloaded artwork is used.
"""
from pathlib import Path
import math
import cairo
from PIL import Image

ASSETS = Path(__file__).resolve().parent.parent / 'assets'
POINTS = [(256, 112), (379, 184), (379, 328), (256, 400), (133, 328), (133, 184)]
TREND = [(186, 288), (228, 246), (270, 262), (316, 200)]
TEAL = (0.25, 0.9, 0.78)
LIGHT = (0.97, 1, 0.99)


def mark(size, target, background=True, monochrome=False):
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surface)
    ctx.scale(size / 512, size / 512)
    if background:
        ctx.set_source_rgb(0.045, 0.14, 0.19)
        for x, y, a in [(408, 104, -90), (408, 408, 0), (104, 408, 90), (104, 104, 180)]:
            ctx.arc(x, y, 80, math.radians(a), math.radians(a + 90))
        ctx.close_path(); ctx.fill()
    ctx.set_source_rgb(*((0, 0, 0) if monochrome else TEAL))
    ctx.set_line_width(31); ctx.set_line_join(cairo.LINE_JOIN_ROUND); ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    ctx.move_to(*POINTS[0])
    for point in POINTS[1:]:
        ctx.line_to(*point)
    ctx.close_path(); ctx.stroke()
    ctx.move_to(294, 309); ctx.line_to(408, 413); ctx.stroke()
    ctx.set_source_rgb(*((0, 0, 0) if monochrome else LIGHT))
    ctx.set_line_width(18)
    ctx.move_to(*TREND[0])
    for point in TREND[1:]:
        ctx.line_to(*point)
    ctx.stroke()
    for x, y in TREND[:-1]:
        ctx.arc(x, y, 15, 0, 2 * math.pi); ctx.fill()
    ctx.set_source_rgb(*((0, 0, 0) if monochrome else TEAL))
    ctx.arc(*TREND[-1], 21, 0, 2 * math.pi); ctx.fill()
    surface.write_to_png(str(target))


mark(512, ASSETS / 'icon.png')
Image.open(ASSETS / 'icon.png').save(ASSETS / 'icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
Image.open(ASSETS / 'icon.png').save(ASSETS / 'icon.icns')
mark(32, ASSETS / 'tray.png')
mark(22, ASSETS / 'trayTemplate.png', False, True)
mark(44, ASSETS / 'trayTemplate@2x.png', False, True)

hexagon = ' '.join(f'{x} {y}' for x, y in POINTS)
trend = ' '.join(f'{x} {y}' for x, y in TREND)
dots = ''.join(f'<circle cx="{x}" cy="{y}" r="15"/>' for x, y in TREND[:-1])


def svg(background, teal, light):
    rect = '<rect x="24" y="24" width="464" height="464" rx="80" fill="#0b2430"/>' if background else ''
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' + rect +
        f'<g fill="none" stroke="{teal}" stroke-width="31" stroke-linejoin="round" stroke-linecap="round"><path d="M{hexagon}Z"/><path d="m294 309 114 104"/></g>'
        f'<g fill="none" stroke="{light}" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"><path d="M{trend}"/></g>'
        f'<g fill="{light}">{dots}</g><circle cx="{TREND[-1][0]}" cy="{TREND[-1][1]}" r="21" fill="{teal}"/></svg>'
    )


(ASSETS / 'icon.svg').write_text(svg(True, '#40e6c7', '#f7fffc'), encoding='utf-8')
(ASSETS / 'tray.svg').write_text(svg(True, '#40e6c7', '#f7fffc'), encoding='utf-8')
(ASSETS / 'trayTemplate.svg').write_text(svg(False, '#000', '#000'), encoding='utf-8')
print('QSAR-Evo icons generated: SVG, PNG, ICO, ICNS, tray and template variants.')
