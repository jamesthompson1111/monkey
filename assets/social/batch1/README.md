# Monkey — Social Batch 1 (produced Dec 23, 2026)

Production output for the EM social playbook
(`~/workspace/monkey-app/notes/em-social-playbook.md`). Brand: bg #0b0b0c,
off-white #f4f2ec, amber #ffb224, MONKEY + amber dot.

**Clean rule (Jim): real numbers only.** The only stat Monkey ever quotes
is fulfilled tasks. Nothing in this folder contains a fake number, a fake
testimonial, or an earnings promise. Every caption claim is true of the
live product today (verified against monkey.jobs, Dec 23, 2026): wallet
sign-in / passkey account creation, USDC on Base, 20% fee inside the
bounty (worker receives 80%, shown before claiming), public feed is
backed-only — a task appears only after its escrow is locked.

## Finished — ready to post (as soon as accounts exist)

| File | What it is |
|---|---|
| `graphics/concept-07-feed-is-public-1600x900.png` | Concept 7 static, X size — "DON'T TRUST US. OPEN THE FEED." |
| `graphics/concept-07-feed-is-public-1080x1080.png` | Concept 7 static, FB/IG square |
| `graphics/concept-03-no-deposit-ever-1080x1350.png` | Concept 3 designed text graphic, portrait (TikTok/IG) — graphic version of the day-one video concept |
| `graphics/concept-03-no-deposit-ever-1080x1080.png` | Concept 3 graphic, square (FB/X) |
| `graphics/concept-10-city-board-2026-12-23.png` | Concept 10 City Board with the real Dec 23, 2026 counts: Metro Manila 0, Cebu 0, Lagos 0, Abuja 0 — the board just opened and the graphic says so |
| `graphics/render_batch1.py` | Regenerates all graphics. For the weekly City Board: counts are fetched live from `GET https://monkey.jobs/api/waitlist` (the `monkey_waitlist` table; override the source with `MONKEY_WAITLIST_URL`) and the date is today — no hand-editing |
| `captions.md` | Finished captions + hashtags for all 10 concepts × X / TikTok / Instagram / Facebook, PH first, NG variant per concept. READY captions post as written; TEMPLATE captions ship only with brackets filled from a real task |

## Templates — ready, ship only with real values

| File | What it is |
|---|---|
| `templates/concept-02-math-honestly-final-frame-TEMPLATE.png` | Concept 2 carousel final frame with bracketed fields + on-image "TEMPLATE — DO NOT POST WITH BRACKETS" tag. Rendered by `templates/render_concept02_template.py` |
| `templates/concept-04-template.md` | Concept 4 fill-in card + do-not-ship checklist (Script B structure). No testimonial has been written or implied — the file is brackets only |

## Production plan — ready to execute

| File | What it is |
|---|---|
| `shot-list.md` | One-session shot list for concepts 1, 4, 6, 8, shot in the order 8 → 1 → 6 → 4 with one real worker + one real backed task: exact shots in order, devices, must-show verification elements, fail conditions, blur list, and the post-session number check |

## What waits, and on what

| Waiting item | Blocked on |
|---|---|
| **All posting** (incl. finished graphics + READY captions) | Social accounts existing under the final handle — X signup gated on Jim's face-verification check; IG/TikTok to be created by Jim in-app (per `social-stack-packet.md`) |
| **Concept 10 post** (graphic + captions are finished) | Nothing — waitlist capture is LIVE on monkey.jobs (Dec 23, 2026): a "No tasks in your city yet?" block under the feed posts to `POST /api/waitlist`, and `GET /api/waitlist` serves the real per-city counts the board renders from |
| **Concepts 1, 4, 6, 8 footage** | First real backed tasks fulfilled in a launch metro (Metro Manila / Cebu / Lagos / Abuja) + a consenting real worker — then one session per `shot-list.md` |
| **Concept 2 carousel** | The same first fulfilled task: frames 1–3 are its real feed screenshot, proof photo, and payout tx; frame 4 is the template above, filled |
| **Concept 5 montage** | Real street clips of the four task types — reserve footage is captured during the first session's outing (shot-list §5); no stock, ever |
| **Taglish (PH) and Pidgin (NG) caption variants** | A local human writer per market (playbook §6.6 — never machine-translated). Slots are marked in `captions.md`; English masters are final |
| **Concepts 3, 7, 9 videos** | Nothing but accounts — scripts are in the playbook (§3, Scripts A–C + concept table) and captions here are READY |

## Regenerating graphics

```bash
python3 graphics/render_batch1.py            # concepts 3, 7, 10
python3 templates/render_concept02_template.py
```
Fonts: Noto Sans / Noto Sans Display Bold. Brand source assets:
`~/workspace/monkey-app/assets/brand/`.
