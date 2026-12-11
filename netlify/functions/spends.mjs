// GET /api/spends?month=YYYY-MM -> every spend in that month (card + bank, trips, refunds)
// and the monthly totals for the 6 months ending there. Categories are summed in the browser.
import { handle, json, db, HttpError } from '../lib/http.mjs';

export default handle(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET');
  const q = new URL(req.url).searchParams.get('month');
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(q || '') ? q : new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;

  const sql = db();
  const [items, history] = await sql.transaction([
    sql`select e.id, e.date::text, e.type, e.amount::float8, e.note, e.merchant, coalesce(e.category, 'Other') as category,
               e.on_card, e.source, e.trip_id, t.name as trip
        from entries e left join trips t on t.id = e.trip_id
        where e.type in ('expense', 'refund', 'trip_expense') and e.date >= ${start} and e.date < ${end}
        order by e.date desc, e.id desc`,
    sql`select to_char(date_trunc('month', date), 'YYYY-MM') as month,
               sum(case when type = 'refund' then -amount else amount end)::float8 as total
        from entries
        where type in ('expense', 'refund', 'trip_expense')
          and date >= (${start}::date - interval '5 months') and date < ${end}
        group by 1 order by 1`,
  ], { readOnly: true });

  return json({ month, items, history });
});

export const config = { path: '/api/spends' };
