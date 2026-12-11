/**
 * Money Tracker: Slice email importer.
 * Runs inside the DEDICATED Gmail account that receives your forwarded Slice emails.
 * Every 5 minutes it reads new Slice emails, pulls out amount / merchant / date / kind,
 * posts them to https://<your site>/api/ingest, and labels the thread so it is read once.
 *
 * Setup (once):
 *  1. script.google.com -> New project (signed in as the dedicated Gmail). Paste this file.
 *  2. Project Settings (gear) -> Script properties -> add:
 *       API_URL     https://money.yourdomain.com/api/ingest   (or your .netlify.app URL)
 *       INGEST_KEY  the same value as INGEST_KEY in Netlify
 *  3. Run testParse  -> allow Gmail access -> read the log. Each recent Slice email shows what was read.
 *     If an email shows "NOT READ" or a wrong amount/merchant, send a masked copy so the parser can be fixed.
 *  4. Run run once with DRY_RUN = true, check the log, then set DRY_RUN = false.
 *  5. Run installTrigger once. Done: it now runs every 5 minutes, forever, for free.
 *
 * Labels it uses:  tracked  = imported (or already in the app)
 *                  not-txn  = a Slice email that is not a transaction (offers, OTPs, statements)
 * To re-import an email, remove its label.
 */

const DRY_RUN = true;                     // true: only log what it would send. Set false when the log looks right.
const SLICE_SEARCH = 'from:(sliceit.com OR slice.bank.in OR sliceit.in)'; // TODO confirm the sender from a real email
const LOOKBACK = 'newer_than:30d';

function run() {
  const props = PropertiesService.getScriptProperties();
  const apiUrl = props.getProperty('API_URL'), key = props.getProperty('INGEST_KEY');
  if (!DRY_RUN && (!apiUrl || !key)) throw new Error('Set API_URL and INGEST_KEY in Project Settings -> Script properties');

  const tracked = label_('tracked'), notTxn = label_('not-txn');
  const threads = GmailApp.search(`${SLICE_SEARCH} -label:tracked -label:not-txn ${LOOKBACK}`, 0, 50);
  const items = [], done = [], skipped = [];

  for (const thread of threads) {
    let allRead = true, anyTxn = false;
    for (const msg of thread.getMessages()) {
      const p = parseSlice(msg.getSubject(), msg.getPlainBody());
      if (p === null) { allRead = false; Logger.log('NOT READ (left for later): ' + msg.getSubject()); continue; }
      if (p === 'skip') continue;
      anyTxn = true;
      items.push({ ref: msg.getId(), date: p.date || ist_(msg.getDate()), amount: p.amount, merchant: p.merchant, kind: p.kind });
    }
    if (allRead) (anyTxn ? done : skipped).push(thread);
  }

  Logger.log(`${items.length} transaction(s) found`);
  items.forEach(i => Logger.log(`  ${i.date}  ${i.kind}  ₹${i.amount}  ${i.merchant}`));
  if (DRY_RUN) { Logger.log('DRY_RUN is on: nothing sent, nothing labelled.'); return; }

  if (items.length) {
    const res = UrlFetchApp.fetch(apiUrl, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'X-Ingest-Key': key },
      payload: JSON.stringify({ items }),
    });
    if (res.getResponseCode() !== 200) throw new Error('Ingest failed ' + res.getResponseCode() + ': ' + res.getContentText());
    Logger.log('Server: ' + res.getContentText());
  }
  done.forEach(t => t.addLabel(tracked));
  skipped.forEach(t => t.addLabel(notTxn));
}

/**
 * Reads one Slice email.
 * Returns {kind, amount, merchant, date?}  for a transaction,
 *         'skip'                             for a Slice email that is not a transaction,
 *         null                               when it looks like a transaction but could not be read (left unlabelled).
 * Built from common Indian card-alert wording; tune the patterns with a real Slice email.
 */
function parseSlice(subject, body) {
  const text = (subject + '\n' + body).replace(/\s+/g, ' ');
  if (/\botp\b|one time password|statement is ready|offer|cashback offer|reward|kyc|login/i.test(subject) &&
      !/spent|debited|refund|payment received/i.test(text)) return 'skip';

  let kind = null;
  if (/refund|reversal|reversed|credited back/i.test(text)) kind = 'refund';
  else if (/payment (?:of .{0,30})?(?:has been )?(?:received|successful)|received (?:your |a )?payment|repayment (?:received|successful)|bill payment/i.test(text)) kind = 'payment';
  else if (/spent|debited|purchase|transaction of|paid (?:to|at)|used (?:your|at)/i.test(text)) kind = 'spend';
  if (!kind) return 'skip';

  const a = text.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (!a) return null;
  const amount = Number(a[1].replace(/,/g, ''));
  if (!(amount > 0)) return null;

  let merchant = '';
  const m = text.match(/\b(?:at|to|towards)\s+([A-Za-z0-9&@*.\-' ]{2,40}?)(?=\s+(?:on|via|using|for|at|ref|txn|with|is)\b|[.,;]|$)/i);
  if (m && !/your|slice|card|account/i.test(m[1])) merchant = m[1].trim();
  if (!merchant && kind === 'payment') merchant = 'Slice bill payment';

  let date = null;
  const d = text.match(/\b(\d{1,2})[-\/ ](\d{1,2}|[A-Za-z]{3})[-\/ ](\d{2,4})\b/);
  if (d) date = toIso_(d[1], d[2], d[3]);

  return { kind, amount, merchant, date };
}

/** Logs how the last 20 Slice emails are read. Changes nothing. */
function testParse() {
  const threads = GmailApp.search(`${SLICE_SEARCH} ${LOOKBACK}`, 0, 20);
  for (const t of threads) for (const msg of t.getMessages()) {
    const p = parseSlice(msg.getSubject(), msg.getPlainBody());
    Logger.log(`${ist_(msg.getDate())} | ${msg.getFrom()} | ${msg.getSubject()}\n    -> ` +
      (p === null ? 'NOT READ' : p === 'skip' ? 'not a transaction' : JSON.stringify(p)));
  }
  if (!threads.length) Logger.log('No emails matched ' + SLICE_SEARCH + '. Check the sender address on a forwarded Slice email.');
}

function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('run').timeBased().everyMinutes(5).create();
  Logger.log('Installed: run() every 5 minutes.');
}

function label_(name) { return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); }
function ist_(d) { return Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'); }
function toIso_(dd, mm, yy) {
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const m = isNaN(mm) ? months[String(mm).toLowerCase()] : Number(mm);
  const y = String(yy).length === 2 ? 2000 + Number(yy) : Number(yy);
  const day = Number(dd);
  if (!m || m > 12 || day < 1 || day > 31 || y < 2020) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
