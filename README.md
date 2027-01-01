# Mahjong Dojo — Hong Kong Old Style

**Live:** https://mahjong-dojo-two.vercel.app  
**Source:** https://github.com/Cakefiltration/mahjong-dojo

A self-contained practice site for Hong Kong mahjong: full four-player hands against three AI opponents, discard drills, wait quizzes, a strategy-drill mode, a searchable Chinese term library, a fan guide, and live coach hints.

**Everything is in `index.html`** — HTML, CSS, JavaScript, SVG tiles, and the favicon are inline. There is no build step and no framework. The game itself runs entirely client-side; the optional profile, saved-stats and friends features sync through a hosted Supabase backend (see **Accounts & privacy** below).

Stats and settings are cached in the browser with `localStorage`; when you sign in they also sync to your profile.

## Brand & style

The visual language is documented in **[`STYLE.md`](STYLE.md)** — the jade anchor hue, porcelain ivory tiles, the brass hairline note, the single jade-cyan live accent, the LXGW WenKai TC display face, and the window-lattice motif rules. It also lists the do/don't for keeping the one `:root` token block and the colour lint green.

## Run it locally

```bash
cd ~/Code/mahjong-dojo
python3 -m http.server 8080
# open http://localhost:8080
```

Or just double-click `index.html`.

## Dev checks

One command validates the whole site:

```bash
node tools/check-dojo.mjs
```

It exits 0 only when all five invariants hold:

- **Jargon gate** — no user-visible string still says the Japanese-derived `shanten`, `tenpai` or `ukeire`.
- **Glossary coverage** — every CJK token in `index.html` is covered by `GLOSSARY`, `FAN_GUIDE`, or the numeral allowlist.
- **Pinyin presence** — every glossary and fan entry has a non-empty tone-marked `py`.
- **Generator sanity** — the discard, wait-quiz and four strategy-drill generators produce valid drills within time limits.
- **Colour tokens** — exactly one `:root` block, and no colour literal outside it except the `TILE` object.

## Hosting it online

This is a static site, so any static host works. The three best fits:

| Option | Best for | Free tier | How it deploys |
| --- | --- | --- | --- |
| **Vercel** | Fastest from this machine; preview URLs | Hobby plan, plenty for a personal site | CLI (`vercel --prod`) or dashboard / Git |
| **Cloudflare Pages** | Best free static CDN and generous traffic | Generous static hosting | Dashboard direct upload, or `npx wrangler pages deploy .` |
| **GitHub Pages** | Keeping the site next to its source on GitHub | Free for public repos | Push to GitHub, enable Pages |

For reference, `aoicolormixing.com` is served through Cloudflare (`server: cloudflare`), so its setup is closest to Cloudflare Pages or a Cloudflare-fronted static host. Vercel would be equally capable for this app.

### Option A — Vercel (already deployed)

This folder is linked to the Vercel project `cakefiltrations-projects/mahjong-dojo` and live at **https://mahjong-dojo-two.vercel.app**.

To ship updates, push to `main` (Vercel auto-deploys the GitHub repo) or run:

```bash
cd ~/Code/mahjong-dojo
git add -A && git commit -m "Update" && git push
# or deploy directly:
vercel --prod
```

On a new machine, run `vercel login` first, then `vercel --prod`. `vercel.json` declares a no-op build command, sets the output directory to `.`, adds security headers, and tells browsers to revalidate `index.html`.

