/**
 * Sign-in for the portfolio editor, by emailed link.
 *
 *   POST {email}      emails a 20-minute sign-in link if the address is on
 *                     PORTFOLIO_EDITORS. Answers the same either way, so the
 *                     form can't be used to find out who the editors are.
 *   GET  ?t=<token>   a link from that email: sets the session cookie and
 *                     goes to the editor.
 *   GET  ?out=1       signs out.
 *
 * The link always points at the live site (SITE below), never at whatever
 * host the request claimed to come from, so a forged Host header can't
 * get a working link mailed to somewhere else.
 */

const {
  LINK_MINUTES, secret, editors, linkToken, verify, sessionCookie, clearCookie, send, readBody,
} = require('./_editor.js');

const SITE = process.env.PORTFOLIO_URL || 'https://templetonbuilt.com.au';
const EDITOR = '/portfolio-editor';

function redirect(res, location, cookie) {
  res.statusCode = 303;
  if (cookie) res.setHeader('Set-Cookie', cookie);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', location);
  res.end();
}

async function sendLink(email) {
  const { RESEND_API_KEY, ENQUIRY_FROM } = process.env;
  const url = `${SITE}/api/portfolio-login?t=${encodeURIComponent(linkToken(email))}`;
  const text = [
    'Here is your link to the Templeton Built portfolio editor:',
    '',
    url,
    '',
    `It works for ${LINK_MINUTES} minutes and keeps you signed in on this device for 30 days.`,
    "If you didn't ask for it, you can ignore this email.",
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#FBFAF8">
<div style="max-width:520px;margin:0 auto;padding:36px 24px;color:#16232B;font:16px/1.6 Georgia,'Times New Roman',serif">
<p style="font:500 11px/1 Arial,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#5B6B72;margin:0 0 18px">Templeton Built &middot; Portfolio editor</p>
<h1 style="font:600 24px/1.2 Arial,sans-serif;margin:0 0 16px">Your sign-in link</h1>
<p style="margin:0 0 24px">Press the button to open the portfolio editor.</p>
<p style="margin:0 0 24px"><a href="${url}" style="display:inline-block;background:#16232B;color:#FBFAF8;text-decoration:none;font:600 13px/1 Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;padding:15px 22px">Open the editor</a></p>
<p style="margin:0 0 8px;color:#5B6B72;font-size:14px">The link works for ${LINK_MINUTES} minutes and keeps you signed in on this device for 30 days. If you didn&rsquo;t ask for it, ignore this email.</p>
</div></body></html>`;

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: ENQUIRY_FROM, to: [email], subject: 'Your Templeton Built editor link', text, html }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status} ${await r.text()}`);
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
    const url = new URL(req.url, SITE);
    if (url.searchParams.get('out')) return redirect(res, EDITOR, clearCookie());
    const data = verify(url.searchParams.get('t'), 'link');
    if (!data) return redirect(res, `${EDITOR}?link=expired`);
    return redirect(res, EDITOR, sessionCookie(data.e));
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'Method not allowed' });
  }

  if (!secret() || !editors().length || !process.env.RESEND_API_KEY || !process.env.ENQUIRY_FROM) {
    console.error('portfolio-login: not configured', {
      secret: !!secret(), editors: editors().length, resend: !!process.env.RESEND_API_KEY,
    });
    return send(res, 503, { error: "The editor isn't switched on yet. Ask lemonlolly to finish setting it up." });
  }

  let email = '';
  try {
    const raw = await readBody(req, 10_000);
    const ct = req.headers['content-type'] || '';
    email = ct.includes('application/json') ? JSON.parse(raw).email : new URLSearchParams(raw).get('email');
  } catch {
    return send(res, 400, { error: 'That request was malformed.' });
  }
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return send(res, 400, { error: 'That email address looks wrong.' });
  }

  if (editors().includes(email)) {
    try {
      await sendLink(email);
      console.log('portfolio-login: link sent');
    } catch (err) {
      console.error('portfolio-login: send failed', err);
      return send(res, 502, { error: "The email didn't send. Try again in a minute." });
    }
  } else {
    console.log('portfolio-login: address not on the list');
  }
  return send(res, 200, { ok: true });
};
