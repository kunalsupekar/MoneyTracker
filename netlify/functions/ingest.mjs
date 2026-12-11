// POST /api/ingest   (called by the Google Apps Script, not the browser)
// Header: X-Ingest-Key: <INGEST_KEY>
// Body:   { "items": [ { "ref": "<gmail message id>", "date": "2026-12-11", "amount": 450,
//                        "merchant": "SWIGGY", "kind": "spend" | "refund" | "payment" | "save" | "withdraw" } ] }
// Each Gmail message id is stored as source_ref with source 'email'; UNIQUE(source, source_ref)
// means sending the same email twice inserts it once. Returns { inserted, duplicates }.
import { handle, json, readJson, db, money, isoDate, text, sameSecret, HttpError } from '../lib/http.mjs';
import { guessCategory } from '../lib/categories.mjs';

const TYPE = { spend: 'expense', refund: 'refund', payment: 'card_payment', save: 'saving', withdraw: 'saving_withdrawal' };
const ON_CARD = new Set(['expense', 'refund', 'card_payment']);   // savings (slice atom) never touch the card

export default handle(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
  const key = process.env.INGEST_KEY;
  if (!key || key.length < 24) throw new HttpError(500, 'INGEST_KEY is not set');
  if (!sameSecret(req.headers.get('x-ingest-key') || '', key)) throw new HttpError(401, 'Bad ingest key');

  const body = await readJson(req);
  const items = Array.isArray(body.items) ? body.items : [body];
  if (!items.length || items.length > 100) throw new HttpError(400, 'Send 1 to 100 items');

  const sql = db();
  const queries = items.map((it, i) => {
    const type = TYPE[it.kind];
    if (!type) throw new HttpError(400, `Item ${i}: kind must be spend, refund, payment, save or withdraw`);
    const ref = text(it.ref, 200);
    if (!ref) throw new HttpError(400, `Item ${i}: ref (Gmail message id) is required`);
    const merchant = text(it.merchant, 120);
    const category = type === 'expense' || type === 'refund' ? guessCategory(merchant) : null;
    return sql`insert into entries (date, type, amount, note, merchant, category, on_card, source, source_ref)
               values (${isoDate(it.date)}, ${type}, ${money(it.amount)}, ${merchant}, ${merchant || null},
                       ${category}, ${ON_CARD.has(type)}, 'email', ${ref})
               on conflict (source, source_ref) do nothing
               returning id`;
  });
  const results = await sql.transaction(queries);
  const inserted = results.filter(r => r.length).length;
  return json({ inserted, duplicates: items.length - inserted });
}, { auth: false });

export const config = { path: '/api/ingest' };
