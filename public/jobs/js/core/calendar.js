// An interview as a calendar file (.ics) that Google Calendar, Outlook and phones can open. Pure.
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Lines longer than 75 bytes are folded, as the format requires. */
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; size = 0; }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function interviewIcs({ id, title, company = '', start, minutes = 45, notes = '', now = Date.now() }) {
  const from = new Date(start);
  if (Number.isNaN(from.getTime())) throw new Error('Choose a date and time first.');
  const name = `Interview: ${title}${company ? ` at ${company}` : ''}`;
  return `${[
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Artha//Jobs//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${id}@artha-jobs`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(from)}`, `DTEND:${stamp(from.getTime() + minutes * 60000)}`,
    `SUMMARY:${esc(name)}`, `DESCRIPTION:${esc(notes)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(name)}`, 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR',
  ].map(fold).join('\r\n')}\r\n`;
}
