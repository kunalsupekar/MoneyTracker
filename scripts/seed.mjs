// Creates the schema in Neon and loads seed/initial-state.json.
//   npm run db:seed    -> schema + seed, skipped if already seeded
//   npm run db:reset   -> DROPS ALL TABLES, then schema + seed
// Needs Node 22+ (built-in WebSocket, --env-file) and DATABASE_URL in .env.
import { readFile } from 'node:fs/promises';
import { Pool } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.'); process.exit(1); }
const reset = process.argv.includes('--reset');

const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
const seed = JSON.parse(await readFile(new URL('../seed/initial-state.json', import.meta.url), 'utf8'));
const asOf = seed.asOf || new Date().toISOString().slice(0, 10);

const pool = new Pool({ connectionString: url });
const db = await pool.connect();
try {
  if (reset) {
    await db.query('drop table if exists entries, receivables, trips, fixed_costs, settings cascade');
    console.log('Dropped existing tables.');
  }
  await db.query(schema);
  console.log('Schema is in place.');

  const { rows } = await db.query('select count(*)::int as n from settings');
  if (rows[0].n > 0) {
    console.log('Already seeded; nothing changed. Use "npm run db:reset" to wipe and reseed.');
  } else {
    await db.query('begin');
    await db.query(
      `insert into settings (id, card_name, card_limit, statement_day, income, monthly_pay, use_collected, balance_as_of)
       values (1, $1, $2, $3, $4, $5, $6, $7)`,
      [seed.card?.name || 'Slice', seed.card?.limit || 0, seed.card?.statementDay || null,
       seed.income || 0, seed.monthlyPay || 0, seed.useCollected !== false, asOf]);

    for (const [i, f] of (seed.fixed || []).entries())
      await db.query('insert into fixed_costs (name, amount, sort) values ($1, $2, $3)', [f.name, f.amount || 0, i]);

    for (const t of seed.trips || [])
      await db.query('insert into trips (name, month, budget) values ($1, $2, $3)', [t.name, t.month || null, t.budget || null]);

    for (const r of seed.receivables || []) {
      const { rows: [row] } = await db.query(
        'insert into receivables (person, note, amount, created_on) values ($1, $2, $3, $4) returning id',
        [r.person, r.note || '', r.amount, asOf]);
      if (r.received > 0)
        await db.query(
          `insert into entries (date, type, amount, note, person, receivable_id, source)
           values ($1, 'repayment', $2, $3, $4, $5, 'seed')`,
          [asOf, r.received, r.note || '', r.person, row.id]);
    }

    if (seed.card?.outstanding)
      await db.query(
        `insert into entries (date, type, amount, note, on_card, source, source_ref)
         values ($1, 'adjustment', $2, 'Opening balance from Slice app', true, 'seed', 'opening')`,
        [asOf, seed.card.outstanding]);

    for (const [i, x] of (seed.extraIncome || []).entries())
      await db.query(
        `insert into entries (date, type, amount, note, source, source_ref) values ($1, 'extra_income', $2, $3, 'seed', $4)`,
        [x.date || asOf, x.amount, x.note || '', 'extra-' + i]);

    await db.query('commit');
    const { rows: [o] } = await db.query('select amount::float8 as amount from card_outstanding');
    console.log(`Seeded. Card outstanding is now ₹${o.amount.toLocaleString('en-IN')}.`);
  }
} catch (e) {
  await db.query('rollback').catch(() => {});
  console.error('Seed failed:', e.message);
  process.exitCode = 1;
} finally {
  db.release();
  await pool.end();
}
