# Mahjong Dojo — Style & Brand Guide

The visual language for Mahjong Dojo. The ask: a **traditional upscale Hong
Kong mahjong parlour** — traditional tile faces, tea-house motifs, **jade as
the anchor hue**, a refined English face with a Chinese organic feel (not
Western orientalism), and a hint of futurism, so it reads as a traditional
game in the near future.

Everything is inline in `index.html`. There is one `:root` token block that
drives every colour, one self-hosted font, and one ornament family.

## Principles

1. **Jade is the anchor.** The room and felt are a deep jade ramp; the tiles
   sit on it as porcelain ivory.
2. **Brass is the hairline note.** Gold is used only as fine rules, labels and
   the brand sub-line — never as a big surface.
3. **One cool accent marks the live.** A single jade-cyan is reserved for
   what is happening now: active seat, active tab, best/winning tile, focus
   ring, turn indicator.
4. **Restraint.** Motifs appear in at most two places at low opacity and never
   behind body text. The table stays a dark jade parlour.

## Colour tokens

All colours live in the single `:root` block. `tools/check-dojo.mjs` fails on
any `#hex`/`rgb()`/`rgba()` colour literal outside it — the only allowlist is
the `TILE` object in the JS (the SVG tile palette).

| Token | Value | Use |
| --- | --- | --- |
| `--jade-950` | `#07110e` | deepest room/felt, `theme-color` |
| `--jade-925` | `#07100e` | page background |
| `--jade-900` | `#0c1a16` | raised surfaces |
| `--jade-850` / `-875` | `#0a1512` / `#091512` | page background gradient stops |
| `--felt-hi` / `-mid` / `-lo` | `#1f6b56` / `#114b3d` / `#082c25` | table felt radial |
| `--wood-hi` / `-mid` / `-lo` | `#3a3020` / `#1d170e` / `#120e08` | table shell rim |

| Token | Value | Use |
| --- | --- | --- |
| `--porcelain` | `#fcf7ec` | primary text |
| `--muted` | `#c8d7cf` | secondary text |
| `--dim` | `#9fb3a9` | tertiary text |
| `--ink` | `#1b221e` | ink on light tile faces |
| `--tile-ink` | `#252b27` | tile face ink |
| `--ink-deep` / `-2` / `-3` | `#1b160c` / `#1d180d` / `#261b09` | text on brass |

| Token | Value | Use |
| --- | --- | --- |
| `--brass` | `#f0cc84` | the gold note, hairlines, labels |
| `--brass-deep` | `#c99b4f` | deeper brass |
| `--brass-hi` → `--brass-lo-7` | `#ffe5ac` … `#c98e32` | the brass ramp for tab/button/avatar gradients |
| `--brass-text` / `-2` / `-3` | `#ffe4a6` / `#ffd596` / `#f2c38a` | brass-toned text |

| Token | Value | Use |
| --- | --- | --- |
| `--accent` | `#5ad8c6` | **the live accent** (see below) |
| `--jade` | `#63d6a6` | positive / correct / best (drill verdicts) |
| `--red` | `#e35f54` | warning / wrong |
| `--red-deep` | `#b3433b` | deep red |
| `--blue` | `#7fb7e6` | blue signal |

### Suits (traditional red-green-black)

| Token | Value | Suit |
| --- | --- | --- |
| `--suit-wan` / `--suit-red` / `--brand-red` | `#b9382f` | 萬, 中, the brand 中 |
| `--suit-tong` / `--suit-white` | `#215f8c` | 筒, 白板 frame |
| `--suit-suo` / `--suit-green` | `#1f7c58` | 索, 發 |

These match the JS `TILE` object (`TILE.red/blue/green`), so CSS text and SVG
tile art use the same palette.

### Tile body & back

| Token | Value | Use |
| --- | --- | --- |
| `--tile-ivory-hi` / `-mid2` / `-lo2` | `#fcfcf7` / `#f0f0e6` / `#deded0` | porcelain tile face gradient |
| `--tile-lip` / `-2` | `#b6a584` / `#ad9c7b` | tile bottom lip |
| `--tile-back-hi` / `-lo` | `#1e5a49` / `#0f3a2f` | jade tile back |
| `--tile-back-lip` | `#071c16` | tile back lip |

