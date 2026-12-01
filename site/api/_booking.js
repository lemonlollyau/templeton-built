/**
 * Show home bookings.
 *
 * The open day form asks for a day ("Saturday 12 December") and an arrival
 * time ("11:00am"). When both parse, the enquiry handler sends the visitor a
 * confirmation with the time, the address, a directions link and a calendar
 * file, so they have something to hold them to the booking. Jordan's copy of
 * the enquiry gets the slot in its subject line.
 *
 * A confirmation that fails to send is logged, not shown: the booking has
 * already reached Templeton, and the confirmation page still shows the
 * address and time.
 */

const FORM = 'Hills Open Day';
const ADDRESS = '266 Black Nursery Road, Prospect Hill SA 5201';
const DIRECTIONS = 'https://www.google.com/maps/dir/?api=1&destination='
  + encodeURIComponent(ADDRESS);
const PHONE = '1800 955 111';
const VISIT_MINUTES = 60;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/** Adelaide's UTC offset in minutes for a given local date. */
function adelaideOffset(year, month, day) {
  // Daylight saving runs from the first Sunday in October to the first
  // Sunday in April.
  const firstSunday = (m) => {
    const d = new Date(Date.UTC(year, m, 1)).getUTCDay();
    return 1 + ((7 - d) % 7);
  };
  if (month >= 10 || month <= 2) return 630; // Nov–Mar
  if (month >= 4 && month <= 8) return 570; // May–Sep
  if (month === 9) return day >= firstSunday(9) ? 630 : 570; // October
  return day < firstSunday(3) ? 630 : 570; // April
}

/**
 * The booked slot as a Date, or null if the day or time doesn't parse.
 * The year is the next occurrence of that date, so bookings made in late
 * December for January land in the right year.
 */
function slotStart(dayText, timeText, now = new Date()) {
  const d = /^(?:[A-Za-z]+\s+)?(\d{1,2})\s+([A-Za-z]+)$/.exec(String(dayText || '').trim());
  const t = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(String(timeText || '').trim());
  if (!d || !t) return null;
  const month = MONTHS.findIndex((m) => m.toLowerCase() === d[2].toLowerCase());
  const day = parseInt(d[1], 10);
  if (month < 0 || day < 1 || day > 31) return null;
  let hour = parseInt(t[1], 10) % 12;
  if (t[3].toLowerCase() === 'pm') hour += 12;
  const minute = t[2] ? parseInt(t[2], 10) : 0;

  const build = (year) => new Date(Date.UTC(year, month, day, hour, minute)
    - adelaideOffset(year, month, day) * 60000);
  let start = build(now.getUTCFullYear());
  // More than a fortnight in the past means next year's date.
  if (start.getTime() < now.getTime() - 14 * 86400000) start = build(now.getUTCFullYear() + 1);
  return start;
}

function icsStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsEscape(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

// RFC 5545 caps content lines at 75 octets; longer ones continue on the
// next line after a single space.
function fold(line) {
  const bytes = Buffer.from(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let chunk = '';
  for (const ch of line) {
    if (Buffer.byteLength(chunk + ch) > (out.length ? 74 : 75)) { out.push(chunk); chunk = ''; }
    chunk += ch;
  }
  out.push(chunk);
  return out.join('\r\n ');
}

function calendarFile(start, who) {
  const end = new Date(start.getTime() + VISIT_MINUTES * 60000);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Templeton Built//Show home visit//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${icsStamp(start)}-${icsStamp(new Date())}@templetonbuilt.com.au`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    'SUMMARY:Templeton Built show home visit',
    `LOCATION:${icsEscape(ADDRESS)}`,
    `DESCRIPTION:${icsEscape(`Show home visit for ${who}. Directions: ${DIRECTIONS}\nNeed to change it? Call ${PHONE}.`)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    'DESCRIPTION:Templeton Built show home visit',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].map(fold).join('\r\n');
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** "Saturday 12 December, 11:00am", in Adelaide time. */
function describe(start) {
  const day = start.toLocaleDateString('en-AU', {
    timeZone: 'Australia/Adelaide', weekday: 'long', day: 'numeric', month: 'long',
  }).replace(',', '');
  const time = start.toLocaleTimeString('en-AU', {
    timeZone: 'Australia/Adelaide', hour: 'numeric', minute: '2-digit', hour12: true,
  }).replace(/\s/g, '').toLowerCase();
  return { day, time, both: `${day}, ${time}` };
}

/** Booking details for an enquiry, or null when it isn't a show home booking. */
function bookingFor(source, fields) {
  if (source !== FORM) return null;
  const start = slotStart(fields.day, fields.time);
  if (!start) return null;
  return { start, when: describe(start) };
}

/** Subject line for Templeton's own copy. */
function internalSubject(booking, who) {
  return `Show home booking — ${booking.when.both} — ${who}`;
}

/** Sends the visitor their confirmation. Resolves to true when Resend accepts it. */
async function sendConfirmation({ booking, fields, email, who, apiKey, from, replyTo }) {
  const first = String(fields.name || who || '').trim().split(/\s+/)[0] || 'there';
  const { both } = booking.when;
  const guests = fields.guests ? `${fields.guests} ${fields.guests === '1' ? 'person' : 'people'}` : '';

  const text = [
    `Hi ${first},`,
    '',
    'Thanks for booking a visit to the Templeton Built show home. Here are your details.',
    '',
    `When: ${both}`,
    `Where: ${ADDRESS}`,
    ...(guests ? [`Booked for: ${guests}`] : []),
    `Directions: ${DIRECTIONS}`,
    '',
    'Jordan Templeton will meet you there. Allow about 45 minutes, and about three quarters of an hour to drive up from the city.',
    'Bring any plans, a site plan or a quote you are weighing up, and we can talk through it on the spot.',
    '',
    `Need to change your time? Reply to this email or call ${PHONE}.`,
    '',
    'A calendar invite is attached.',
    '',
    'Templeton Built',
    `${PHONE} · templetonbuilt.com.au`,
  ].join('\n');

  const row = (k, v) => `<tr><td style="padding:6px 18px 6px 0;color:#5B6B72;font:500 12px/1.4 Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:6px 0;color:#16232B;font:600 16px/1.4 Arial,sans-serif">${v}</td></tr>`;
  const html = `<!doctype html><html><body style="margin:0;background:#FBFAF8">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;color:#16232B;font:16px/1.6 Georgia,'Times New Roman',serif">
<p style="font:500 11px/1 Arial,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#5B6B72;margin:0 0 18px">Templeton Built &middot; Show home visit</p>
<h1 style="font:600 26px/1.2 Arial,sans-serif;margin:0 0 18px">You&rsquo;re booked in, ${escapeHtml(first)}.</h1>
<table role="presentation" style="border-collapse:collapse;margin:0 0 22px">
${row('When', escapeHtml(both))}
${row('Where', escapeHtml(ADDRESS))}
${guests ? row('Booked for', escapeHtml(guests)) : ''}
</table>
<p style="margin:0 0 24px"><a href="${DIRECTIONS}" style="display:inline-block;background:#16232B;color:#FBFAF8;text-decoration:none;font:600 13px/1 Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;padding:15px 22px">Get directions</a></p>
<p style="margin:0 0 14px">Jordan Templeton will meet you there. Allow about 45 minutes, and about three quarters of an hour to drive up from the city.</p>
<p style="margin:0 0 14px">Bring any plans, a site plan or a quote you&rsquo;re weighing up, and we can talk through it on the spot.</p>
<p style="margin:0 0 14px">Need to change your time? Reply to this email or call <a href="tel:1800955111" style="color:#16232B">${PHONE}</a>.</p>
<p style="margin:0 0 28px;color:#5B6B72">A calendar invite is attached.</p>
<p style="margin:0;font:500 13px/1.6 Arial,sans-serif;color:#5B6B72">Templeton Built<br>${PHONE} &middot; <a href="https://templetonbuilt.com.au" style="color:#5B6B72">templetonbuilt.com.au</a></p>
</div></body></html>`;

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [email],
        ...(replyTo && replyTo.length ? { reply_to: replyTo } : {}),
        subject: `You're booked in: Templeton Built show home, ${both}`,
        text,
        html,
        attachments: [{
          filename: 'templeton-built-show-home-visit.ics',
          content: Buffer.from(calendarFile(booking.start, who)).toString('base64'),
          content_type: 'text/calendar; charset=utf-8; method=PUBLISH',
        }],
      }),
    });
    if (!r.ok) {
      console.error('Booking confirmation rejected', r.status, await r.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error('Booking confirmation failed', err);
    return false;
  }
}

module.exports = { bookingFor, internalSubject, sendConfirmation, slotStart, calendarFile, describe };
