/**
 * Money Tracker: Slice email importer.
 * Runs inside the DEDICATED Gmail account that receives your Slice emails. It reads:
 *   - emails auto-forwarded by the filter in your main Gmail (every new transaction, from now on)
 *   - emails you forward by hand, one at a time
 *   - one email with many Slice emails attached ("Forward as attachment"), used to back-fill a month
 * and posts each transaction to https://<your site>/api/ingest. The RRN in every Slice email is the
 * duplicate check, so the same transaction is never added twice however it arrives.
 *
 * Setup (once): see README "Daily import". In short:
 *  1. script.google.com, signed in as the dedicated Gmail -> New project -> paste this file -> Save.
 *  2. Project Settings (gear) -> Script properties:
 *       API_URL     https://<your site>/api/ingest
 *       INGEST_KEY  the same value as INGEST_KEY in Netlify
 *  3. Run testParse -> allow access -> check the log (Execution log).
 *  4. Set DRY_RUN = false, Save, run "run" once, then run installTrigger once.
 *
 * Labels: tracked = imported; not-txn = Slice email that is not a transaction. Remove a label to re-read it.
 */

const DRY_RUN = true;                      // true: log only. Set to false once testParse looks right.
const SEARCH = 'in:inbox -label:tracked -label:not-txn newer_than:120d'; // this inbox only receives Slice mail

function run() {
  const props = PropertiesService.getScriptProperties();
  const apiUrl = props.getProperty('API_URL'), key = props.getProperty('INGEST_KEY');
  if (!DRY_RUN && (!apiUrl || !key)) throw new Error('Set API_URL and INGEST_KEY in Project Settings -> Script properties');

  const tracked = label_('tracked'), notTxn = label_('not-txn');
  const threads = GmailApp.search(SEARCH, 0, 50);
  const items = [], done = [], skipped = [];

  for (const thread of threads) {
    let allRead = true, anyTxn = false;
    for (const msg of thread.getMessages()) {
      for (const src of sources_(msg)) {
        const p = parseSlice(src.subject, src.body);
        if (p === null) { allRead = false; Logger.log('NOT READ (left for later): ' + src.subject); continue; }
        if (p === 'skip') continue;
        anyTxn = true;
        items.push({ ref: p.rrn ? 'rrn:' + p.rrn : src.ref, date: p.date || ist_(src.date),
                     amount: p.amount, merchant: p.merchant, kind: p.kind });
      }
    }
    if (allRead) (anyTxn ? done : skipped).push(thread);
  }

  Logger.log(`${items.length} transaction(s) found`);
  items.forEach(i => Logger.log(`  ${i.date}  ${i.kind}  ₹${i.amount}  ${i.merchant}  (${i.ref})`));
  if (DRY_RUN) { Logger.log('DRY_RUN is on: nothing sent, nothing labelled.'); return; }

  for (let i = 0; i < items.length; i += 100) { // the API takes up to 100 per call
    const res = UrlFetchApp.fetch(apiUrl, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'X-Ingest-Key': key },
      payload: JSON.stringify({ items: items.slice(i, i + 100) }),
    });
    if (res.getResponseCode() !== 200) throw new Error('Ingest failed ' + res.getResponseCode() + ': ' + res.getContentText());
    Logger.log('Server: ' + res.getContentText());
  }
  done.forEach(t => t.addLabel(tracked));
  skipped.forEach(t => t.addLabel(notTxn));
}

