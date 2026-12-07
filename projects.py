"""The project portfolio, rendered from src/projects.json.

src/projects.json is the one source for every project: its write-up, its
facts, its photos and the order projects appear in. The portfolio editor
(/portfolio-editor, see site/api/portfolio.js) edits that file, so nothing
here should depend on hand-written project HTML.

From it, build.py gets:
  - a page per visible project at /projects/<slug>
  - the project cards wherever a page carries a grid marker:
        <!--project-grid-->     every visible project, first one large
        <!--project-grid:3-->   the first three only (the homepage)

Hidden projects get no page and no card. Text is stored plain and escaped
here, so nothing typed into the editor can inject markup.
"""
import json
import pathlib
import re

SITE_URL = "https://templetonbuilt.com.au"
FILE = "projects.json"
GRID = re.compile(r"<!--project-grid(?::(\d+))?-->")


def esc(value) -> str:
    return (
        str(value or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("{", "&#123;")  # build.py treats {{...}} as a placeholder
    )


def load(src: pathlib.Path) -> list[dict]:
    """Visible projects, in the order the file lists them."""
    path = src / FILE
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    out = []
    for p in data.get("projects", []):
        photos = [g["src"] for g in p.get("gallery", []) if g.get("src")]
        if not p.get("cover") and photos:
            p = {**p, "cover": photos[0]}
        # Hidden, or nothing to show on its card yet: no page, no card.
        if p.get("visible", True) and p.get("cover"):
            out.append(p)
    return out


def spec(p: dict) -> str:
    rows = [("Suburb", p.get("suburb")), ("Scope", p.get("scope")), ("Architect", p.get("architect"))]
    return '<div class="spec spec-2">' + "".join(
        f"<div>{k}<b>{esc(v)}</b></div>" for k, v in rows if v
    ) + "</div>"


def card(p: dict, lead: bool = False) -> str:
    cls = "proj proj-lead rev" if lead else "proj rev"
    return (
        f'<a href="/projects/{p["slug"]}" class="{cls}"><div class="proj-img">'
        f'<img decoding="async" src="{esc(p.get("cover"))}" alt="{esc(p["title"])}" loading="lazy"></div>'
        f"<h3>{esc(p['title'])}</h3>{spec(p)}</a>"
    )


def grid(projects: list[dict], limit: int | None = None) -> str:
    shown = projects[:limit] if limit else projects
    return '<div class="work-grid">' + "".join(
        card(p, lead=(i == 0)) for i, p in enumerate(shown)
    ) + "</div>"


def fill_grids(body: str, projects: list[dict]) -> str:
    return GRID.sub(lambda m: grid(projects, int(m.group(1)) if m.group(1) else None), body)


def paragraphs(text: str) -> str:
    parts = [" ".join(p.split()) for p in re.split(r"\n\s*\n", str(text or ""))]
    return " ".join(f"<p>{esc(p)}</p>" for p in parts if p)


def body(p: dict, projects: list[dict]) -> str:
    label = " · ".join(x for x in (p.get("scope"), p.get("suburb")) if x)
    facts = [("Suburb", p.get("suburb")), ("Scope", p.get("scope")),
             ("Architect", p.get("architect")), ("Home", p.get("home"))]
    out = [
        '<section class="phero"><div class="phero-img">'
        f'<img decoding="async" src="{esc(p.get("cover"))}" alt=""></div>'
        f'<div class="wrap phero-in"><span class="label">{esc(label)}</span>'
        f'<h1>{esc(p["title"])}</h1>'
        + (f'<p class="phero-sub">{esc(p["summary"])}</p>' if p.get("summary") else "")
        + "</div></section>",

        '<section class="pad-sm"><div class="wrap"><div class="cs-facts">'
        + "".join(f'<div class="cs-fact"><span class="label">{k}</span><b>{esc(v)}</b></div>'
                  for k, v in facts if v)
        + "</div></div></section>",
    ]

    sections = [s for s in p.get("sections", []) if s.get("heading") or s.get("body")]
    if sections:
        out.append(
            '<section class="pad-sm pad-t0"><div class="wrap-narrow"><div class="prose rev">'
            + " ".join((f"<h2>{esc(s['heading'])}</h2>" if s.get("heading") else "")
                       + paragraphs(s.get("body")) for s in sections)
            + "</div></div></section>"
        )

    photos = [g for g in p.get("gallery", []) if g.get("src")]
    if photos:
        imgs = "".join(
            "<img" + (f' class="{g["size"]}"' if g.get("size") in ("wide", "tall") else "")
            + f' src="{esc(g["src"])}" alt="{esc(g.get("alt"))}" loading="lazy" decoding="async">'
            for g in photos
        )
        credit = f'<p class="credit">{esc(p["credit"])}</p>' if p.get("credit") else ""
        out.append(f'<section class="pad-sm"><div class="wrap"><div class="cs-gallery rev">{imgs}</div>{credit}</div></section>')

    others = [o for o in projects if o["slug"] != p["slug"]][:4]
    if others:
        out.append(
            '<section class="white pad"><div class="wrap"><div class="sec-head"><span class="label">More work</span>'
            '<h2 class="rev">Other projects.</h2></div><div class="work-grid">'
            + "".join(card(o) for o in others) + "</div></div></section>"
        )

    out.append(
        '<section class="stone pad-sm"><div class="wrap" style="display:grid;grid-template-columns:1fr auto;gap:40px;align-items:center">'
        '<div class="rev"><h2 style="max-width:18ch">Want to see this one in person?</h2>'
        '<p style="margin-top:18px;max-width:46ch">We can usually arrange a walk-through of a completed home, '
        "and put you in touch with the owners. It is the most useful hour you will spend choosing a builder.</p> </div>"
        '<a href="/contact" class="btn btn-solid rev">Start A Conversation</a></div></section>'
    )
    return "\n\n".join(out)


def plain(value) -> str:
    """Head text: braces out, because build.py fills {{...}} placeholders
    after the title and description are already in the page."""
    return " ".join(str(value or "").replace("{", "(").replace("}", ")").split())


def meta(p: dict) -> dict:
    slug = f"projects/{p['slug']}"
    url = f"{SITE_URL}/{slug}"
    name = plain(p["title"])
    title = f"{name} — Templeton Built"
    desc = plain(p.get("description") or p.get("summary") or f"{name}, built by Templeton Built.")
    image = SITE_URL + p["cover"] if str(p.get("cover", "")).startswith("/") else p.get("cover", "")
    schema = {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "@id": f"{url}#webpage",
        "url": url,
        "name": title,
        "description": desc,
        "isPartOf": {"@id": f"{SITE_URL}/#website"},
        "publisher": {"@type": "Organization", "@id": f"{SITE_URL}/#organization",
                      "name": "Templeton Built", "url": SITE_URL},
        "inLanguage": "en-AU",
    }
    if image:
        schema["primaryImageOfPage"] = {"@type": "ImageObject", "url": image}
    return {
        "slug": slug,
        "title": title,
        "description": desc,
        "canonical": url,
        "robots": "follow, index, max-snippet:-1, max-video-preview:-1, max-image-preview:large",
        "og": {"type": "article", "title": title, "description": desc, "url": url,
               "image": image, "image:alt": name},
        "twitter": {"card": "summary_large_image", "title": title, "description": desc, "image": image},
        "schema": [json.dumps(schema, ensure_ascii=False).replace("</", "<\\/")],
        "nav": True,
        "foot_top": False,
    }
