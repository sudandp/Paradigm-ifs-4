/**
 * Minimal RFC 5545 iCalendar generator for HRM interview invites (one VEVENT per file).
 * No dependencies: text escaping, UTC timestamps and 75-octet line folding are done here.
 */

export interface IcsEventInput {
  /** Stable across reschedules/cancellation so calendar clients update the same event. */
  uid: string;
  /** Incremented on every reschedule / cancel. */
  sequence: number;
  start: Date;
  durationMins: number;
  summary: string;
  description?: string;
  location?: string;
  /** REQUEST for new / rescheduled invites, CANCEL to remove the event from calendars. */
  method: 'REQUEST' | 'CANCEL';
  organizer?: { name?: string; email: string } | null;
  attendees?: { name?: string; email: string }[];
  /** Defaults to now. */
  stamp?: Date;
  /** Optional link (e.g. video meeting URL). */
  url?: string;
}

/** Escape a TEXT value (RFC 5545 §3.3.11): backslash, semicolon, comma and newlines. */
export function icsEscapeText(value: unknown): string {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Quoted parameter value (e.g. CN): DQUOTE is not allowed inside, and control chars are dropped. */
function icsParam(value: string): string {
  return `"${String(value).replace(/["\r\n\x00-\x1f]/g, '').slice(0, 200)}"`;
}

/** 20261209T143000Z */
export function icsUtc(d: Date): string {
  if (isNaN(d.getTime())) throw new Error('Invalid date for iCalendar');
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Fold a content line to at most 75 octets per physical line (continuations start with a space). */
export function icsFold(line: string): string {
  const out: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const len = Buffer.byteLength(ch, 'utf8');
    const limit = out.length === 0 ? 75 : 74; // continuation lines carry a leading space
    if (bytes + len > limit) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += len;
  }
  out.push(current);
  return out.map((l, i) => (i === 0 ? l : ` ${l}`)).join('\r\n');
}

const safeEmail = (e: string) => String(e || '').replace(/[\s<>"\r\n]/g, '');

export function buildIcs(ev: IcsEventInput): string {
  const end = new Date(ev.start.getTime() + Math.max(1, ev.durationMins) * 60_000);
  const cancelled = ev.method === 'CANCEL';
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Paradigm Services//HRM Interviews//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `METHOD:${ev.method}`,
    'BEGIN:VEVENT',
    `UID:${icsEscapeText(ev.uid)}`,
    `SEQUENCE:${Math.max(0, Math.floor(ev.sequence))}`,
    `DTSTAMP:${icsUtc(ev.stamp || new Date())}`,
    `DTSTART:${icsUtc(ev.start)}`,
    `DTEND:${icsUtc(end)}`,
    `SUMMARY:${icsEscapeText(cancelled ? `Cancelled: ${ev.summary}` : ev.summary)}`,
  ];
  if (ev.location) lines.push(`LOCATION:${icsEscapeText(ev.location)}`);
  if (ev.description) lines.push(`DESCRIPTION:${icsEscapeText(ev.description)}`);
  if (ev.url && /^https?:\/\//i.test(ev.url)) lines.push(`URL:${ev.url.replace(/[\s\r\n]/g, '')}`);
  if (ev.organizer?.email) {
    const cn = ev.organizer.name ? `;CN=${icsParam(ev.organizer.name)}` : '';
    lines.push(`ORGANIZER${cn}:mailto:${safeEmail(ev.organizer.email)}`);
  }
  for (const a of ev.attendees || []) {
    if (!a?.email) continue;
    const cn = a.name ? `;CN=${icsParam(a.name)}` : '';
    lines.push(`ATTENDEE${cn};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${safeEmail(a.email)}`);
  }
  lines.push(`STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`, 'TRANSP:OPAQUE');
  if (!cancelled) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Interview reminder', 'TRIGGER:-PT30M', 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/** Attachment object for sendEmailLogic. */
export function icsAttachment(ics: string, method: 'REQUEST' | 'CANCEL') {
  return {
    filename: method === 'CANCEL' ? 'interview-cancelled.ics' : 'interview.ics',
    content: Buffer.from(ics, 'utf8').toString('base64'),
    encoding: 'base64',
    contentType: `text/calendar; charset=utf-8; method=${method}`,
  };
}
