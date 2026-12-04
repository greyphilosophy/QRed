#!/usr/bin/env python3
"""Generate wholly fictional, unsealed inputs for the sealing-to-OCR gate.

Requires reportlab, Pillow and PyMuPDF. The PDFs embed Liberation Sans and the
logo is drawn here from original shapes; no private document or agency artwork
is read. Run from the repository root: python3 tests/fixtures/sealing-ocr/generate.py
"""
from pathlib import Path
import hashlib
import json

import fitz
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.colors import black, white, Color
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent
FONT_ROOT = next((p for p in [Path('/usr/share/fonts/truetype/liberation'),
                            Path('/usr/share/fonts/truetype/liberation2')]
                  if (p/'LiberationSans-Regular.ttf').exists()), None)
if FONT_ROOT is None:
    raise RuntimeError('Install Liberation Sans to regenerate these embedded-font fixtures.')
for name, suffix in [('FixtureSans','Regular'), ('FixtureBold','Bold'), ('FixtureItalic','Italic')]:
    pdfmetrics.registerFont(TTFont(name, str(FONT_ROOT/f'LiberationSans-{suffix}.ttf')))

WIDTH, HEIGHT = 612, 792


def draw_text(c, x, top_baseline, text, size=11, font='FixtureSans', color=black):
    c.setFillColor(color)
    c.setFont(font, size)
    c.drawString(x, HEIGHT-top_baseline, text)


def logo(illustrated):
    image = Image.new('RGB', (780, 300 if illustrated else 140), 'white')
    d = ImageDraw.Draw(image)
    bold = ImageFont.truetype(str(FONT_ROOT/'LiberationSans-Bold.ttf'), 50)
    regular = ImageFont.truetype(str(FONT_ROOT/'LiberationSans-Regular.ttf'), 48)
    italic = ImageFont.truetype(str(FONT_ROOT/'LiberationSans-Italic.ttf'), 38)
    if not illustrated:
        d.text((22, 35), 'HARBOR WORKSHOP', font=bold, fill='black')
        return image
    # Original fictional lantern-and-tool pictogram, deliberately adjacent to
    # three short rows of graphic lettering. These are pixels, not PDF text.
    d.ellipse((42, 18, 102, 78), outline='black', width=13)
    d.line([(72, 78), (72, 210)], fill='black', width=17)
    d.line([(23, 100), (131, 100)], fill='black', width=17)
    d.line([(72, 144), (22, 230)], fill='black', width=15)
    d.line([(72, 144), (127, 230)], fill='black', width=15)
    d.line([(150, 78), (150, 225)], fill='black', width=13)
    d.arc((123, 21, 177, 94), 0, 300, fill='black', width=12)
    d.text((205, 43), 'Harbor Workshop', font=bold, fill='black')
    d.text((205, 100), 'Equipment Services', font=regular, fill='black')
    d.line([(16, 247), (758, 247)], fill='black', width=3)
    d.text((190, 253), 'Learning by doing', font=italic, fill='black')
    return image


