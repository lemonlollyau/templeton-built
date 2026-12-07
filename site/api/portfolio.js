/**
 * The portfolio editor's data, saved straight to the site's repository.
 *
 *   GET                         the projects, as src/projects.json holds them
 *   POST {action:"upload"}      one photo: stored on GitHub, not yet published
 *   POST {action:"publish"}     the projects, plus any photos they now use,
 *                               committed to main in one commit. Vercel then
 *                               rebuilds the site, so it's live in about a
 *                               minute, and the commit is the undo history.
 *
 * Every request needs the editor's session cookie (see portfolio-login.js).
 *
 * Photos arrive already resized by the browser (2400px on the long side),
 * so each one fits in a single request. An uploaded photo is a GitHub blob
 * that nothing points at until a publish uses it, so abandoning an edit
 * leaves nothing behind on the site.
 *
 * Two people saving at once can't overwrite each other: a publish carries
 * the version of projects.json it started from, and is turned away if the
 * file has changed since.
 */

const crypto = require('crypto');
const { session, send, readBody, github, BRANCH, REPO } = require('./_editor.js');

const DATA = 'src/projects.json';
const UPLOADS = 'site/wp-content/uploads/projects';
const PUBLIC = '/wp-content/uploads/projects';
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_IMAGE = 4_000_000; // bytes, after decoding

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PATH = /^\/wp-content\/uploads\/[A-Za-z0-9._\-/]+\.(?:jpe?g|png|webp)$/i;

class Invalid extends Error {}

function str(value, max, field, { required = false } = {}) {
  const s = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (required && !s) throw new Invalid(`${field} can't be empty.`);
  if (s.length > max) throw new Invalid(`${field} is too long (${s.length} of ${max} characters).`);
  return s;
}

function imagePath(value, field) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (!PATH.test(s) || s.includes('..')) throw new Invalid(`${field} isn't a photo from the site.`);
  return s;
}

/** Checks and tidies what the editor sent, so only known fields reach the file. */
function clean(projects) {
  if (!Array.isArray(projects) || projects.length > 80) throw new Invalid('The project list is malformed.');
  const seen = new Set();
  return projects.map((p, i) => {
    const n = `Project ${i + 1}`;
    const slug = String(p.slug || '');
    if (!SLUG.test(slug) || slug.length > 60) throw new Invalid(`${n} has a malformed web address.`);
    if (seen.has(slug)) throw new Invalid(`Two projects share the address /projects/${slug}.`);
    seen.add(slug);
    const title = str(p.title, 120, `${n}'s name`, { required: true });
    const gallery = Array.isArray(p.gallery) ? p.gallery : [];
    const sections = Array.isArray(p.sections) ? p.sections : [];
    if (gallery.length > 80) throw new Invalid(`${title} has more than 80 photos.`);
    if (sections.length > 12) throw new Invalid(`${title} has more than 12 write-up sections.`);
    return {
      slug,
      title,
      suburb: str(p.suburb, 120, `${title}: suburb`),
      scope: str(p.scope, 120, `${title}: scope`),
      architect: str(p.architect, 160, `${title}: architect`),
      home: str(p.home, 160, `${title}: home`),
      summary: str(p.summary, 500, `${title}: summary`),
      description: str(p.description, 300, `${title}: search description`),
      cover: imagePath(p.cover, `${title}'s cover`),
      sections: sections.map((s, j) => ({
        heading: str(s && s.heading, 120, `${title}: heading ${j + 1}`),
        body: str(s && s.body, 8000, `${title}: section ${j + 1}`),
      })),
      gallery: gallery.map((g, j) => ({
        src: imagePath(g && g.src, `${title}: photo ${j + 1}`),
        alt: str(g && g.alt, 300, `${title}: photo ${j + 1} description`),
        size: ['wide', 'tall'].includes(g && g.size) ? g.size : '',
      })).filter((g) => g.src),
      credit: str(p.credit, 300, `${title}: credit`),
      visible: p.visible !== false,
    };
  });
}

