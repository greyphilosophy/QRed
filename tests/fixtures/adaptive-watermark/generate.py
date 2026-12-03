"""Create a deterministic, wholly fictional dense-letter watermark fixture.

Run from any directory. ReportLab's invariant mode fixes timestamps and IDs.
All wording and vector artwork are invented here; no uploaded PDF is read.
"""

import argparse
from pathlib import Path

from reportlab.lib.colors import black, white
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas


def generate(output):
    output.parent.mkdir(parents=True, exist_ok=True)
    canvas = Canvas(str(output), pagesize=(612, 792), pageCompression=1, invariant=1)
    canvas.setTitle("Fictional workshop equipment readiness notice")
    canvas.setAuthor("QRed synthetic test fixture")

    def text(value, x, top, size=10, font="Helvetica"):
        canvas.setFillColor(black)
        canvas.setFont(font, size)
        canvas.drawString(x, 792 - top - size * .8, value)

    def centered(value, x, top, width, size=10, font="Helvetica"):
        text(value, x + (width - stringWidth(value, font, size)) / 2, top, size, font)

    def paragraph(value, x, top, width, size=10, leading=13):
        line, count = "", 0
        for word in value.split():
            candidate = (line + " " + word).strip()
            if stringWidth(candidate, "Helvetica", size) > width:
                text(line, x, top + count * leading, size)
                count += 1
                line = word
            else:
                line = candidate
        if line:
            text(line, x, top + count * leading, size)
            count += 1
        return top + count * leading

    # Invented geometric workshop mark, intentionally crossing the top-left QR.
    canvas.setFillColor(black)
    for index in range(5):
        canvas.roundRect(34 + index * 15, 792 - 103 + index * 9,
                         12, 54 - index * 6, 3, fill=1, stroke=0)
    canvas.setStrokeColor(black)
    canvas.setLineWidth(3)
    canvas.circle(73, 792 - 60, 24, fill=0, stroke=1)
    text("CEDAR HARBOR", 120, 48, 9, "Helvetica-Bold")
    text("WORKSHOP LAB", 120, 62, 9, "Helvetica-Bold")
    text("Fictional test organization", 33, 112, 8)
    centered("Equipment Readiness Review", 260, 65, 315, 15, "Helvetica-Bold")
    centered("SYNTHETIC DOCUMENT - DEMO ONLY", 240, 88, 335, 9)

    fields = [
        ("Prepared on", "November 21, 2026"),
        ("Project", "ORCHARD FAN ASSEMBLY"),
        ("Reference", "LAB-602-1739"),
        ("Batch identifier", "A17-C83-D25-F46"),
        ("Unit serial", "ZX-1956-4827-6031"),
        ("Review group", "North pier demonstration team"),
        ("Test route", "Bench D / cool-air circuit"),
        ("Inspection class", "Training hardware, no real equipment"),
    ]
    for index, (label, value) in enumerate(fields):
        text(label + ":", 33, 137 + index * 18, 10, "Helvetica-Oblique")
        text(value, 183, 137 + index * 18, 10, "Helvetica-Bold")

    canvas.setLineWidth(.5)
    canvas.rect(30, 792 - 536, 528, 253, fill=0, stroke=1)
    centered("Demonstration outcome", 30, 288, 528, 11, "Helvetica-Oblique")
    canvas.setFillColor(black)
    canvas.rect(30, 792 - 325.25, 528, 20.25, fill=1, stroke=0)
    canvas.setFillColor(white)
    canvas.setFont("Helvetica-Bold", 11)
    status = "READY FOR LAB TEST"
    canvas.drawString(30 + (528 - stringWidth(status, "Helvetica-Bold", 11)) / 2,
                      792 - 319, status)

    body = [
        "The demonstration unit completed the listed bench checks under the recorded laboratory conditions.",
        "This notice describes a fictional test record. No workshop, customer, employee, or appliance is represented by this sample.",
        "During the exercise, reviewers compare each printed measurement with the reference worksheet. Differences in dates, serial numbers, units, or status wording must remain visible even when a watermark crosses the text.",
        "The trainee should inspect the housing, label position, cable guide, and fastener count before starting the next step. The record can be reused for optical tests without creating a genuine equipment certificate.",
    ]
    y = 343
    for value in body:
        y = paragraph(value, 33, y, 519, 10, 13) + 8

    lower = [
        "About this laboratory exercise: The Cedar Harbor Workshop Lab is an invented organization used only for repeatable document tests. Its members, site references, serial numbers, and procedures are fictional. The notice contains ordinary paragraphs, a geometric mark, an opaque status bar, and small printed labels to exercise optical recovery across different kinds of original ink.",
        "A successful barcode read establishes which signed demonstration record was recovered. It does not establish that equipment exists, that a person approved a real inspection, or that a physical process was safe. Readers should compare the visible page with the authenticated reference and review every reported discrepancy using the original pixels.",
        "Handling note: Keep this demonstration in the test collection. Print at actual size for a paper trial, retain all four page edges in a photograph, and avoid enhancement filters. Report the scanner result together with the relevant image dimensions and printer settings. This page grants no access, permission, qualification, warranty, or certification.",
    ]
    y = 552
    for value in lower:
        y = paragraph(value, 33, y, 524, 10.3, 12.8) + 7
    assert y < 744, "The fictional paragraphs must stay inside the printed page"
    text("END OF SYNTHETIC WORKSHOP NOTICE", 33, 755, 8, "Helvetica-Bold")
    text("Page 1 of 1", 520, 779, 8)
    canvas.showPage()
    canvas.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path,
                        default=Path(__file__).with_name("QRed_Dense_Workshop_Notice.pdf"))
    arguments = parser.parse_args()
    generate(arguments.output)
    print(arguments.output)
