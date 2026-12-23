"""Builds the user guide (Markdown, DOCX, PDF) from USER-GUIDE.template.md.

The product name appears in the text only as the {{APP}} placeholder, so renaming the software means one command:

    python build-guide.py --name "New Name" --out ../../../User-Guide

Requires python-docx and markdown; the PDF is printed by headless Chrome (set CHROME if it is not in the usual place).
"""
import argparse
import datetime
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import markdown
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

HERE = Path(__file__).resolve().parent
ACCENT = RGBColor(0x1F, 0x4D, 0x46)
CHROME_CANDIDATES = [
    os.environ.get('CHROME', ''),
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
]


def load_source(name: str) -> str:
    package = json.loads((HERE.parent.parent / 'package.json').read_text(encoding='utf8'))
    text = (HERE / 'USER-GUIDE.template.md').read_text(encoding='utf8')
    date = datetime.date.today()
    text = text.replace('{{APP}}', name).replace('{{VERSION}}', package['version']).replace('{{DATE}}', f'{date.day} {date.strftime("%B %Y")}')
    if re.search(r'[\u3400-\u9fff]', text):
        sys.exit('The guide must not contain Chinese text.')
    if '{{' in text:
        sys.exit('Unresolved placeholder in the guide.')
    return text


# ---------------------------------------------------------------- HTML / PDF

CSS = """
@page { size: A4; margin: 20mm 18mm 22mm 18mm; @bottom-center { content: counter(page); font: 9pt Calibri, 'Segoe UI', sans-serif; color: #6b7a77 } }
body { font: 10.5pt/1.5 Calibri, 'Segoe UI', Arial, sans-serif; color: #1c2a28; max-width: 100%; }
h1 { font-size: 26pt; color: #1f4d46; margin: 0 0 4pt; }
h2 { font-size: 16pt; color: #1f4d46; border-bottom: 1px solid #c9d6d3; padding-bottom: 3pt; margin: 22pt 0 8pt; break-after: avoid; }
h3 { font-size: 12.5pt; color: #1f4d46; margin: 14pt 0 5pt; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
.subtitle { color: #55645f; margin: 0 0 14pt; }
table { border-collapse: collapse; width: 100%; margin: 8pt 0 12pt; font-size: 9.5pt; break-inside: auto; }
th { background: #e6efec; text-align: left; }
th, td { border: 1px solid #c9d6d3; padding: 4pt 6pt; vertical-align: top; }
tr { break-inside: avoid; }
code { font: 9pt Consolas, 'Courier New', monospace; background: #eef3f1; padding: 0 2pt; border-radius: 2pt; }
figure { margin: 10pt 0 14pt; text-align: center; break-inside: avoid; }
figure img { max-width: 93%; max-height: 205mm; border: 1px solid #c9d6d3; }
figcaption { font-size: 9pt; color: #55645f; margin-top: 3pt; }
.toc { columns: 2; column-gap: 24pt; margin: 6pt 0 10pt; }
.toc a { color: #1f4d46; text-decoration: none; }
.toc li { margin: 1pt 0; }
"""


def headings(text: str):
    return [line[3:].strip() for line in text.splitlines() if line.startswith('## ')]


def slug(title: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')


def build_html(text: str, name: str, base: Path) -> str:
    lines = text.splitlines()
    title = lines[0][2:].strip()
    subtitle = lines[2].strip() if len(lines) > 2 else ''
    body = '\n'.join(lines[3:])
    rendered = markdown.markdown(body, extensions=['tables', 'fenced_code', 'sane_lists'])
    counter = [0]

    def figure(match):
        counter[0] += 1
        alt, src = html.unescape(match.group(1)), match.group(2)
        return f'<figure><img src="{src}" alt="{html.escape(alt)}"><figcaption>Figure {counter[0]}. {html.escape(alt)}</figcaption></figure>'

    rendered = re.sub(r'<p><img alt="([^"]*)" src="([^"]*)" ?/?></p>', figure, rendered)
    rendered = re.sub(r'<h2>(.*?)</h2>', lambda m: f'<h2 id="{slug(html.unescape(re.sub("<[^>]+>", "", m.group(1))))}">{m.group(1)}</h2>', rendered)
    toc = '<ol class="toc">' + ''.join(f'<li><a href="#{slug(h)}">{html.escape(h)}</a></li>' for h in headings(text)) + '</ol>'
    toc = re.sub(r'<ol class="toc">(.*)</ol>', lambda m: '<ul class="toc" style="list-style:none;padding:0">' + m.group(1) + '</ul>', toc)
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{html.escape(title)}</title><style>{CSS}</style></head><body><h1>{html.escape(title)}</h1><p class="subtitle">{html.escape(subtitle)}</p><h3>Contents</h3>{toc}{rendered}</body></html>'


def print_pdf(html_path: Path, pdf_path: Path):
    chrome = next((c for c in CHROME_CANDIDATES if c and Path(c).exists()), None)
    if not chrome:
        print('Chrome not found; skipping the PDF.')
        return False
    with tempfile.TemporaryDirectory(prefix='guide-') as profile:
        command = [chrome, '--headless=new', '--disable-gpu', '--no-first-run', f'--user-data-dir={profile}', '--no-pdf-header-footer', f'--print-to-pdf={pdf_path}', html_path.as_uri()]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=240)
    return pdf_path.exists()