def make_pdf(path, illustrated):
    c = canvas.Canvas(str(path), pagesize=(WIDTH, HEIGHT), invariant=1, pageCompression=1)
    c.setTitle('Fictional workshop notice - sealing OCR acceptance input')
    c.setAuthor('QRed synthetic fixture generator')
    c.setSubject('Original fictional test data; no real person, agency or private source')
    c.setFillColor(white)
    c.rect(0, 0, WIDTH, HEIGHT, fill=1, stroke=0)
    image = logo(illustrated)
    image_path = ROOT/('illustrated-logo.png' if illustrated else 'clear-logo.png')
    image.save(image_path)
    if illustrated:
        c.drawImage(ImageReader(image), 32, HEIGHT-130, width=210, height=81)
        draw_text(c, 320, 73, 'Equipment Orientation', 15, 'FixtureBold')
        draw_text(c, 344, 93, 'Completion Notice', 15, 'FixtureBold')
        draw_text(c, 32, 31, 'FICTIONAL WORKSHOP RECORD - TEST INPUT', 8)
    else:
        c.drawImage(ImageReader(image), 54, HEIGHT-100, width=390, height=70)
        draw_text(c, 54, 145, 'Equipment Orientation Notice', 20, 'FixtureBold')
        draw_text(c, 54, 175, 'Fictional test record', 14)

    left = 42 if illustrated else 54
    year_top = 200 if illustrated else 220
    size = 12 if illustrated else 18
    draw_text(c, left, year_top, 'Year:', size, 'FixtureBold')
    draw_text(c, 205, year_top, '2037', size, 'FixtureBold')
    draw_text(c, left, year_top+28, 'Record:', size)
    draw_text(c, 205, year_top+28, 'SAMPLE 482691', size, 'FixtureBold')
    draw_text(c, left, year_top+56, 'Participant:', size)
    draw_text(c, 205, year_top+56, 'MORGAN EXAMPLE', size, 'FixtureBold')
    draw_text(c, left, year_top+84, 'Workshop:', size)
    draw_text(c, 205, year_top+84, 'Woodworking basics', size, 'FixtureBold')

    banner = [42, 334, 528, 28]
    c.setFillColor(black)
    c.rect(banner[0], HEIGHT-banner[1]-banner[3], banner[2], banner[3], fill=1, stroke=0)
    c.setFont('FixtureBold', 15)
    c.setFillColor(white)
    c.drawCentredString(WIDTH/2, HEIGHT-353, 'Orientation Complete')
    draw_text(c, left, 404, 'Safety briefing completed.', 13 if illustrated else 18)
    draw_text(c, left, 438, 'Supervision is required for all equipment.', 12 if illustrated else 16)

    if illustrated:
        body = [
            'This fictional notice records completion of an introductory workshop session.',
            'The training coordinator checked the example attendance sheet and practice log.',
            'Equipment access remains subject to the posted workshop rules and supervision.',
            'Bring this record to the tool desk when arranging a practice appointment.',
            'The participant reviewed safe handling, protective clothing and emergency stops.',
            'A separate demonstration is required before using unfamiliar powered equipment.',
            'This notice does not replace an instructor or authorize unsupervised work.',
            'The workshop can schedule a refresher lesson when a participant requests one.',
            'All names, numbers and organizations on this page are invented test data.',
            'The logo above is original fixture artwork with independently readable lettering.',
        ]
        for i, line in enumerate(body):
            draw_text(c, left, 478+i*15, line, 10.5)
        contact = 'help@harbor.example'
        draw_text(c, left, 651, 'Contact:', 10)
        draw_text(c, 91, 651, contact, 9, color=Color(0, 0, .8))
        c.setStrokeColor(Color(0, 0, .8)); c.setLineWidth(.55)
        c.line(91, HEIGHT-653, 91+pdfmetrics.stringWidth(contact, 'FixtureSans', 9), HEIGHT-653)
        draw_text(c, left, 727, 'Use the visible wording when checking this fictional document.', 10)
    else:
        draw_text(c, left, 492, 'All details on this page are fictional.', 16)
        draw_text(c, left, 526, 'Keep this notice with the sample record.', 16)
        draw_text(c, left, 610, 'Contact the workshop coordinator.', 16)
    draw_text(c, left, 760, 'Fictional test document', 9)
    c.showPage(); c.save()
    return {
        'pdf': path.name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
        'pageWidth': WIDTH, 'pageHeight': HEIGHT, 'pageCount': 1,
        'graphicPhrases': ['Harbor Workshop', 'Equipment Services', 'Learning by doing'] if illustrated else ['HARBOR WORKSHOP'],
        'year': {'expected':'2037','observed':'2032','x':205,'baselineFromTop':year_top,'fontSize':size,'font':'Helvetica-Bold','box':[202,year_top-size-2,60,size+7]},
        'banner': {'expected':'Orientation Complete','observed':'Orientation Incomplete','box':banner,'baselineFromTop':353,'fontSize':15},
        'removedLine': {'expected':'Safety briefing completed.','box':[left-2,384,365,26]},
        'addition': {'observed':'Additional access approved','x':left,'baselineFromTop':690,'fontSize':14,'box':[left-2,672,400,24]},
    }