async function current() {
  const f = await github(`/contents/${DATA}?ref=${encodeURIComponent(BRANCH())}`);
  return { sha: f.sha, data: JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')) };
}

/** A line or two for the commit message, so the history reads sensibly. */
function describe(before, after) {
  const old = new Map((before.projects || []).map((p) => [p.slug, p]));
  const lines = [];
  for (const p of after) {
    const o = old.get(p.slug);
    if (!o) { lines.push(`Added ${p.title}`); continue; }
    const was = new Set((o.gallery || []).map((g) => g.src));
    const now = new Set(p.gallery.map((g) => g.src));
    const added = [...now].filter((s) => !was.has(s)).length;
    const removed = [...was].filter((s) => !now.has(s)).length;
    const bits = [];
    if (added) bits.push(`${added} photo${added > 1 ? 's' : ''} added`);
    if (removed) bits.push(`${removed} removed`);
    if (o.visible !== false && !p.visible) bits.push('hidden');
    if (o.visible === false && p.visible) bits.push('shown');
    if (!bits.length && JSON.stringify(o) !== JSON.stringify(p)) bits.push('edited');
    if (bits.length) lines.push(`${p.title}: ${bits.join(', ')}`);
    old.delete(p.slug);
  }
  for (const o of old.values()) lines.push(`Removed ${o.title}`);
  return lines.length ? lines : ['No visible change'];
}

async function publish(body, who) {
  const projects = clean(body.projects);
  const uploads = Array.isArray(body.uploads) ? body.uploads : [];
  const used = new Set(projects.flatMap((p) => [p.cover, ...p.gallery.map((g) => g.src)]));

  for (let attempt = 0; attempt < 2; attempt++) {
    const now = await current();
    if (body.baseSha && now.sha !== body.baseSha) {
      const e = new Invalid('Someone else saved the portfolio since you opened it. Reload to get their changes, then make yours again.');
      e.status = 409;
      throw e;
    }

    const ref = await github(`/git/ref/heads/${encodeURIComponent(BRANCH())}`);
    const head = await github(`/git/commits/${ref.object.sha}`);

    const tree = [{
      path: DATA, mode: '100644', type: 'blob',
      content: `${JSON.stringify({ projects }, null, 2)}\n`,
    }];
    for (const u of uploads) {
      if (!u || typeof u.path !== 'string' || !used.has(u.path)) continue;
      if (!u.path.startsWith(`${PUBLIC}/`) || !/^[0-9a-f]{40}$/.test(String(u.blob))) continue;
      tree.push({ path: `site${u.path}`, mode: '100644', type: 'blob', sha: u.blob });
    }

    const lines = describe(now.data, projects);
    // Vercel's root directory is site/, and it skips any commit that leaves
    // site/ untouched. A text-only edit changes nothing there, so every
    // publish also rewrites this small marker inside it.
    tree.push({
      path: `site${PUBLIC}/.published`, mode: '100644', type: 'blob',
      content: `${new Date().toISOString()}\n${lines.join('\n')}\n`,
    });

    const newTree = await github('/git/trees', { method: 'POST', body: { base_tree: head.tree.sha, tree } });
    const commit = await github('/git/commits', {
      method: 'POST',
      body: {
        message: `Portfolio: ${lines[0]}${lines.length > 1 ? ` (+${lines.length - 1} more)` : ''}\n\n${lines.join('\n')}\n\nSaved in the portfolio editor by ${who.split('@')[0]}.`,
        tree: newTree.sha,
        parents: [head.sha],
        author: { name: 'Templeton portfolio editor', email: 'portfolio@templetonbuilt.com.au' },
      },
    });

    try {
      await github(`/git/refs/heads/${encodeURIComponent(BRANCH())}`, {
        method: 'PATCH', body: { sha: commit.sha, force: false },
      });
    } catch (err) {
      // Someone pushed to main in the moment between: start again on top of it.
      if (err.status === 422 && attempt === 0) continue;
      throw err;
    }

    const saved = await current();
    return { ok: true, commit: commit.sha, sha: saved.sha, changes: lines };
  }
  throw new Error('publish: gave up after a retry');
}

async function upload(body) {
  const slug = String(body.slug || '');
  if (!SLUG.test(slug)) throw new Invalid("That photo isn't attached to a project.");
  const ext = IMAGE_TYPES[body.type];
  if (!ext) throw new Invalid('Photos need to be JPEG, PNG or WebP.');
  const bytes = Buffer.from(String(body.data || ''), 'base64');
  if (!bytes.length) throw new Invalid('That photo was empty.');
  if (bytes.length > MAX_IMAGE) throw new Invalid('That photo is too large, even after resizing.');

  const base = String(body.name || 'photo').replace(/\.[^.]*$/, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'photo';
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const name = `${stamp}-${crypto.randomBytes(3).toString('hex')}-${base}.${ext}`;

  const blob = await github('/git/blobs', { method: 'POST', body: { content: bytes.toString('base64'), encoding: 'base64' } });
  return { ok: true, path: `${PUBLIC}/${slug}/${name}`, blob: blob.sha };
}

module.exports = async function handler(req, res) {
  const who = session(req);
  if (!who) return send(res, 401, { error: 'Signed out. Sign in again to keep going.' });
  if (!process.env.GITHUB_TOKEN) {
    console.error('portfolio: GITHUB_TOKEN missing');
    return send(res, 503, { error: "The editor can't save yet. Ask lemonlolly to finish setting it up." });
  }

  try {
    if (req.method === 'GET') {
      const { sha, data } = await current();
      return send(res, 200, {
        projects: data.projects || [],
        sha,
        editor: who,
        raw: `https://raw.githubusercontent.com/${REPO()}/${BRANCH()}/site`,
      });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return send(res, 405, { error: 'Method not allowed' });
    }

    // A same-site page only; browsers send Origin on every POST.
    const origin = req.headers.origin;
    let sameSite = true;
    if (origin) { try { sameSite = new URL(origin).host === req.headers.host; } catch { sameSite = false; } }
    if (!sameSite) {
      return send(res, 403, { error: 'That request came from another site.' });
    }

    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: 'That request was malformed or too large.' }); }

    if (body.action === 'upload') return send(res, 200, await upload(body));
    if (body.action === 'publish') {
      const out = await publish(body, who);
      console.log('portfolio: published', out.commit, out.changes.join(' | '));
      return send(res, 200, out);
    }
    return send(res, 400, { error: 'Unknown action.' });
  } catch (err) {
    if (err instanceof Invalid) return send(res, err.status || 400, { error: err.message });
    console.error('portfolio:', err);
    const hint = err.status === 401 || err.status === 403
      ? "The site's GitHub access has expired or been removed. Ask lemonlolly to renew it."
      : 'Something went wrong saving that. Nothing was changed; try again in a minute.';
    return send(res, 502, { error: hint });
  }
};
