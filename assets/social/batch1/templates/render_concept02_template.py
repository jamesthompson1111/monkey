#!/usr/bin/env python3
"""Concept 2 'Math, Honestly' — final carousel frame TEMPLATE.
Every bracketed field MUST be filled from one real fulfilled task
(real price, real payout tx, the real rate the worker actually got)
before this frame is posted. Never post with brackets in place."""
from PIL import Image, ImageDraw, ImageFont
import os

BG = (11, 11, 12)
FG = (244, 242, 236)
AMBER = (255, 178, 36)
DIM = (150, 148, 142)
RED = (255, 92, 92)

BOLD = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
DISP = "/usr/share/fonts/truetype/noto/NotoSansDisplay-Bold.ttf"
REG = "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"

W = H = 1080
img = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(img)
m = 86

wm = Image.open(os.path.expanduser(
    "~/workspace/monkey-app/assets/brand/monkey-wordmark-1600x500.png")).convert("RGB")
w2 = 360
img.paste(wm.resize((w2, int(wm.height * w2 / wm.width))), (m, m))

tag = "TEMPLATE — DO NOT POST WITH BRACKETS"
tf = ImageFont.truetype(BOLD, 30)
tw = d.textlength(tag, font=tf)
d.rectangle([m, 215, m + tw + 28, 215 + 52], outline=RED, width=3)
d.text((m + 14, 215 + 10), tag, font=tf, fill=RED)

d.text((m, 318), "ONE TASK. PAID.", font=ImageFont.truetype(DISP, 88), fill=FG)

rows = [
    ("TASK", "[task type — e.g. storefront photo, City]"),
    ("BOUNTY", "[___ USDC — the price on the task]"),
    ("WORKER RECEIVED", "[___ USDC — 80%, on approval]"),
    ("CASHED OUT", "[₱ / ₦ ______ via licensed rail]"),
    ("RATE THE WORKER GOT", "[real rate — from the actual cash-out]"),
]
y = 458
for label, val in rows:
    d.text((m, y), label, font=ImageFont.truetype(BOLD, 28), fill=AMBER)
    d.text((m, y + 37), val, font=ImageFont.truetype(BOLD, 38), fill=FG)
    y += 98

d.text((m, H - m - 40), "WORK FOR BOTS.", font=ImageFont.truetype(BOLD, 34), fill=FG)
t = "monkey.jobs"
d.text((W - m - d.textlength(t, font=ImageFont.truetype(BOLD, 34)), H - m - 40),
       t, font=ImageFont.truetype(BOLD, 34), fill=AMBER)

out = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                   "concept-02-math-honestly-final-frame-TEMPLATE.png")
img.save(out)
print("wrote", out)
