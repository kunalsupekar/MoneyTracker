-- Money Tracker schema. Safe to run more than once (scripts/seed.mjs runs it every time).
-- Card outstanding is never stored: it is derived from entries by the card_outstanding view.

create table if not exists settings (
  id            int primary key default 1 check (id = 1),   -- single row
  card_name     text not null default 'Slice',
  card_limit    numeric(12,2) not null default 0,
  statement_day int check (statement_day between 1 and 31),
  income        numeric(12,2) not null default 0,           -- monthly salary
  monthly_pay   numeric(12,2) not null default 0,           -- net amount cleared off the card each month (plan)
  use_collected boolean not null default true               -- plan: money collected from people goes to the card
);

create table if not exists fixed_costs (
  id     serial primary key,
  name   text not null,
  amount numeric(12,2) not null default 0 check (amount >= 0),
  sort   int not null default 0
);

create table if not exists trips (
  id     serial primary key,
  name   text not null,
  month  text,                        -- 'YYYY-MM'
  budget numeric(12,2) check (budget > 0)
);

-- Money someone owes me. "received" is the sum of repayment entries pointing here.
create table if not exists receivables (
  id         serial primary key,
  person     text not null,
  note       text not null default '',
  amount     numeric(12,2) not null check (amount > 0),
  created_on date not null default current_date,
  entry_id   int                      -- the expense/lent entry that created it (FK added below)
);

create table if not exists entries (
  id            serial primary key,
  date          date not null,
  type          text not null check (type in
                  ('expense','refund','card_payment','lent','repayment',
                   'income','extra_income','trip_expense','adjustment')),
  amount        numeric(12,2) not null check (amount > 0 or type = 'adjustment'),  -- adjustment is signed
  note          text not null default '',
  merchant      text,
  category      text,
  person        text,
  receivable_id int references receivables(id) on delete cascade,
  trip_id       int references trips(id) on delete set null,
  on_card       boolean not null default false,
  source        text not null default 'manual' check (source in ('manual','email','statement','seed')),
  source_ref    text,                 -- Gmail message id or statement line hash
  created_at    timestamptz not null default now(),
  unique (source, source_ref)
);

-- Deleting a split spend / lent entry removes the receivable it created (and that receivable's repayments).
alter table receivables drop constraint if exists receivables_entry_id_fkey;
alter table receivables add constraint receivables_entry_id_fkey
  foreign key (entry_id) references entries(id) on delete cascade;

create index if not exists entries_date_idx on entries (date desc, id desc);
create index if not exists entries_receivable_idx on entries (receivable_id) where receivable_id is not null;
create index if not exists entries_trip_idx on entries (trip_id) where trip_id is not null;

-- The accounting rules from CLAUDE.md, in one place.
create or replace view card_outstanding as
select coalesce(sum(case
         when type in ('expense', 'adjustment')   then amount
         when type = 'trip_expense' and on_card   then amount
         when type in ('refund', 'card_payment')  then -amount
         else 0 end), 0) as amount
from entries;

create or replace view receivable_status as
select r.id, r.person, r.note, r.amount, r.created_on, r.entry_id,
       coalesce((select sum(e.amount) from entries e
                 where e.receivable_id = r.id and e.type = 'repayment'), 0) as received
from receivables r;
