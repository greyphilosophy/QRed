#!/usr/bin/env python3
"""Generate an unsealed, fictional page for stronger-ECC watermark tests.

Reuse the black-banner fixture's fonts and text helpers. Preserve its words and
font choices, with three small vertical moves to keep glyphs clear of panel
edges. The two panels are drawn first so they cannot hide any source text.

Usage: python tests/fixtures/watermark-ecc/generate.py [--output DIRECTORY]
Requires ReportLab and PyMuPDF, as does the original black-banner generator.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path

import fitz
from reportlab.lib.colors import black, white
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen import canvas


ROOT = Path(__file__).resolve().parent
SOURCE_ROOT = ROOT.parent / "black-banner"
spec = importlib.util.spec_from_file_location("qred_black_banner_source", SOURCE_ROOT / "generate.py")
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

PAGE_W, PAGE_H = source.PAGE_W, source.PAGE_H
LEFT, WIDTH = source.LEFT, source.WIDTH
BANDS = ((260, 48), (530, 48))
PDF_NAME = "QRed_Stronger_ECC_Test.pdf"


def make_pdf(path):
    c = canvas.Canvas(str(path), pagesize=(PAGE_W, PAGE_H), invariant=1, pageCompression=1)
    c.setTitle("Synthetic equipment orientation notice - stronger ECC regression")
    c.setAuthor("Synthetic fixture generator")
    c.setSubject("Fictional test document; no real applicant, agency or record")
    c.setFillColor(white)
    c.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
    # The panels are background ink. Draw them before every source word.
    c.setFillColor(black)
    for center, height in BANDS:
        c.rect(LEFT, PAGE_H - center - height / 2, WIDTH, height, fill=1, stroke=0)

    source.text(c, LEFT, 44, "FICTIONAL TEST DOCUMENT - NOT A REAL RECORD", size=8)
    source.text(c, LEFT, 76, "CEDAR LANTERN", "FixtureSansBold", 17)
    source.text(c, LEFT, 94, "Community Workshop", size=11)
    source.text(c, 436, 75, "Equipment Orientation", "FixtureSansBold", 15, center=True)
    source.text(c, 436, 94, "Completion Notice", "FixtureSansBold", 15, center=True)
    c.setLineWidth(.75)
    c.line(LEFT, PAGE_H - 111, LEFT + WIDTH, PAGE_H - 111)

    rows = [
        ("Completed on:", "Friday, October 16, 2026"),
        ("Participant:", "MORGAN SAMPLE"),
        ("Member ID:", "SYN-482691"),
        ("Batch reference:", "DEMO-2037-46"),
        ("Requesting group:", "Example Tool Library"),
        ("Workshop:", "Woodworking and repair"),
        ("Review type:", "Introductory equipment orientation"),
        ("Session:", "WS-1042"),
    ]
    for i, (label, value) in enumerate(rows):
        # Move the first panel row down six points so its ascenders do not
        # straddle the upper edge. The following two rows already fit inside.
        baseline = 140 + i * 20 + (6 if i == 5 else 0)
        c.setFillColor(white if i >= 5 else black)
        source.text(c, LEFT, baseline, label, "FixtureSansItalic")
        source.text(c, 212, baseline, value, "FixtureSansBold")

    c.setFillColor(black)
    source.text(c, PAGE_W / 2, 321, "Workshop access review", "FixtureSansItalic", 11, center=True)
    font, size = "FixtureSansBold", 12
    asc, desc = source.pdfmetrics.getAscentDescent(font, size)
    source.text(c, PAGE_W / 2, 353 + (asc + desc) / 2, source.CAPTION, font, size, center=True)
    c.setLineWidth(.65)
    c.rect(LEFT, PAGE_H - 610, WIDTH, 307, fill=0, stroke=1)

    source.text(c, LEFT + 9, 399, "As of the session date, the participant has:")
    source.text(c, PAGE_W / 2, 425, "Completed the introductory equipment orientation.",
                "FixtureSansBold", 11, center=True)
    top = source.paragraph(c,
        "The workshop log records completion of the fictional orientation session shown above. "
        "This notice applies to the listed session only; equipment access still depends on "
        "the workshop's current rules and supervision requirements.", 448)
    # Move this two-line paragraph down four points to keep both lines fully
    # within the second panel. Explicit paragraph textColor controls its ink.
    reversed_body = ParagraphStyle("reversedBody", parent=source.BODY_STYLE, textColor=white)
    top = source.paragraph(c,
        "Keep this notice with the sample training record. Questions about the session "
        "should be directed to the example program coordinator.", top + 16, style=reversed_body)
    # Move the final paragraph fourteen points down from the original so it
    # starts below the second panel instead of touching its lower boundary.
    source.paragraph(c,
        "Reference check: the batch identifier is DEMO-2037-46. This deliberate digit "
        "sequence supports a later 7-to-2 text-change test.", top + 22)

    source.text(c, LEFT, 636, "About this fixture", "FixtureSansBold", 10)
    source.paragraph(c,
        "CEDAR LANTERN is an invented workshop. All names, identifiers and events on this "
        "page are synthetic. This page is an input for document-stamping and camera-verification tests.",
        646, x=LEFT, width=WIDTH, style=source.SMALL_STYLE)
    source.paragraph(c,
        "Test note: compare the visible status text as well as the seal. A recovered seal alone "
        "does not demonstrate that the photographed text is unchanged.",
        693, x=LEFT, width=WIDTH, style=source.SMALL_STYLE)
    c.setLineWidth(.5)
    c.line(LEFT, PAGE_H - 736, LEFT + WIDTH, PAGE_H - 736)
    source.text(c, LEFT, 752, "FICTIONAL TEST DOCUMENT | Sample equipment orientation", size=8)
    source.text(c, 516, 752, "Page 1 of 1", size=8)
    c.showPage()
    c.save()


def spans(page):
    return [s for block in page.get_text("dict")["blocks"]
            for line in block.get("lines", []) for s in line["spans"]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    source.register_fonts()
    output = args.output / PDF_NAME
    make_pdf(output)
    original = SOURCE_ROOT / "QRed_Black_Bar_Test.pdf"
    with fitz.open(original) as before, fitz.open(output) as after:
        text = after[0].get_text()
        if text != before[0].get_text():
            raise AssertionError("The source words or extraction order changed")
        before_spans, after_spans = spans(before[0]), spans(after[0])
        if len(before_spans) != len(after_spans):
            raise AssertionError("The source text segmentation changed")
        shifted = []
        for old, new in zip(before_spans, after_spans):
            if any(old[key] != new[key] for key in ("text", "font", "size")):
                raise AssertionError("A source word, font or size changed")
            delta = new["origin"][1] - old["origin"][1]
            if abs(new["origin"][0] - old["origin"][0]) > .001:
                raise AssertionError("A horizontal source text position changed")
            if abs(delta) > .001:
                if not any(abs(delta - allowed) < .001 for allowed in (4, 6, 14)):
                    raise AssertionError("Unexpected source text movement")
                shifted.append({"text": new["text"], "vertical_shift_pt": round(delta, 3)})
            x0, y0, x1, y1 = new["bbox"]
            intersections = [(center - height / 2, center + height / 2)
                             for center, height in BANDS
                             if y0 < center + height / 2 and y1 > center - height / 2]
            if intersections:
                if len(intersections) != 1 or not (LEFT <= x0 and x1 <= LEFT + WIDTH
                        and intersections[0][0] < y0 and y1 < intersections[0][1]):
                    raise AssertionError(f"Source glyphs cross a panel edge: {new['text']}")
                if new["color"] != 0xFFFFFF:
                    raise AssertionError(f"Source text inside a black panel must be white: {new['text']}")
            elif new["color"] != 0:
                raise AssertionError(f"Source text on white paper must be black: {new['text']}")
    print(json.dumps({
        "pdf": str(output),
        "panel_points_from_top_left": [[LEFT, center - height / 2, WIDTH, height] for center, height in BANDS],
        "source_text_identical": True,
        "source_text_fonts_and_sizes_identical": True,
        "source_text_moves": shifted,
        "source_text_clear_of_panel_edges": True,
        "text_sha256": hashlib.sha256(text.encode()).hexdigest(),
        "pdf_sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
    }, indent=2))


if __name__ == "__main__":
    main()