No CLI needed: at [vercel.com/new](https://vercel.com/new), import a Git repo containing this folder, or use the dashboard's upload option.

### Option B — Cloudflare Pages

**Dashboard (no CLI):**

1. Go to **Cloudflare dashboard → Workers & Pages → Create → Pages → Upload assets**.
2. Name the project (e.g. `mahjong-dojo`).
3. Drag the whole `mahjong-dojo` folder (containing `index.html`, `_headers`, etc.) into the upload area.
4. Deploy. Cloudflare gives you `https://mahjong-dojo.pages.dev`.

**CLI:**

```bash
cd ~/Code/mahjong-dojo
npx wrangler pages deploy . --project-name mahjong-dojo
```

The `_headers` file in this folder is picked up automatically by Cloudflare Pages.

### Option C — GitHub Pages

GitHub CLI is installed and already logged in as `Cakefiltration`. This creates a **public** repo:

```bash
cd ~/Code/mahjong-dojo
git init -b main
git add .
git commit -m "Mahjong Dojo — Hong Kong Old Style"
gh repo create mahjong-dojo --public --source=. --push
gh api --method POST repos/Cakefiltration/mahjong-dojo/pages --input - <<'EOF'
{"source":{"branch":"main","path":"/"}}
EOF
```

The site appears at `https://cakefiltration.github.io/mahjong-dojo/` after a minute or two. (You can also enable it in the repo's **Settings → Pages**.)

Because everything is inline and uses no root-absolute URLs, the site works fine from a subpath like `/mahjong-dojo/`.

### Option D — Netlify Drop (easiest one-off)

Open [app.netlify.com/drop](https://app.netlify.com/drop) and drag the `mahjong-dojo` folder onto the page. Done.

## Custom domain

All three hosts support custom domains with automatic HTTPS:

- **Vercel:** Project → Settings → Domains → add `mahjong.yourdomain.com`, then add the DNS record Vercel shows.
- **Cloudflare Pages:** Project → Custom domains → add the domain; if the domain is already on Cloudflare DNS it is one click.
- **GitHub Pages:** Repo → Settings → Pages → Custom domain; add a `CNAME` record pointing to `cakefiltration.github.io`.

## Updating the site later

Update `index.html` and redeploy:

- Vercel: `vercel --prod` (already linked; the live alias updates automatically)
- Cloudflare Pages: drag the folder again, or `npx wrangler pages deploy . --project-name mahjong-dojo`
- GitHub Pages: `git add -A && git commit -m "Update" && git push`

## Accounts & privacy

Creating a profile is optional — you can play the whole game signed out, and nothing is sent anywhere.

**What's stored in your browser (`localStorage`)**

- `mahjong-dojo-v1` — your stats and table settings. Signed out this is a single guest cache; signed in it is keyed to your account (`mahjong-dojo-v1:<user-id>`), so two profiles on one browser never mix.
- `mahjong-dojo-auth-v1` — the session token for your signed-in account (an email/password account hosted by Supabase).

**What's stored on the server (Supabase)**

- Your email and password (Supabase Auth — the password is never stored in plain text).
- Your profile: display name, bio, an 8-character player ID, and an emblem seed.
- Your ten career stats, and your friendships (pending / accepted / declined).

**What's public**

- Your player ID, display name, bio, emblem and stats are public: anyone who enters your player ID on the Profile tab can view them, and friends see your top stats in their friends list.
- Your email address and password are **never** public and never shown to other players.

**How to delete**

- **Sign out** — the settings gear → Sign out removes the session from this browser. Your profile and stats stay on the server, so signing back in restores them.
- **Clear local data** — clearing the browser's site data wipes both local caches above (the server copy is untouched).
- **Delete your account** — there is no self-serve delete in the UI yet. To remove your profile and all its data permanently, delete the user from the Supabase dashboard.

**No tracking** — no cookies, no analytics, and no third-party trackers. The only network calls are to Supabase (auth, profile, stats and friends), and they happen only when you sign in or use a signed-in feature.

## Terminology

The visible copy uses Traditional Chinese terms with tone-marked Hanyu Pinyin beside them, for example `向聽 (xiàng tīng)`. The four core terms are 向聽 / 聽牌 / 進張 / 和牌.

- The searchable term library lives in the `GLOSSARY` array in `index.html` (Chinese, pinyin, English, category, definition, see-also).
- Fan-pattern readings live in the `py` field of each `FAN_GUIDE` entry; the result card looks them up through the `FAN_PY` map.
- Any new Chinese copy needs a matching glossary entry — `node tools/check-dojo.mjs` fails otherwise.

## Notes

- The site is client-only; game state is not saved mid-hand, only career stats and settings are persisted.
- No cookies, analytics or third-party trackers are used. The only network calls are to Supabase, and only when you use an account feature (see Accounts & privacy).
- `vercel.json` and `_headers` are optional; they only add security/cache headers. They do not affect how the app runs.