### Lines & radii

| Token | Value | Use |
| --- | --- | --- |
| `--line` | `rgba(240, 210, 150, 0.24)` | brass hairline |
| `--line-2` | `rgba(255, 255, 255, 0.13)` | neutral hairline |
| `--radius-full` | `999px` | pills |
| `--radius-round` | `50%` | circles |

### RGB components

`--X-rgb` triples (`240, 204, 132` etc.) exist for `--brass`, `--white`,
`--black`, `--jade`, `--accent`, `--red` and the jade surfaces, so glows and
overlays are written `rgba(var(--X-rgb), alpha)` and stay token-driven.

## Type scale

- **Display & headings:** LXGW WenKai TC (a Traditional-Chinese Kai face that
  draws Latin and CJK in one file), self-hosted woff2, weights 400 and 700.
  Set on the brand name, page titles, card `h2`s, result title, fan number and
  wall number.
- **Body:** the system sans (`--sans`). Never WenKai for paragraphs.
- **Chinese:** LXGW WenKai TC (`--zh`).
- **Pinyin:** the system sans in italic (a real Latin italic, not WenKai's
  synthesised oblique).

Heading weight is **700** — WenKai bold reads as traditional calligraphic
display, not casual handwriting. The face is subset to exactly the characters
in use (Latin + CJK + punctuation); re-subset `fonts/` if new CJK copy appears.

## Motif rules

The ornament family is the **window lattice (窗花)**, drawn geometrically as
inline-SVG data URIs so no CJK glyph is introduced:

| Token | Pattern | Use |
| --- | --- | --- |
| `--motif-lattice` | square lattice | felt watermark |
| `--motif-diamond` | line + diamond | hairline dividers |
| `--motif-ice` | cracked-ice cross | reserved |

- The felt watermark sits in `.table::before` at **≤8% opacity**.
- Hairline dividers sit on card/section heads (`.fan-group-title`, `.guide-card h2`).
- **Never place a motif behind body text**, and never add a second ornament family.

## Tile rules

- Faces are traditional Hong Kong art in the 60×82 SVG grid: 一筒 is a rosette,
  一索 a sparrow, 白板 a double frame; 2–9 筒 are solid coin pips (blue, red
  centre) and 2–9 索 green sticks (red centre); 萬/字 are WenKai numerals in
  red-green-black.
- The body is a porcelain ivory gradient with a hard bottom lip and a top
  inset highlight. The back is jade with brass diagonal stripes.
- Every face must stay legible at **48px, 24px and 17px** (solid fills, thick
  strokes; no fine detail that vanishes at 17px).

## Live accent

`--accent` (`#5ad8c6`) is reserved for live/active states only:

- `.tab.active`, `.seat.active` (border, glow, avatar)
- `.tile.is-best`, `.tile.hint`, `.tile.win-tile`
- `.icon-btn:focus-visible`
- turn indicators (`.status-line.mine .status-dot`, `.action-idle .dot`)

Contrast on the felt is ≥ 8.6:1 (WCAG AAA). Do not reuse the accent for
decoration, and keep `.tile.is-picked.correct` on `--jade` (positive/correct,
not live).

## Do / Don't

**Do**

- Add any new colour as a `:root` token and reference it with `var()`.
- Keep the accent exclusively for live/active states.
- Keep motifs to the lattice family, at ≤8% opacity, never behind text.
- Give every new CJK character a `GLOSSARY` entry (the check fails otherwise).
- Re-subset `fonts/` when new characters are added.

**Don't**

- Don't hard-code a `#hex` / `rgb()` / `rgba()` outside `:root` (or the JS
  `TILE` object) — the lint fails.
- Don't introduce a second ornament family or a second accent hue.
- Don't set body copy in WenKai TC.
- Don't put the live accent on a non-interactive element.
- Don't add a CJK glyph as decoration without a glossary entry.
