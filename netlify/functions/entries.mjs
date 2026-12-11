// POST   /api/entries      {kind, amount, date?, note?, ...}  -> {id}
// PATCH  /api/entries/:id  {category}                          -> {ok}   (re-categorise a spend)
// POST   /api/entries/:id/split {people[], share}              -> part of a spend was for friends
// DELETE /api/entries/:id                                       -> {ok}
//
// kind (what the phone's add sheet sends) -> entry type (CLAUDE.md accounting rules)
//   spend    -> expense           paid_from 'card' (Slice, adds to outstanding) or 'bank' (spending only)
//                                 + one receivable per person if split: people[], share
//   refund   -> refund            (on the card)
//   payment  -> card_payment
//   lend     -> lent              (+ receivable for person)
//   repaid   -> repayment         (receivable_id; capped at what is still owed)
//   extra    -> extra_income
//   trip     -> trip_expense      (trip_id, on_card)
//   save     -> saving            (note = where: SIP, FD, RD...)
//   withdraw -> saving_withdrawal
import { handle, json, readJson, route, db, money, isoDate, text, id, HttpError } from '../lib/http.mjs';
import { guessCategory, knownCategory } from '../lib/categories.mjs';

export default handle(async (req) => {
  const sql = db();
  const [, rawId, sub] = route(req);

  if (req.method === 'DELETE') {
    const rows = await sql`delete from entries where id = ${id(rawId)} returning id`;
    if (!rows.length) throw new HttpError(404, 'Entry not found');
    return json({ ok: true });
  }
  // POST /api/entries/:id/split {people[], share} -> part (or all) of an existing spend was for friends:
  // each person now owes you `share`, and your own spending drops by that much. The card is unchanged.
  if (req.method === 'POST' && rawId && sub === 'split') {
    const b = await readJson(req);
    const people = [...new Set((Array.isArray(b.people) ? b.people : []).map(p => text(p, 60)).filter(Boolean))].slice(0, 10);
    if (!people.length) throw new HttpError(400, 'Who was it for?');
    const share = money(b.share);
    const rows = await sql`
      insert into receivables (person, note, amount, created_on, entry_id)
      select p, coalesce(nullif(e.note, ''), nullif(e.merchant, ''), 'Spend'), ${share}::numeric, e.date, e.id
      from entries e, unnest(${people}::text[]) as p
      where e.id = ${id(rawId)} and e.type in ('expense', 'trip_expense')
        and ${share}::numeric * ${people.length}::int
            <= e.amount - coalesce((select sum(r.amount) from receivables r where r.entry_id = e.id), 0)
      returning id`;
    if (!rows.length) throw new HttpError(400, 'Their shares add up to more than what is left of this spend');
    return json({ ids: rows.map(r => r.id) }, 201);
  }
  if (req.method === 'PATCH' && rawId) {
    const b = await readJson(req);
    const category = knownCategory(b.category);
    if (!category) throw new HttpError(400, 'Unknown category');
    const rows = await sql`update entries set category = ${category} where id = ${id(rawId)} returning id`;
    if (!rows.length) throw new HttpError(404, 'Entry not found');
    return json({ ok: true });
  }
  if (req.method !== 'POST' || rawId) throw new HttpError(405, 'Use POST /api/entries, PATCH or DELETE /api/entries/:id');

  const b = await readJson(req);
  const amount = money(b.amount);
  const date = isoDate(b.date);
  const note = text(b.note);
  const category = knownCategory(b.category) || guessCategory(note);
  let rows;

  switch (b.kind) {
    case 'spend': {
      const onCard = b.paid_from !== 'bank';
      const people = [...new Set((Array.isArray(b.people) ? b.people : []).map(p => text(p, 60)).filter(Boolean))].slice(0, 10);
      const share = people.length ? money(b.share) : 0;
      if (people.length) {
        if (share * people.length > amount) throw new HttpError(400, 'Their shares add up to more than the bill');
        rows = await sql`
          with e as (
            insert into entries (date, type, amount, note, merchant, category, on_card)
            values (${date}, 'expense', ${amount}, ${note}, ${note || null}, ${category}, ${onCard}) returning id
          ), r as (
            insert into receivables (person, note, amount, created_on, entry_id)
            select p, ${note || 'Split'}::text, ${share}::numeric, ${date}::date, e.id
            from e, unnest(${people}::text[]) as p
          )
          select id from e`;
      } else {
        rows = await sql`insert into entries (date, type, amount, note, merchant, category, on_card)
                         values (${date}, 'expense', ${amount}, ${note}, ${note || null}, ${category}, ${onCard}) returning id`;
      }
      break;
    }
    case 'refund':
      rows = await sql`insert into entries (date, type, amount, note, merchant, category, on_card)
                       values (${date}, 'refund', ${amount}, ${note}, ${note || null}, ${category}, true) returning id`;
      break;
    case 'payment':
      rows = await sql`insert into entries (date, type, amount, note, on_card)
                       values (${date}, 'card_payment', ${amount}, ${note}, true) returning id`;
      break;
    case 'extra':
      rows = await sql`insert into entries (date, type, amount, note)
                       values (${date}, 'extra_income', ${amount}, ${note}) returning id`;
      break;
    case 'save':
    case 'withdraw':
      rows = await sql`insert into entries (date, type, amount, note)
                       values (${date}, ${b.kind === 'save' ? 'saving' : 'saving_withdrawal'}, ${amount}, ${note}) returning id`;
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
        insert into entries (date, type, amount, note, category, trip_id, on_card)
        values (${date}, 'trip_expense', ${amount}, ${note}, ${knownCategory(b.category) || guessCategory(note, 'Travel')},
                coalesce(${tripId}::int, (select max(id) from trips)), ${b.on_card !== false})
        returning id`;
      break;
    }
    default:
      throw new HttpError(400, 'Unknown kind of entry');
  }
  return json({ id: rows[0].id }, 201);
});

export const config = { path: ['/api/entries', '/api/entries/:id', '/api/entries/:id/split'] };
