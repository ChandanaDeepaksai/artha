// The small Google Apps Script that connects Artha Jobs to your Gmail. It runs inside your own Google account every ten
// minutes, so Artha never sees your password or a Gmail token: the script passes on LinkedIn and hiring emails, sends the
// applications Artha has ready from your address, and reports answers. You can read every line, and delete it any time.
import { HIRING_SENDERS } from './linkedin.js';
import { ALERT_SENDER } from './search-alert.js';

export const SCRIPT_VERSION = 1;

/** A new random key for the script (64 hex characters). */
export function newKey(random = globalThis.crypto) {
  const b = new Uint8Array(32);
  random.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
/** What the database keeps: the key's SHA-256, never the key. */
export async function keyHash(key) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function gmailScript({ url, key }) {
  if (!/^https:\/\/[^\s'"\\]+$/.test(url) || !/^[0-9a-f]{64}$/.test(key)) throw new Error('Open Artha on its own web address to create the script.');
  return `/**
 * Artha Jobs <-> Gmail. This runs in YOUR Google account, every 10 minutes.
 *
 * It reads:  emails from linkedin.com and from company hiring systems (the HIRING list), Google Alerts about
 *            LinkedIn posts, and answers in conversations that Artha started. Nothing else in your mailbox.
 * It sends:  the application emails you approved (or your auto-apply rules allow), with your resume attached.
 * It never deletes, moves or marks anything.
 *
 * To connect:  choose connectArtha above and press Run.
 * To stop:     choose stopArtha and press Run, or delete this project.
 * Keep this script private: the key below lets it talk to your Artha.
 */
const ARTHA_URL = '${url}';
const ARTHA_KEY = '${key}';
const HIRING = ${JSON.stringify(HIRING_SENDERS)};
const ALERTS = '${ALERT_SENDER}';

function connectArtha() {
  stopArtha();
  PropertiesService.getUserProperties().deleteProperty('artha_since');
  ScriptApp.newTrigger('arthaSync').timeBased().everyMinutes(10).create();
  arthaSync();
  console.log('Connected. Go back to Artha - the page updates by itself.');
}

function stopArtha() {
  ScriptApp.getProjectTriggers().forEach((t) => { if (t.getHandlerFunction() === 'arthaSync') ScriptApp.deleteTrigger(t); });
}

function arthaSync() {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return; // the previous run is still going
  const started = Date.now();
  try {
    readMail_();
    for (let i = 0; i < 3 && Date.now() - started < 120000; i++) if (!ask_({ do: 'work' }).more) break;
    sendMail_(started);
    readReplies_();
  } finally {
    lock.releaseLock();
  }
}

/** New emails from LinkedIn and hiring systems -> Artha. The first run looks back 14 days. */
function readMail_() {
  const props = PropertiesService.getUserProperties();
  const since = Number(props.getProperty('artha_since')) || 0;
  const now = Math.floor(Date.now() / 1000);
  const from = since ? since - 3600 : now - 14 * 86400;
  const mine = (address) => {
    const host = address.split('@').pop();
    return ['linkedin.com'].concat(HIRING).some((d) => host === d || host.endsWith('.' + d));
  };
  const mails = [];
  GmailApp.search('from:(linkedin.com OR ' + HIRING.join(' OR ') + ' OR ' + ALERTS + ') after:' + from, 0, since ? 40 : 80).forEach((thread) => {
    thread.getMessages().forEach((m) => {
      if (m.getDate().getTime() / 1000 < from) return;
      const text = m.getPlainBody();
      const sender = address_(m.getFrom());
      if (!mine(sender) && !(sender === ALERTS && /linkedin\\.com/i.test(m.getSubject() + text + m.getBody()))) return;
      mails.push({ id: m.getId(), from: m.getFrom(), subject: m.getSubject(), date: m.getDate().toISOString(), text: text.slice(0, 20000), html: slim_(m.getBody()) });
    });
  });
  mails.sort((a, b) => (a.date < b.date ? -1 : 1));
  do { ask_({ do: 'mail', version: ${SCRIPT_VERSION}, mails: mails.splice(0, 6) }); } while (mails.length);
  props.setProperty('artha_since', String(now));
}

/** Emails that are ready -> sent from your Gmail, one at a time. */
function sendMail_(started) {
  let box = ask_({ do: 'outbox' });
  const cut = box.check || [];
  cut.forEach((c) => {
    // The last run was cut off while sending: look in Sent before doing anything, so nothing goes out twice.
    const hit = GmailApp.search('in:sent to:(' + c.to + ') subject:("' + c.subject.replace(/"/g, '') + '") newer_than:3d', 0, 1)[0];
    if (hit) ask_({ do: 'sent', id: c.id, threadId: hit.getId(), messageId: hit.getMessages().pop().getId() });
    else ask_({ do: 'release', id: c.id });
  });
  if (cut.length) box = ask_({ do: 'outbox' });
  (box.items || []).forEach((item) => {
    if (Date.now() - started > 240000) return;
    const mail = ask_({ do: 'take', id: item.id }).mail;
    if (!mail) return;
    let sent;
    try {
      const options = { name: mail.fromName || undefined, attachments: mail.files.map((f) => Utilities.newBlob(Utilities.base64Decode(f.data), f.mime, f.name)) };
      const thread = mail.threadId ? GmailApp.getThreadById(mail.threadId) : null;
      if (thread) {
        thread.replyAll(mail.body, options);
        sent = { threadId: mail.threadId, messageId: thread.getMessages().pop().getId() };
      } else {
        const m = GmailApp.createDraft(mail.to, mail.subject, mail.body, options).send();
        sent = { threadId: m.getThread().getId(), messageId: m.getId() };
      }
    } catch (e) {
      ask_({ do: 'failed', id: item.id, error: String(e).slice(0, 250) });
      return;
    }
    ask_({ do: 'sent', id: item.id, threadId: sent.threadId, messageId: sent.messageId });
    Utilities.sleep(1500);
  });
}

/** Answers to the applications Artha sent. */
function readReplies_() {
  const items = [];
  (ask_({ do: 'watch' }).items || []).forEach((w) => {
    const thread = GmailApp.getThreadById(w.threadId);
    if (!thread) return;
    const messages = thread.getMessages();
    const me = address_(messages[0].getFrom());
    messages.forEach((m) => {
      if (address_(m.getFrom()) === me || m.getDate() <= new Date(w.after)) return;
      items.push({ id: w.id, from: m.getFrom(), date: m.getDate().toISOString(), text: m.getPlainBody().slice(0, 6000) });
    });
  });
  if (items.length) ask_({ do: 'replies', items: items.slice(0, 20) });
}

const address_ = (s) => (/<([^>]+)>/.exec(s) || [null, s])[1].trim().toLowerCase();
const slim_ = (html) => String(html || '').replace(/<!--[\\s\\S]*?-->/g, '').replace(/<(style|script|head)\\b[\\s\\S]*?<\\/\\1>/gi, '').replace(/\\s(?:style|class|width|height|align|valign|bgcolor|border|cellpadding|cellspacing|role)="[^"]*"/gi, '').slice(0, 150000);

function ask_(body) {
  const r = UrlFetchApp.fetch(ARTHA_URL, { method: 'post', contentType: 'application/json', headers: { 'x-artha-jobs-key': ARTHA_KEY }, payload: JSON.stringify(body), muteHttpExceptions: true });
  const code = r.getResponseCode();
  if (code === 401) {
    stopArtha();
    throw new Error('This script was replaced or disconnected in Artha. Copy the new one from Artha > Jobs > Connections.');
  }
  if (code >= 300) throw new Error('Artha answered ' + code + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
`;
}
