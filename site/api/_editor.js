/**
 * Shared pieces for the portfolio editor: sign-in tokens, the session
 * cookie, and the GitHub calls that save Rachel's changes.
 *
 * Environment (Vercel → Settings → Environment Variables):
 *   PORTFOLIO_EDITORS  comma-separated email addresses allowed to sign in
 *   GITHUB_TOKEN       fine-grained token for this repository only,
 *                      with Contents: read and write
 *   PORTFOLIO_SECRET   signs sign-in links and the session cookie. Falls
 *                      back to FORM_TOKEN_SECRET, which is already set.
 * Optional:
 *   GITHUB_REPO        default lemonlollyau/templeton-built
 *   GITHUB_BRANCH      default main
 *
 * Nothing is stored server-side. A sign-in link is a signed, 20-minute
 * token; the session is a signed, 30-day cookie that stops working the
 * moment its address is taken off PORTFOLIO_EDITORS.
 */

const crypto = require('crypto');

const COOKIE = 'tb_editor';
const SESSION_DAYS = 30;
const LINK_MINUTES = 20;

const REPO = () => process.env.GITHUB_REPO || 'lemonlollyau/templeton-built';
const BRANCH = () => process.env.GITHUB_BRANCH || 'main';

function secret() {
  return process.env.PORTFOLIO_SECRET || process.env.FORM_TOKEN_SECRET || '';
}

function editors() {
  return String(process.env.PORTFOLIO_EDITORS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function sign(payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** The payload, or null if the token is forged, malformed or expired. */
function verify(token, purpose) {
  if (!secret() || typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret()).update(body).digest();
  let got;
  try { got = Buffer.from(mac, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || data.p !== purpose || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
  if (!editors().includes(String(data.e || '').toLowerCase())) return null;
  return data;
}

function linkToken(email) {
  return sign({ p: 'link', e: email, exp: Date.now() + LINK_MINUTES * 60000 });
}

function sessionCookie(email) {
  const token = sign({ p: 'session', e: email, exp: Date.now() + SESSION_DAYS * 86400000 });
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

/** The signed-in editor's email, or null. */
function session(req) {
  const raw = String(req.headers.cookie || '');
  const m = raw.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  const data = m && verify(decodeURIComponent(m[1]), 'session');
  return data ? data.e : null;
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 6_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** One call to the GitHub REST API for this repository. Throws with .status on failure. */
async function github(path, { method = 'GET', body } = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'templeton-portfolio-editor',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (!r.ok) {
    const err = new Error(`GitHub ${method} ${path}: ${r.status} ${data && data.message}`);
    err.status = r.status;
    throw err;
  }
  return data;
}

module.exports = {
  COOKIE, LINK_MINUTES, REPO, BRANCH,
  secret, editors, linkToken, verify, sessionCookie, clearCookie, session,
  send, readBody, github,
};