def identifier_page(c, email):
    c.setFillColor(white)
    c.rect(0, 0, WIDTH, HEIGHT, fill=1, stroke=0)
    draw_text(c, 32.184, 31, 'FICTIONAL WORKSHOP RECORD - OCR PROBE', 8)
    for baseline, label, size, font in [
        (110, 'Quarry Workshop', 22, 'FixtureBold'), (154, 'Equipment orientation record', 18, 'FixtureBold'),
        (220, 'Year: 2037', 15, 'FixtureSans'), (252, 'Record: SAMPLE 482691', 15, 'FixtureSans'),
        (284, 'Participant: MORGAN EXAMPLE', 15, 'FixtureSans'), (340, 'Orientation Complete', 17, 'FixtureBold'),
        (404, 'Safety briefing completed.', 13, 'FixtureSans'), (438, 'Supervision is required for all equipment.', 12, 'FixtureSans'),
        (492, 'All names and details on this page are fictional.', 11, 'FixtureSans'),
        (526, 'Keep this notice with the sample record.', 11, 'FixtureSans'),
    ]:
        draw_text(c, 42, baseline, label, size, font)
    for baseline, label in [
        (640.6, 'Please keep this fictional training record for future workshop appointments.'),
        (653.8, 'A coordinator can explain the sample schedule, registration and safety requirements.'),
        (667.008, 'For questions regarding this fictional workshop record, please email '),
    ]:
        draw_text(c, 32.184, baseline, label, 10.999)
    x, baseline, size = 364.5, 667.008, 8.5
    blue = Color(0, 0, .8)
    draw_text(c, x, baseline, email, size, color=blue)
    width = pdfmetrics.stringWidth(email, 'FixtureSans', size)
    c.setStrokeColor(blue); c.setLineWidth(.55)
    c.line(x, HEIGHT-baseline-.5, x+width, HEIGHT-baseline-.5)
    draw_text(c, 32.184, 680.2, 'This address is reserved for examples and does not belong to a real organization.', 10.999)
    draw_text(c, 42, 727, 'Use the visible wording when checking this fictional document.', 10)
    draw_text(c, 42, 760, 'Fictional test document', 9)
    c.showPage()
    return [x-1, baseline-size-1, width+2, size+4]


def make_identifier_pdf(path, emails):
    c = canvas.Canvas(str(path), pagesize=(WIDTH, HEIGHT), invariant=1, pageCompression=1)
    c.setTitle('Fictional workshop record - underlined email OCR probe')
    c.setAuthor('QRed fictional email probe generator')
    c.setSubject('Wholly fictional original test data; no private document inputs')
    boxes = [identifier_page(c, email) for email in emails]
    c.save()
    return boxes, hashlib.sha256(path.read_bytes()).hexdigest()


ROOT.mkdir(parents=True, exist_ok=True)
fixtures={}
for key, illustrated, name in [('clear',False,'QRed_Clear_Control.pdf'),('illustrated',True,'QRed_Illustrated_Notice.pdf')]:
    path=ROOT/name
    fixtures[key]=make_pdf(path,illustrated)
    with fitz.open(path) as doc:
        doc[0].get_pixmap(matrix=fitz.Matrix(1.5,1.5),alpha=False).save(ROOT/(path.stem+'-preview.png'))
# Draw every edit independently with the same public font and underline.
# The acceptance test copies only this panel onto the originally sealed PDF.
identifier = 'cquinn7@quarry.example'
edits = {'digit': 'cquinn2@quarry.example', 'domain': 'cquinn7@quartz.example',
         'localPart': 'rquinn7@quarry.example', 'alias': 'cquinnz@quarry.example',
         'removal': '', 'addition': identifier+' VOID'}
original = ROOT/'QRed_Identifier_Control.pdf'
atlas = ROOT/'QRed_Identifier_Edits.pdf'
boxes, original_hash = make_identifier_pdf(original, [identifier]); original_box = boxes[0]
edit_boxes, atlas_hash = make_identifier_pdf(atlas, list(edits.values()))
fixtures['identifier'] = {'pdf': original.name, 'sha256': original_hash, 'pageWidth': WIDTH, 'pageHeight': HEIGHT,
    'pageCount': 1, 'email': identifier, 'originalBox': original_box,
    'editPdf': atlas.name, 'editSha256': atlas_hash,
    'edits': {key: {'page': i+1, 'observed': value,
                    'box': [original_box[0], original_box[1], max(original_box[2], edit_boxes[i][2]), original_box[3]]}
              for i, (key, value) in enumerate(edits.items())}}
manifest={'version':1,'provenance':'Entirely fictional; generated from this script and Liberation Sans. No private PDF, OCR transcript or pixels are used.','coordinateSystem':'PDF points from top-left, except baselineFromTop which is a top-relative text baseline.','fixtures':fixtures}
(ROOT/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps(manifest,indent=2))
