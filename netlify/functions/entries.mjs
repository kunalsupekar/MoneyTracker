// POST   /api/entries      {kind, amount, date?, note?, ...}  -> {id}
// DELETE /api/entries/:id                                    -> {ok}
//
// kind (what the phone's add sheet sends) -> entry type (CLAUDE.md accounting rules)
//   spend   -> expense       (+ one receivable per person if split: people[], share)
//   refund  -> refund
//   payment -> card_payment
//   lend    -> lent          (+ receivable for person)
//   repaid  -> repayment     (receivable_id; capped at what is still owed)
//   extra   -> extra_income
//   trip    -> trip_expense  (trip_id, on_card)
import { handle, json, readJson, route, db, money, isoDate, text, id, HttpError } from '../lib/http.mjs';

export default handle(async (req) => {
  const sql = db();
  const [, rawId] = route(req);

  if (req.method === 'DELETE') {
    const rows = await sql`delete from entries where id = ${id(rawId)} returning id`;
    if (!rows.length) throw new HttpError(404, 'Entry not found');
    return json({ ok: true });
  }
  if (req.method !== 'POST' || rawId) throw new HttpError(405, 'Use POST /api/entries or DELETE /api/entries/:id');

  const b = await readJson(req);
  const amount = money(b.amount);
  const date = isoDate(b.date);
  const note = text(b.note);
  let rows;

  switch (b.kind) {
    case 'spend': {
      const people = [...new Set((Array.isArray(b.people) ? b.people : []).map(p => text(p, 60)).filter(Boolean))].slice(0, 10);
      const share = people.length ? money(b.share) : 0;
      if (people.length) {
        if (share * people.length > amount) throw new HttpError(400, 'Their shares add up to more than the bill');
        rows = await sql`
          with e as (
            insert into entries (date, type, amount, note, merchant, on_card)
            values (${date}, 'expense', ${amount}, ${note}, ${note || null}, true) returning id
          ), r as (
            insert into receivables (person, note, amount, created_on, entry_id)
            select p, ${note || 'Split'}::text, ${share}::numeric, ${date}::date, e.id
            from e, unnest(${people}::text[]) as p
          )
          select id from e`;
      } else {
        rows = await sql`insert into entries (date, type, amount, note, merchant, on_card)
                         values (${date}, 'expense', ${amount}, ${note}, ${note || null}, true) returning id`;
      }
      break;
    }
    case 'refund':
      rows = await sql`insert into entries (date, type, amount, note, merchant, on_card)
                       values (${date}, 'refund', ${amount}, ${note}, ${note || null}, true) returning id`;
      break;
    case 'payment':
      rows = await sql`insert into entries (date, type, amount, note, on_card)
                       values (${date}, 'card_payment', ${amount}, ${note}, true) returning id`;
      break;
    case 'extra':
      rows = await sql`insert into entries (date, type, amount, note)
                       values (${date}, 'extra_income', ${amount}, ${note}) returning id`;
      break;
    case 'lend': {
      const person = text(b.person, 60);
      if (!person) throw new HttpError(400, 'Who owes you?');
      rows = await sql`
        with e as (
          insert into entries (date, type, amount, note, person)
          values (${date}, 'lent', ${amount}, ${note}, ${person}) returning id
        ), r as (
          insert into receivables (person, note, amount, created_on, entry_id)
          select ${person}::text, ${note}::text, ${amount}::numeric, ${date}::date, e.id from e
        )
        select id from e`;
      break;
    }
    case 'repaid': {
      const rid = id(b.receivable_id);
      rows = await sql`
        insert into entries (date, type, amount, note, person, receivable_id)
        select ${date}::date, 'repayment', least(${amount}::numeric, rs.amount - rs.received), rs.note, rs.person, rs.id
        from receivable_status rs
        where rs.id = ${rid} and rs.amount - rs.received > 0
        returning id`;
      if (!rows.length) throw new HttpError(400, 'Nothing is owed on that one any more');
      break;
    }
    case 'trip': {
      const tripId = b.trip_id ? id(b.trip_id) : null;
      rows = await sql`
        insert into entries (date, type, amount, note, trip_id, on_card)
        values (${date}, 'trip_expense', ${amount}, ${note},
                coalesce(${tripId}::int, (select max(id) from trips)), ${b.on_card !== false})
        returning id`;
      break;
    }
    default:
      throw new HttpError(400, 'Unknown kind of entry');
  }
  return json({ id: rows[0].id }, 201);
});

export const config = { path: ['/api/entries', '/api/entries/:id'] };