/** The email itself, or, if it carries forwarded emails as .eml attachments, each of those. */
function sources_(msg) {
  let raws = msg.getAttachments({ includeInlineImages: false })
    .filter(a => /rfc822/i.test(a.getContentType()) || /\.eml$/i.test(a.getName()))
    .map(a => a.getDataAsString('UTF-8'));
  // getAttachments() often leaves out attached emails ("Forward as attachment"), so read the raw message too.
  if (!raws.length && /message\/rfc822|\.eml"?/i.test(msg.getRawContent())) raws = attachedEmails_(msg.getRawContent());
  if (!raws.length) return [{ ref: msg.getId(), subject: msg.getSubject(), body: msg.getPlainBody(), date: msg.getDate() }];
  return raws.map((raw, i) => {
    const m = mimeText_(raw);
    return { ref: msg.getId() + ':' + i, subject: m.subject, body: m.text, date: m.date ? new Date(m.date) : msg.getDate() };
  });
}

/** Every email attached inside a raw MIME message (message/rfc822 parts, or .eml files). */
function attachedEmails_(raw) {
  const cut = raw.search(/\r?\n\r?\n/);
  if (cut < 0) return [];
  const head = raw.slice(0, cut).replace(/\r?\n[ \t]+/g, ' ');
  const body = raw.slice(cut).replace(/^\r?\n\r?\n/, '');
  const ctype = ((head.match(/^content-type:\s*([^;\r\n]+)/im) || [])[1] || '').toLowerCase().trim();
  const enc = ((head.match(/^content-transfer-encoding:\s*(\S+)/im) || [])[1] || '').toLowerCase();
  const isEml = /\.eml"?\s*$/im.test((head.match(/(?:file)?name\*?=\s*"?([^";\r\n]+)/i) || [])[1] || '');
  if (ctype === 'message/rfc822' || isEml) {
    return [enc === 'base64' ? Utilities.newBlob(Utilities.base64Decode(body.replace(/[^A-Za-z0-9+\/=]/g, ''))).getDataAsString('UTF-8') : body];
  }
  if (ctype.indexOf('multipart/') !== 0) return [];
  const b = head.match(/boundary="?([^";\r\n]+)"?/i);
  if (!b) return [];
  const out = [];
  for (const part of body.split('--' + b[1]).slice(1)) {
    if (/^--/.test(part)) break;
    out.push.apply(out, attachedEmails_(part.replace(/^\r?\n/, '')));
  }
  return out;
}

/**
 * Reads one Slice email. Format (Dec 2026):
 *   ₹80 spent on your slice credit card xx3005 via UPI.
 *   Transaction date  11-Dec-26
 *   To                Trr chicken and mutton shop
 *   RRN               876111132832
 * Returns {kind, amount, merchant, date, rrn} | 'skip' (not a transaction) | null (looks like one, could not read).
 */
function parseSlice(subject, body) {
  const text = clean_(subject + '\n' + body);

  // slice atom (savings pot): "You've added ₹620 to your Vacation atom. Your updated balance is now ₹6731.95."
  const atom = text.match(/added\D{0,8}?([\d,]+(?:\.\d{1,2})?)\D{0,8}?to your\W{0,3}(.+?)\W{0,3}atom\b/i);
  if (atom) return { kind: 'save', amount: Number(atom[1].replace(/,/g, '')), merchant: atom[2].trim() + ' atom', date: null, rrn: null };
  if (/\batom\b/i.test(text) && /(?:₹|rs\.?|inr) ?\d/i.test(text)) return null; // e.g. a withdrawal: format not known yet, retry later

  let kind = null;
  if (/\bspent on your slice/i.test(text) || /spent (?:on|using|via)/i.test(text)) kind = 'spend';
  else if (/refund|reversal|reversed|credited back/i.test(text)) kind = 'refund';          // TODO confirm with a refund email
  else if (/received your repayment|repayment of (?:₹|rs\.?|inr)|payment (?:of .{0,30})?(?:has been )?(?:received|successful)|received (?:your |a )?payment/i.test(text)) kind = 'payment'; // "We've received your repayment of ₹17,000 for the slice credit card"
  if (!kind) return 'skip';

  const a = text.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (!a) return null;
  const amount = Number(a[1].replace(/,/g, ''));
  if (!(amount > 0)) return null;

  // "To <merchant> RRN ..." (capital T, no colon, so a forwarded email's "To: me" header never matches)
  let merchant = '';
  const m = text.match(/\bTo (.+?) (?:RRN|Ref|UPI Ref|Best,|Team slice)\b/) || text.match(/\b(?:at|to) ([A-Za-z0-9&@*.\-' ]{2,50}?)(?= (?:on|via|RRN)\b|[.,]|$)/);
  if (m && !/^(?:your|the|slice)\b/i.test(m[1])) merchant = m[1].trim().replace(/\s+/g, ' ');
  if (kind === 'payment') merchant = 'Slice bill payment';

  let date = null;
  const d = text.match(/Transaction date:? (\d{1,2})[-\/ ]([A-Za-z]{3,9}|\d{1,2})[-\/ ](\d{2,4})/i) ||
            text.match(/\b(\d{1,2})[-\/ ]([A-Za-z]{3}|\d{1,2})[-\/ ](\d{2,4})\b/);
  if (d) date = toIso_(d[1], d[2], d[3]);

  const r = text.match(/\bRRN:? (\d{6,20})\b/i);
  return { kind, amount, merchant, date, rrn: r ? r[1] : null };
}

/** Logs how recent emails are read. Changes nothing, sends nothing. */
function testParse() {
  const threads = GmailApp.search('in:inbox newer_than:120d', 0, 30);
  if (!threads.length) Logger.log('Inbox is empty: forward a Slice email to this account first.');
  for (const t of threads) for (const msg of t.getMessages()) {
    const srcs = sources_(msg);
    Logger.log(`${ist_(msg.getDate())} | ${msg.getSubject()} | ${srcs.length > 1 || srcs[0].ref !== msg.getId() ? srcs.length + ' attached email(s)' : 'email'}`);
    for (const s of srcs) {
      const p = parseSlice(s.subject, s.body);
      Logger.log('    -> ' + (p === null ? 'NOT READ: ' + clean_(s.body).slice(0, 300) : p === 'skip' ? 'not a transaction: ' + clean_(s.body).slice(0, 70) : JSON.stringify(p)));
    }
  }
}

function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('run').timeBased().everyMinutes(5).create();
  Logger.log('Installed: run() every 5 minutes.');
}

// ---------------------------------------------------------------- helpers

/** Minimal MIME reader for a forwarded .eml: returns {subject, date, text}, preferring text/plain over HTML. */
function mimeText_(raw) {
  const cut = raw.search(/\r?\n\r?\n/);
  const head = (cut < 0 ? raw : raw.slice(0, cut)).replace(/\r?\n[ \t]+/g, ' ');
  const body = cut < 0 ? '' : raw.slice(cut).replace(/^\r?\n\r?\n/, '');
  const h = name => { const m = head.match(new RegExp('^' + name + ':\\s*(.*)$', 'im')); return m ? m[1].trim() : ''; };
  const ctype = (h('content-type').split(';')[0] || 'text/plain').toLowerCase();
  const out = { subject: decodeWords_(h('subject')), date: h('date'), text: '', html: false };

  if (ctype.indexOf('multipart/') === 0) {
    const b = head.match(/boundary="?([^";\r\n]+)"?/i);
    if (!b) return out;
    let plain = '', html = '';
    for (const part of body.split('--' + b[1]).slice(1)) {
      if (/^--/.test(part)) break;
      const r = mimeText_(part.replace(/^\r?\n/, ''));
      if (r.html) html = html || r.text; else plain = plain || r.text;
    }
    out.text = plain || html;
    return out;
  }
  if (ctype === 'message/rfc822') { const inner = mimeText_(body); inner.subject = inner.subject || out.subject; return inner; }
  if (ctype.indexOf('text/') !== 0) return out;

  const charset = ((h('content-type').match(/charset="?([^";]+)"?/i) || [])[1] || 'UTF-8');
  const text = decodeBody_(body, h('content-transfer-encoding').toLowerCase(), charset);
  out.html = ctype === 'text/html';
  out.text = out.html ? htmlToText_(text) : text;
  return out;
}

function decodeBody_(body, enc, charset) {
  if (enc === 'base64') return Utilities.newBlob(Utilities.base64Decode(body.replace(/[^A-Za-z0-9+\/=]/g, ''))).getDataAsString(charset);
  if (enc === 'quoted-printable') {
    const s = body.replace(/=\r?\n/g, ''), bytes = [];
    for (let i = 0; i < s.length; i++) {
      const hex = s.substr(i + 1, 2);
      if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) { const v = parseInt(hex, 16); bytes.push(v > 127 ? v - 256 : v); i += 2; }
      else { const c = s.charCodeAt(i); bytes.push(c > 127 ? 63 : c); }
    }
    return Utilities.newBlob(bytes).getDataAsString(charset);
  }
  return body;
}

function htmlToText_(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&rupee;/gi, '₹');
}

/** Decodes =?UTF-8?B?...?= / =?UTF-8?Q?...?= words in a header. */
function decodeWords_(s) {
  return s.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs, mode, data) => {
    try {
      if (mode.toUpperCase() === 'B') return Utilities.newBlob(Utilities.base64Decode(data)).getDataAsString(cs);
      return decodeBody_(data.replace(/_/g, ' '), 'quoted-printable', cs);
    } catch (e) { return data; }
  });
}

function label_(name) { return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); }
function ist_(d) { return Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'); }
function toIso_(dd, mm, yy) {
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const m = isNaN(mm) ? months[String(mm).slice(0, 3).toLowerCase()] : Number(mm);
  const y = String(yy).length === 2 ? 2000 + Number(yy) : Number(yy);
  const day = Number(dd);
  if (!m || m > 12 || day < 1 || day > 31 || y < 2020) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Email text with invisible characters removed and all whitespace (incl. non-breaking) collapsed to one space. */
function clean_(s) {
  return String(s || '')
    .replace(/&zwnj;|&zwj;|&shy;|[​-‏⁠﻿­͏]/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\s ]+/g, ' ')
    .trim();
}