# ---------------------------------------------------------------------- DOCX

INLINE = re.compile(r'(\*\*.+?\*\*|`[^`]+`|\*[^*\s][^*]*?\*)')


def add_inline(paragraph, text: str, bold=False, italic=False, size=None):
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith('**') and part.endswith('**') and len(part) > 4:
            run = paragraph.add_run(part[2:-2]); run.bold = True; run.italic = italic
        elif part.startswith('`') and part.endswith('`'):
            run = paragraph.add_run(part[1:-1]); run.font.name = 'Consolas'; run.font.size = Pt(9)
            run._element.rPr.rFonts.set(qn('w:eastAsia'), 'Consolas'); run.bold = bold
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            run = paragraph.add_run(part[1:-1]); run.italic = True; run.bold = bold
        else:
            run = paragraph.add_run(part); run.bold = bold; run.italic = italic
        if size and not (part.startswith('`')):
            run.font.size = Pt(size)


def shade(cell, color: str):
    properties = cell._element.get_or_add_tcPr()
    shading = OxmlElement('w:shd'); shading.set(qn('w:val'), 'clear'); shading.set(qn('w:color'), 'auto'); shading.set(qn('w:fill'), color)
    properties.append(shading)


def repeat_header(row):
    properties = row._tr.get_or_add_trPr()
    flag = OxmlElement('w:tblHeader'); flag.set(qn('w:val'), 'true'); properties.append(flag)


def no_split(row):
    properties = row._tr.get_or_add_trPr()
    flag = OxmlElement('w:cantSplit'); flag.set(qn('w:val'), 'true'); properties.append(flag)


def add_page_number(section):
    paragraph = section.footer.paragraphs[0]; paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run()
    for kind, value in (('begin', None), (None, 'PAGE'), ('end', None)):
        if kind:
            element = OxmlElement('w:fldChar'); element.set(qn('w:fldCharType'), kind)
        else:
            element = OxmlElement('w:instrText'); element.set(qn('xml:space'), 'preserve'); element.text = value
        run._r.append(element)
    run.font.size = Pt(9); run.font.color.rgb = RGBColor(0x6B, 0x7A, 0x77)


def split_row(line: str):
    cells = line.strip().strip('|').split('|')
    return [c.strip() for c in cells]


