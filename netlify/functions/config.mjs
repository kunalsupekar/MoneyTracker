// The editable setup of the tracker.
//   PUT    /api/settings   {income?, card_limit?, statement_day?, monthly_pay?, use_collected?, outstanding?}
//          "outstanding" (from the Slice app) is stored as an adjustment entry for the difference.
//   POST   /api/fixed      {name, amount}      PUT /api/fixed/:id {name?, amount?}    DELETE /api/fixed/:id
//   PUT    /api/goals      {name, target}   (target null removes the goal)
//   DELETE /api/receivables/:id               (remove money someone owes you, e.g. added by mistake)
//   POST   /api/trips      {name, month?, budget?}   PUT /api/trips/:id {name?, budget?}   DELETE /api/trips/:id
import { handle, json, readJson, route, db, money, text, id, todayIST, HttpError } from '../lib/http.mjs';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const opt = (o, k, fn) => (has(o, k) && o[k] !== null && o[k] !== '' ? fn(o[k]) : null);

export default handle(async (req) => {
  const sql = db();
  const [res, rawId] = route(req);
  const m = req.method;
  const b = m === 'POST' || m === 'PUT' ? await readJson(req) : {};

  if (res === 'settings' && m === 'PUT') {
    const income = opt(b, 'income', v => money(v, { allowZero: true }));
    const limit = opt(b, 'card_limit', v => money(v));
    const pay = opt(b, 'monthly_pay', v => money(v, { allowZero: true }));
    const useCollected = has(b, 'use_collected') ? !!b.use_collected : null;
    const setDay = has(b, 'statement_day');
    const day = opt(b, 'statement_day', v => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 31) throw new HttpError(400, 'Statement day must be 1 to 31');
      return n;
    });
    const out = opt(b, 'outstanding', v => money(v, { allowZero: true }));

    const queries = [sql`
      update settings set
        income        = coalesce(${income}::numeric, income),
        card_limit    = coalesce(${limit}::numeric, card_limit),
        monthly_pay   = coalesce(${pay}::numeric, monthly_pay),
        use_collected = coalesce(${useCollected}::boolean, use_collected),
        statement_day = case when ${setDay}::boolean then ${day}::int else statement_day end
      where id = 1`];
    if (out !== null) queries.push(sql`
      insert into entries (date, type, amount, note, on_card)
      select ${todayIST()}::date, 'adjustment', ${out}::numeric - c.amount, 'Set from Slice app', true
      from card_outstanding c where ${out}::numeric <> c.amount`);
    await sql.transaction(queries);
    return json({ ok: true });
  }

  if (res === 'receivables' && m === 'DELETE' && rawId) {
    await sql`delete from receivables where id = ${id(rawId)}`;   // its repayments go with it (cascade)
    return json({ ok: true });
  }

  if (res === 'goals' && m === 'PUT') {
    const name = text(b.name, 80);
    if (!name) throw new HttpError(400, 'Which savings place?');
    const target = opt(b, 'target', v => money(v));
    if (target === null) await sql`delete from savings_goals where name = ${name}`;
    else await sql`insert into savings_goals (name, target) values (${name}, ${target})
                   on conflict (name) do update set target = excluded.target`;
    return json({ ok: true });
  }

  if (res === 'fixed') {
    if (m === 'POST' && !rawId) {
      const [row] = await sql`insert into fixed_costs (name, amount, sort)
        values (${text(b.name, 80) || 'New cost'}, ${money(b.amount ?? 0, { allowZero: true })},
                (select coalesce(max(sort), 0) + 1 from fixed_costs)) returning id`;
      return json({ id: row.id }, 201);
    }
    if (m === 'PUT' && rawId) {
      const name = opt(b, 'name', v => text(v, 80) || 'Cost');
      const amount = opt(b, 'amount', v => money(v, { allowZero: true }));
      const rows = await sql`update fixed_costs set name = coalesce(${name}::text, name),
        amount = coalesce(${amount}::numeric, amount) where id = ${id(rawId)} returning id`;
      if (!rows.length) throw new HttpError(404, 'Not found');
      return json({ ok: true });
    }
    if (m === 'DELETE' && rawId) {
      await sql`delete from fixed_costs where id = ${id(rawId)}`;
      return json({ ok: true });
    }
  }

  if (res === 'trips') {
    if (m === 'POST' && !rawId) {
      const name = text(b.name, 80);
      if (!name) throw new HttpError(400, 'Give the trip a name');
      const month = /^\d{4}-\d{2}$/.test(b.month || '') ? b.month : todayIST().slice(0, 7);
      const [row] = await sql`insert into trips (name, month, budget)
        values (${name}, ${month}, ${opt(b, 'budget', v => money(v))}) returning id`;
      return json({ id: row.id }, 201);
    }
    if (m === 'PUT' && rawId) {
      const name = opt(b, 'name', v => text(v, 80) || 'Trip');
      const setBudget = has(b, 'budget');
      const budget = opt(b, 'budget', v => money(v));
      const rows = await sql`update trips set name = coalesce(${name}::text, name),
        budget = case when ${setBudget}::boolean then ${budget}::numeric else budget end
        where id = ${id(rawId)} returning id`;
      if (!rows.length) throw new HttpError(404, 'Not found');
      return json({ ok: true });
    }
    if (m === 'DELETE' && rawId) {
      await sql`delete from trips where id = ${id(rawId)}`;
      return json({ ok: true });
    }
  }

  throw new HttpError(405, 'Not supported');
});

export const config = {
  path: ['/api/settings', '/api/goals', '/api/receivables/:id', '/api/fixed', '/api/fixed/:id', '/api/trips', '/api/trips/:id'],
};
