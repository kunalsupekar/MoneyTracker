// GET /api/state?month=YYYY-MM -> everything the dashboard needs, in one round trip to Neon.
// "month" is the phone's local month, so IST month boundaries are right.
import { handle, json, db, HttpError } from '../lib/http.mjs';
import { CATEGORIES } from '../lib/categories.mjs';

export default handle(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET');
  const q = new URL(req.url).searchParams.get('month');
  const now = new Date(Date.now() + 330 * 60000);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q || '') ? q : now.toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;

  const sql = db();
  const [settings, fixed, trips, receivables, outstanding, byType, spendBy, extraThis, extraBefore,
         savingsTotal, savingsMonth, savingsWhere, savingsEntries, activity, tripEntries] =
    await sql.transaction([
      sql`select card_name, card_limit::float8, statement_day, income::float8, monthly_pay::float8, use_collected
          from settings where id = 1`,
      sql`select id, name, amount::float8 from fixed_costs order by sort, id`,
      sql`select t.id, t.name, t.month, t.budget::float8,
                 coalesce(sum(e.amount), 0)::float8 as spent,
                 coalesce(sum(e.amount) filter (where e.on_card), 0)::float8 as spent_on_card
          from trips t left join entries e on e.trip_id = t.id and e.type = 'trip_expense'
          group by t.id order by t.id`,
      sql`select id, person, note, amount::float8, received::float8, created_on::text, entry_id
          from receivable_status order by created_on, id`,
      sql`select amount::float8 from card_outstanding`,
      sql`select type, sum(amount)::float8 as total from entries
          where date >= ${start} and date < ${end} group by type`,
      sql`select on_card, sum(case when type = 'refund' then -amount else amount end)::float8 as total from entries
          where type in ('expense', 'refund') and date >= ${start} and date < ${end} group by on_card`,
      sql`select id, date::text, amount::float8, note from entries
          where type = 'extra_income' and date >= ${start} and date < ${end} order by date desc, id desc`,
      sql`select coalesce(sum(amount), 0)::float8 as total from entries where type = 'extra_income' and date < ${start}`,
      sql`select amount::float8 from savings_total`,
      sql`select coalesce(sum(case when type = 'saving' then amount else -amount end), 0)::float8 as total from entries
          where type in ('saving', 'saving_withdrawal') and date >= ${start} and date < ${end}`,
      sql`select coalesce(nullif(note, ''), 'Savings') as name,
                 sum(case when type = 'saving' then amount else -amount end)::float8 as total
          from entries where type in ('saving', 'saving_withdrawal')
          group by 1 having sum(case when type = 'saving' then amount else -amount end) <> 0 order by 2 desc`,
      sql`select id, date::text, type, amount::float8, coalesce(nullif(note, ''), 'Savings') as place, source from entries
          where type in ('saving', 'saving_withdrawal') order by date desc, id desc limit 300`,
      sql`select id, date::text, type, amount::float8, note, person, category, on_card, source, trip_id, receivable_id
          from entries order by date desc, id desc limit 150`,
      sql`select id, trip_id, date::text, amount::float8, note, on_card from entries
          where type = 'trip_expense' order by date desc, id desc limit 60`,
    ], { readOnly: true });

  if (!settings.length) throw new HttpError(500, 'Database is not seeded yet: run npm run db:seed');
  const spend = { card: 0, bank: 0 };
  for (const r of spendBy) spend[r.on_card ? 'card' : 'bank'] = r.total;

  return json({
    settings: settings[0],
    outstanding: outstanding[0].amount,
    fixed,
    trips,
    receivables,
    month: { key: month, byType: Object.fromEntries(byType.map(r => [r.type, r.total])), spend },
    extra: { thisMonth: extraThis, earlier: extraBefore[0].total },
    savings: { total: savingsTotal[0].amount, thisMonth: savingsMonth[0].total, byWhere: savingsWhere, entries: savingsEntries },
    categories: CATEGORIES,
    activity,
    tripEntries,
  });
});

export const config = { path: '/api/state' };