def build_docx(text: str, docx_path: Path, base: Path):
    document = Document()
    section = document.sections[0]
    section.page_width, section.page_height = Cm(21.0), Cm(29.7)
    section.left_margin = section.right_margin = Cm(2.0)
    section.top_margin, section.bottom_margin = Cm(2.0), Cm(2.0)
    add_page_number(section)
    normal = document.styles['Normal']; normal.font.name = 'Calibri'; normal.font.size = Pt(10.5)
    normal.element.rPr.rFonts.set(qn('w:eastAsia'), 'Calibri')
    normal.paragraph_format.space_after = Pt(6); normal.paragraph_format.line_spacing = 1.15
    for name, size, before in (('Heading 1', 16, 18), ('Heading 2', 12.5, 12)):
        style = document.styles[name]; style.font.name = 'Calibri'; style.font.size = Pt(size); style.font.bold = True; style.font.color.rgb = ACCENT
        style.element.rPr.rFonts.set(qn('w:ascii'), 'Calibri'); style.element.rPr.rFonts.set(qn('w:hAnsi'), 'Calibri')
        style.paragraph_format.space_before = Pt(before); style.paragraph_format.space_after = Pt(5); style.paragraph_format.keep_with_next = True
    caption = document.styles['Caption']; caption.font.size = Pt(9); caption.font.italic = True; caption.font.color.rgb = RGBColor(0x55, 0x64, 0x5F); caption.font.bold = False

    lines = text.splitlines()
    document.core_properties.title = lines[0][2:].strip()
    document.core_properties.author = ''
    title = document.add_paragraph(); title.paragraph_format.space_after = Pt(2)
    run = title.add_run(lines[0][2:].strip()); run.bold = True; run.font.size = Pt(26); run.font.color.rgb = ACCENT
    sub = document.add_paragraph(); add_inline(sub, lines[2].strip(), italic=False)
    for run in sub.runs:
        run.font.color.rgb = RGBColor(0x55, 0x64, 0x5F)
    toc_title = document.add_paragraph(); r = toc_title.add_run('Contents'); r.bold = True; r.font.size = Pt(12.5); r.font.color.rgb = ACCENT
    for heading in headings(text):
        item = document.add_paragraph(); item.paragraph_format.space_after = Pt(1); item.paragraph_format.left_indent = Cm(0.4)
        item.add_run(heading)

    figures = 0
    index = 3
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            index += 1; continue
        if line.startswith('## '):
            heading = document.add_heading(line[3:].strip(), level=1)
            if line[3:].startswith('1.'):
                heading.paragraph_format.page_break_before = True
            index += 1; continue
        if line.startswith('### '):
            document.add_heading(line[4:].strip(), level=2); index += 1; continue
        picture = re.fullmatch(r'!\[(.*?)\]\((.*?)\)', stripped)
        if picture:
            figures += 1
            alt, src = picture.group(1), picture.group(2)
            path = base / src
            from PIL import Image
            with Image.open(path) as image:
                width, height = image.size
            target = 6.3
            if height / width * target > 7.6:
                target = 7.6 * width / height
            paragraph = document.add_paragraph(); paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER; paragraph.paragraph_format.keep_with_next = True; paragraph.paragraph_format.space_after = Pt(2)
            paragraph.add_run().add_picture(str(path), width=Inches(target))
            cap = document.add_paragraph(f'Figure {figures}. {alt}', style='Caption'); cap.alignment = WD_ALIGN_PARAGRAPH.CENTER; cap.paragraph_format.space_after = Pt(10)
            index += 1; continue
        if stripped.startswith('|'):
            rows = []
            while index < len(lines) and lines[index].strip().startswith('|'):
                rows.append(lines[index]); index += 1
            header = split_row(rows[0]); body = [split_row(r) for r in rows[2:]]
            table = document.add_table(rows=1, cols=len(header)); table.style = 'Table Grid'; table.alignment = WD_TABLE_ALIGNMENT.CENTER
            for i, cell_text in enumerate(header):
                cell = table.rows[0].cells[i]; cell.paragraphs[0].paragraph_format.space_after = Pt(2)
                add_inline(cell.paragraphs[0], cell_text, bold=True, size=9.5); shade(cell, 'E6EFEC')
            repeat_header(table.rows[0])
            for row in body:
                cells = table.add_row(); no_split(cells)
                for i, cell_text in enumerate(row):
                    cells.cells[i].paragraphs[0].paragraph_format.space_after = Pt(2)
                    add_inline(cells.cells[i].paragraphs[0], cell_text, size=9.5)
            widths = {2: (4.2, 12.8), 3: (3.6, 6.2, 7.2)}.get(len(header))
            if widths:
                table.autofit = False
                for row in table.rows:
                    for i, w in enumerate(widths):
                        row.cells[i].width = Cm(w)
            document.add_paragraph().paragraph_format.space_after = Pt(2)
            continue
        bullet = re.match(r'^(\s*)- (.*)$', line)
        if bullet:
            level = 2 if len(bullet.group(1)) >= 2 else 1
            paragraph = document.add_paragraph(style='List Bullet 2' if level == 2 else 'List Bullet'); paragraph.paragraph_format.space_after = Pt(3)
            add_inline(paragraph, bullet.group(2)); index += 1; continue
        number = re.match(r'^(\d+)\. (.*)$', line)
        if number:
            paragraph = document.add_paragraph(); paragraph.paragraph_format.left_indent = Cm(0.9); paragraph.paragraph_format.first_line_indent = Cm(-0.6); paragraph.paragraph_format.space_after = Pt(3)
            paragraph.add_run(f'{number.group(1)}.\u00a0\u00a0'); add_inline(paragraph, number.group(2)); index += 1; continue
        paragraph = document.add_paragraph()
        buffer = [stripped]; index += 1
        while index < len(lines) and lines[index].strip() and not re.match(r'^(#|\||- |\d+\. |!\[)', lines[index].strip()) and not lines[index].startswith('  '):
            buffer.append(lines[index].strip()); index += 1
        add_inline(paragraph, ' '.join(buffer))
    document.save(docx_path)
    return figures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--name', default='QSAR-Evo', help='product name used wherever the guide mentions it')
    parser.add_argument('--out', default=str(HERE / 'dist'), help='output folder (Markdown with images, DOCX, PDF)')
    args = parser.parse_args()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    text = load_source(args.name)
    if (out / 'images').exists():
        shutil.rmtree(out / 'images')
    shutil.copytree(HERE / 'images', out / 'images', ignore=shutil.ignore_patterns('steps.json'))
    (out / 'USER-GUIDE.md').write_text(text, encoding='utf8', newline='\n')
    figures = build_docx(text, out / 'User-Guide.docx', out)
    html_path = out / 'User-Guide.html'
    html_path.write_text(build_html(text, args.name, out), encoding='utf8')
    ok = print_pdf(html_path, out / 'User-Guide.pdf')
    html_path.unlink(missing_ok=True)
    print(f'figures: {figures}; pdf: {ok}; out: {out}')


if __name__ == '__main__':
    main()
