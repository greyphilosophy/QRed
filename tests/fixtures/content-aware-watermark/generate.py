"""Generate an entirely fictional optical calibration page, without input files."""
import argparse
import random
from pathlib import Path
from reportlab.lib.colors import Color, black
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas


def generate(output, pitch=8, stroke=4.5, phase=2, rows=34, panel_width=210):
    output.parent.mkdir(parents=True, exist_ok=True)
    c = Canvas(str(output), pagesize=(612, 792), pageCompression=1, invariant=1)
    c.setTitle("Fictional asymmetric optical calibration worksheet")
    c.setAuthor("QRed public synthetic fixture")
    c.setSubject("Invented measurements and vector artwork; no person or real equipment")

    def text(value, x, top, size=9, font="Helvetica"):
        c.setFillColor(black)
        c.setFont(font, size)
        c.drawString(x, 792-top-size*.8, value)

    def paragraph(value, x, top, width, size=9, leading=12):
        line=""
        for word in value.split():
            trial=(line+" "+word).strip()
            if stringWidth(trial,"Helvetica",size)>width:
                text(line,x,top,size);top+=leading;line=word
            else:line=trial
        if line:text(line,x,top,size);top+=leading
        return top

    text("SYNTHETIC OPTICAL LAB - CALIBRATION", 72, 40, 14, "Helvetica-Bold")
    text("Pattern A: fixed horizontal bars", 72, 70, 9, "Helvetica-Bold")
    # Fixed page-space foreground, independent of watermark modules and data.
    left, right, top, bottom = 71.5, 71.5+panel_width, 82.5, 369
    c.setFillColor(Color(18/255,18/255,18/255))
    start=top-phase
    while start<bottom:
        upper=max(top,start);lower=min(bottom,start+stroke)
        if lower>upper:c.rect(left,792-lower,right-left,lower-upper,fill=1,stroke=0)
        start+=pitch
    text("Invented sample inventory", 324, 70, 10, "Helvetica-Bold")
    rng=random.Random(727003)
    for i in range(24):
        a,b,d=[rng.randrange(1000,9999) for _ in range(3)]
        text(f"Unit {i+1:02}: {a}-{b}-{d}   rev {rng.randrange(10,99)}",324,87+i*11,8.8)
    text("All values below are fictional training measurements.",72,411,10,"Helvetica-Bold")
    for x in [72,324]:text("RUN   PRESSURE   FLOW   TEMP.   REF.",x,429,8,"Helvetica-Bold")
    for i in range(rows):
        column=i//17;line=i%17
        x=72+column*252
        value=f"{i+1:02}  {rng.randrange(100,999)/10:4.1f} kPa  {rng.randrange(100,999)/10:4.1f} L/m  {rng.randrange(100,999)/10:4.1f} C  {rng.randrange(10000,99999)}"
        text(value,x,447+line*12,8.4)
    paragraph("This worksheet is an invented source for repeatable document sealing tests. The horizontal pattern deliberately occupies one quadrant. Compare every identifier and measurement with the authenticated record. No equipment, employee, organization, inspection approval, access right, or certification is represented.",72,665,468,9,12)
    text("FICTIONAL TEST DOCUMENT - NOT AN EQUIPMENT CERTIFICATE",72,737,8,"Helvetica-Bold")
    text("Page 1 of 1",500,748,8)
    c.showPage();c.save()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,default=Path(__file__).with_name("QRed_Asymmetric_Calibration.pdf"))
    parser.add_argument("--pitch",type=float,default=8)
    parser.add_argument("--stroke",type=float,default=4.5)
    parser.add_argument("--phase",type=float,default=2)
    parser.add_argument("--rows",type=int,default=34)
    parser.add_argument("--panel-width",type=float,default=210)
    args=parser.parse_args();generate(args.output,args.pitch,args.stroke,args.phase,args.rows,args.panel_width)
    print(args.output)
