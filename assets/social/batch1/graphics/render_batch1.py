#!/usr/bin/env python3
"""Render Monkey batch-1 static graphics. Brand: bg #0b0b0c, off-white #f4f2ec,
amber #ffb224, MONKEY + amber dot wordmark. Run: python3 render_batch1.py

City Board counts are REAL: concept10() fetches them live from
GET https://monkey.jobs/api/waitlist (override with MONKEY_WAITLIST_URL,
e.g. http://localhost:3100/api/waitlist for a local server). If the
endpoint is unreachable the board renders with the last-resort zeros
below and says so loudly — never invent a number."""
from PIL import Image, ImageDraw, ImageFont
import json
import os
import urllib.request
from datetime import date

BG = (11, 11, 12)
FG = (244, 242, 236)
AMBER = (255, 178, 36)
DIM = (150, 148, 142)

BOLD = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
DISP = "/usr/share/fonts/truetype/noto/NotoSansDisplay-Bold.ttf"
REG = "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"

HERE = os.path.dirname(os.path.abspath(__file__))
WORDMARK = os.path.expanduser("~/workspace/monkey-app/assets/brand/monkey-wordmark-1600x500.png")
AVATAR = os.path.expanduser("~/workspace/monkey-app/assets/brand/monkey-avatar-1024.png")


def font(path, size):
    return ImageFont.truetype(path, size)


def wrap(draw, text, fnt, max_w):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if draw.textlength(t, font=fnt) <= max_w:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def paste_wordmark(img, x, y, width):
    wm = Image.open(WORDMARK).convert("RGB")
    h = int(wm.height * width / wm.width)
    img.paste(wm.resize((width, h)), (x, y))
    return h


def footer(draw, W, H, margin, size=34):
    draw.text((margin, H - margin - size - 6), "WORK FOR BOTS.", font=font(BOLD, size), fill=FG)
    t = "monkey.jobs"
    draw.text((W - margin - draw.textlength(t, font=font(BOLD, size)), H - margin - size - 6),
              t, font=font(BOLD, size), fill=AMBER)


# ---------- Concept 7: The Feed Is Public ----------
def concept7(W, H, name):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    m = int(W * 0.075)
    paste_wordmark(img, m, m, int(W * 0.34))
    landscape = H < W
    big = font(DISP, int(W * (0.098 if landscape else 0.115)))
    y = int(H * (0.235 if landscape else 0.34))
    step = int(W * (0.118 if landscape else 0.135))
    for line in ["DON'T TRUST US.", "OPEN THE FEED."]:
        d.text((m, y), line, font=big, fill=FG)
        y += step
    sub = font(REG, int(W * (0.030 if landscape else 0.036)))
    body = ("Every task on the feed is backed by money already locked in escrow. "
            "If it isn't backed, it isn't there. Check it yourself.")
    y += int(H * 0.02)
    for line in wrap(d, body, sub, W - 2 * m):
        d.text((m, y), line, font=sub, fill=DIM)
        y += int(W * (0.042 if landscape else 0.05))
    footer(d, W, H, m)
    img.save(os.path.join(HERE, name))
    print("wrote", name)


# ---------- Concept 3: No Deposit. Ever. ----------
def concept3(W, H, name):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    m = int(W * 0.08)
    av = Image.open(AVATAR).convert("RGB")
    s = int(W * 0.16)
    img.paste(av.resize((s, s)), (m, m))
    big = font(DISP, int(W * 0.145))
    y = int(H * (0.30 if H > W else 0.21))
    d.text((m, y), "NO DEPOSIT.", font=big, fill=FG)
    y += int(W * 0.165)
    d.text((m, y), "EVER.", font=big, fill=AMBER)
    y += int(W * (0.24 if H > W else 0.20))
    sub = font(REG, int(W * 0.040))
    body = ('Any "job" that asks you to pay first is not a job. '
            "Monkey never asks you to pay to work. The money is locked before the task appears.")
    for line in wrap(d, body, sub, W - 2 * m):
        d.text((m, y), line, font=sub, fill=DIM)
        y += int(W * 0.058)
    footer(d, W, H, m)
    img.save(os.path.join(HERE, name))
    print("wrote", name)


# ---------- Concept 10: City Board ----------
# REAL waitlist counts from GET /api/waitlist (monkey_waitlist table).
# The four launch metros are matched case-insensitively against the
# endpoint's city names; a metro with no rows yet is a genuine 0.
LAUNCH_METROS = ["METRO MANILA", "CEBU", "LAGOS", "ABUJA"]
WAITLIST_URL = os.environ.get("MONKEY_WAITLIST_URL",
                              "https://monkey.jobs/api/waitlist")


def fetch_city_counts():
    try:
        req = urllib.request.Request(WAITLIST_URL,
                                     headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read())
        by_city = {c["city"].strip().upper(): c["count"]
                   for c in data.get("cities", [])}
        counts = [(m, by_city.get(m, 0)) for m in LAUNCH_METROS]
        print(f"city counts from {WAITLIST_URL}: {counts}")
        return counts
    except Exception as e:  # never fabricate: zeros + a loud warning
        print(f"WARNING: waitlist endpoint unreachable ({e}); "
              "rendering genuine zeros")
        return [(m, 0) for m in LAUNCH_METROS]


def concept10(name=None):
    CITY_COUNTS = fetch_city_counts()
    CITY_BOARD_DATE = date.today().strftime("%b %d, %Y").upper()
    if name is None:
        name = f"concept-10-city-board-{date.today().isoformat()}.png"
    W, H = 1200, 1200
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    m = 90
    paste_wordmark(img, m, m, 400)
    d.text((m, 300), "CITY BOARD", font=font(DISP, 92), fill=FG)
    d.text((m, 408), CITY_BOARD_DATE + "  ·  WEEK 1 — THE BOARD JUST OPENED",
           font=font(BOLD, 34), fill=AMBER)
    y = 520
    rowf, numf = font(BOLD, 52), font(DISP, 80)
    for city, n in CITY_COUNTS:
        d.text((m, y), city, font=rowf, fill=FG)
        ns = str(n)
        d.text((W - m - d.textlength(ns, font=numf), y - 20), ns, font=numf, fill=AMBER)
        d.text((m, y + 66), "workers ready", font=font(REG, 29), fill=DIM)
        y += 112
        d.line([(m, y - 8), (W - m, y - 8)], fill=(45, 45, 48), width=2)
    d.text((m, H - 208),
           "First backed tasks land where the board fills.",
           font=font(BOLD, 38), fill=FG)
    footer(d, W, H, m)
    img.save(os.path.join(HERE, name))
    print("wrote", name)


if __name__ == "__main__":
    concept7(1600, 900, "concept-07-feed-is-public-1600x900.png")
    concept7(1080, 1080, "concept-07-feed-is-public-1080x1080.png")
    concept3(1080, 1350, "concept-03-no-deposit-ever-1080x1350.png")
    concept3(1080, 1080, "concept-03-no-deposit-ever-1080x1080.png")
    concept10()
