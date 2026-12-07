# How this site is built

`site/` is **generated**. Edit `src/`, then run:

```bash
python3 build.py              # all 37 pages
python3 build.py home about   # just those
```

## Where things live

| | |
|---|---|
| `src/layout.html` | the shell — head, nav, footer. Change the nav once, it changes everywhere. |
| `src/pages/<slug>/body.html` | that page's content |
| `src/pages/<slug>/meta.json` | title, description, canonical, robots, OG tags, schema, and whether the page shows the nav / footer CTA |
| `src/assets/site.css` | the whole design system |
| `src/assets/site.js` | nav, scroll reveals, costing-schedule animation |
| `src/journal-order.json` | optional — order, titles and blurbs for the Journal index |

Generated on every build: all `index.html` files, `site/assets/`,
`sitemap.xml` (noindex pages excluded) and `robots.txt`.

**Not** generated, so safe to edit directly: `site/api/`, `site/vercel.json`,
`site/wp-content/uploads/`.

## Adding an article

Create `src/pages/<slug>/` with `body.html` and `meta.json` (set
`"is_article": true`), then build. It appears on `/journal` automatically —
articles can't go orphaned the way they did before.

## Page chrome

`meta.json` controls it per page:

- `"nav": false` — no site nav. The five `lp-*` ad landing pages and
  `/thank-you` use this; landing pages carry their own `lp-nav` header in
  their body so visitors don't click away from the ad.
- `"foot_top": true` — shows the "Let's talk about what you're picturing"
  block above the footer columns. Homepage only.

## Projects (the portfolio)

Every project lives in `src/projects.json`: its facts, write-up, photos and
the order projects appear in. `projects.py` turns it into a page per
visible project and into the project cards, wherever a page carries
`<!--project-grid-->` (all projects) or `<!--project-grid:3-->` (the first
three, on the homepage). There are no hand-written project pages any more.

Rachel edits it at **/portfolio-editor**, on the page itself: the site's own header, footer and CSS in a frame, with the project drawn into it from the data, so she clicks text to change it and hovers a photo to replace, move, resize or describe it. Until `GITHUB_TOKEN` is set the editor still opens (from `site/portfolio-editor/projects.json`, copied at build time) but can't publish. She signs in with an emailed link
(`site/api/portfolio-login.js`), and a publish commits `src/projects.json`
and any new photos to `main` in one commit (`site/api/portfolio.js`).
Photos go in `site/wp-content/uploads/projects/<slug>/`.

Because of that, **Vercel runs `build.py` on every deploy** (`buildCommand`
in `vercel.json`). Local builds still work the same way; commit `site/` as
before. Pull before editing `src/projects.json` by hand, since the editor
may have changed it.

Settings it needs in Vercel (Production and Preview):

| | |
|---|---|
| `PORTFOLIO_EDITORS` | comma-separated emails allowed to sign in |
| `GITHUB_TOKEN` | fine-grained token, this repository only, Contents: read and write |
| `PORTFOLIO_SECRET` | optional; signs links and the session. Falls back to `FORM_TOKEN_SECRET` |

To undo a publish, revert its commit (they're titled `Portfolio: …`).
