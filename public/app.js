// Money Tracker front end. Reads GET /api/state, writes through /api/entries, /api/settings, /api/fixed, /api/trips.
// The last state is cached on the phone so the app opens instantly, then refreshes in the background.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => { const n = Number(String(v ?? '').replace(/[,₹\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const inr = n => (n < 0 ? '−' : '') + '₹' + Math.round(Math.abs(+n || 0)).toLocaleString('en-IN');
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const ym = () => today().slice(0, 7);
const monthName = (y, m) => new Date(y, m, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const shortDate = s => new Date(s + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const sum = (a, f = x => x.amount) => a.reduce((t, x) => t + (+f(x) || 0), 0);
const CACHE = 'mt-state-v1';

let S = null, lastLoad = 0, loading = null, view = 'home', kind = 'spend', shareTouched = false;

// ---------------------------------------------------------------- API
class SignedOut extends Error {}
async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new SignedOut('Signed out'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

let statusBad = false;
function setStatus(t, bad = false) { statusBad = bad; $('status').textContent = t; $('status').classList.toggle('bad', bad); }
/** "Updated just now / 4 min ago / 10:42 am": kept fresh so you can always see how old the numbers are. */
function tickStatus() {
  if (!lastLoad || statusBad) return;
  const min = Math.floor((Date.now() - lastLoad) / 60000);
  setStatus('Updated ' + (min < 1 ? 'just now' : min < 60 ? min + ' min ago'
    : new Date(lastLoad).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })));
}
setInterval(tickStatus, 30000);

/** Fetch the latest numbers. Resolves true if it worked. */
function load() {
  if (loading) return loading;
  $('refresh').classList.add('spin');
  loading = (async () => {
    try {
      S = await api('/api/state?month=' + ym());
      lastLoad = Date.now();
      try { localStorage.setItem(CACHE, JSON.stringify(S)); } catch {}
      showApp(); render();
      if (view === 'spends') loadSpends(); else SP.data = null; // spends reload when next opened
      statusBad = false; tickStatus();
      return true;
    } catch (e) {
      if (e instanceof SignedOut) return false;
      showApp();
      setStatus(navigator.onLine ? 'Could not refresh: ' + e.message : 'Offline · showing your last saved numbers', true);
      return false;
    } finally { loading = null; $('refresh').classList.remove('spin'); }
  })();
  return loading;
}

/** The refresh button / pull down: spins long enough to see, then says what changed. */
async function refreshNow() {
  const btn = $('refresh');
  if (btn.classList.contains('busy')) return;
  const maxId = () => Math.max(0, ...((S && S.activity) || []).map(e => +e.id || 0));
  const before = maxId(), t0 = Date.now();
  btn.classList.add('busy'); btn.disabled = true; setStatus('Refreshing…');
  const ok = await load();
  await new Promise(r => setTimeout(r, Math.max(0, 700 - (Date.now() - t0))));
  btn.classList.remove('busy'); btn.disabled = false;
  if (!ok) return toast('Could not refresh. Check your connection.');
  const fresh = before ? S.activity.filter(e => +e.id > before).length : 0;
  toast(fresh ? `✓ ${fresh} new ${fresh === 1 ? 'entry' : 'entries'}` : '✓ Up to date');
}

/** Run a write, then reload. Returns the API result, or null if it failed (error shown in the toast). */
async function write(path, opts, okMsg) {
  try {
    const res = await api(path, opts);
    await load();
    if (okMsg) toast(okMsg);
    return res;
  } catch (e) {
    if (!(e instanceof SignedOut)) toast(e.message);
    return null;
  }
}

// ---------------------------------------------------------------- screens
function showLogin() {
  $('app').hidden = true; $('login').hidden = false;
  if ($('sheet').open) $('sheet').close();
  setTimeout(() => $('login-pw').focus(), 50);
}
function showApp() { $('login').hidden = true; $('app').hidden = false; }

function go(v, scrollTo) {
  view = v;
  for (const sec of document.querySelectorAll('.view')) sec.hidden = sec.id !== 'v-' + v;
  for (const b of document.querySelectorAll('.tabbar [data-view]')) {
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  $('hdr-title').textContent = $('v-' + v).dataset.title;
  try { sessionStorage.setItem('mt-view', v); } catch {}
  if (v === 'spends') { renderSpends(); loadSpends(); }
  if (scrollTo === 'savings' && S && !(S.goals || []).length) { const d = document.querySelector('#sv-where details'); if (d) d.open = true; }
  if (scrollTo) $(scrollTo)?.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- derived numbers
function derive() {
  const s = S.settings, lim = +s.card_limit || 1, out = Math.max(S.outstanding, 0);
  const recv = S.receivables.map(r => ({ ...r, owed: Math.max(r.amount - r.received, 0) }));
  const collect = sum(recv, r => r.owed);
  const back = Math.min(collect, out), own = Math.max(out - collect, 0), free = Math.max(lim - out, 0);
  const fixed = sum(S.fixed);
  return { s, lim, out, recv, collect, back, own, free, util: out / lim * 100, fixed, plan: plan(out, back, s) };
}

function plan(out, back, s) {
  const pay = +s.monthly_pay || 0, rows = [{ l: 'Now', v: out, c: 'first' }];
  const d = new Date(); let bal = out, n = 0;
  if (s.use_collected && back > 0) { bal -= back; rows.push({ l: 'Collected', v: bal }); }
  if (pay > 0) while (bal > 0 && n < 36) { bal = Math.max(bal - pay, 0); rows.push({ l: monthName(d.getFullYear(), d.getMonth() + n), v: bal, c: bal === 0 ? 'done' : '' }); n++; }
  return { pay, rows, months: n, done: bal <= 0, when: bal <= 0 ? rows[rows.length - 1].l : null };
}

function nextStatement(day) {
  const d = new Date(), t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const at = (y, m) => new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));
  let t = at(d.getFullYear(), d.getMonth());
  if (t < t0) t = at(d.getFullYear(), d.getMonth() + 1);
  const payBy = new Date(t); payBy.setDate(payBy.getDate() - 2);
  return { date: t, payBy, days: Math.round((payBy - t0) / 864e5) };
}

// ---------------------------------------------------------------- render
function render() {
  if (!S) return;
  const D = derive();
  renderHome(D); renderPeople(D); renderPlan(D); renderSavings(); renderMore(D); renderFun(D);
}

const TYPE = {
  expense: 'Card spend', refund: 'Refund', card_payment: 'Bill paid', lent: 'Lent', repayment: 'Money back',
  income: 'Income', extra_income: 'Extra income', trip_expense: 'Trip', adjustment: 'Balance set',
  saving: 'Saved', saving_withdrawal: 'From savings',
};
const ICON = { Food: '🍔', Groceries: '🛒', Shopping: '🛍️', Travel: '✈️', Fuel: '⛽', Bills: '🧾', Entertainment: '🎬',
  Health: '💊', Education: '📚', Personal: '💇', Family: '👪', 'Payment gateway': '💳', Other: '•' };
const typeLabel = e => (e.type === 'expense' && !e.on_card ? 'Bank spend' : TYPE[e.type] || e.type);
function actRow(e, canDelete) {
  const down = e.type === 'refund' || e.type === 'card_payment' || e.type === 'repayment' || e.type === 'extra_income';
  const title = e.note || e.person || TYPE[e.type];
  const sub = [typeLabel(e), shortDate(e.date), e.type === 'expense' && e.category ? e.category : '',
    e.person && e.note ? e.person : '',
    e.type === 'trip_expense' ? (e.on_card ? 'on card' : 'cash/UPI') : ''].filter(Boolean).join(' · ');
  const badge = e.source === 'email' ? ' <span class="badge">email</span>' : e.source === 'statement' ? ' <span class="badge">statement</span>' : '';
  const amt = e.type === 'adjustment' ? (e.amount > 0 ? '+' : '') + inr(e.amount) : (down ? '+' : '') + inr(e.amount);
  return `<li><div><div class="t">${esc(title)}</div><div class="sub">${esc(sub)}${badge}</div></div>
    <div class="amt ${down ? 'down' : ''}">${amt}</div>
    ${canDelete ? `<button type="button" class="x" data-act="del" data-id="${e.id}" aria-label="Delete ${esc(title)}">✕</button>` : '<span></span>'}</li>`;
}
const empty = t => `<li><div class="empty">${esc(t)}</div></li>`;
const bar = (label, value, width, cls = '', rowCls = '') =>
  `<div class="r ${rowCls}"><span>${esc(label)}</span><div class="bw"><div class="b ${cls}" style="width:${Math.max(0, Math.min(width, 100)).toFixed(1)}%"></div></div><span class="num">${value}</span></div>`;

function renderHome(D) {
  const { s, out, lim, util, back, own, free } = D;
  $('headline').textContent = out
    ? `${s.card_name} is ${util.toFixed(0)}% used${back ? `, and ${inr(back)} of that is owed back to you` : ''}`
    : `${s.card_name} is clear: 0% used`;
  $('h-out').textContent = inr(out);
  $('h-util').textContent = util.toFixed(1) + '%';
  $('h-util').classList.toggle('warn', util > 30);
  $('h-lim').textContent = inr(lim);
  const pct = v => (v / lim * 100).toFixed(2) + '%';
  $('s-back').style.width = pct(back); $('s-own').style.width = pct(Math.min(own, lim)); $('s-free').style.width = pct(free);
  $('lg-back').textContent = inr(back); $('lg-own').textContent = inr(own); $('lg-free').textContent = inr(free);
  $('track').setAttribute('aria-label', `${inr(back)} owed back, ${inr(own)} your own, ${inr(free)} available of ${inr(lim)}`);

  // statement reminder
  const sc = $('stmt-card');
  if (s.statement_day) {
    const ns = nextStatement(s.statement_day);
    sc.classList.toggle('urgent', out > 0 && ns.days <= 3);
    sc.innerHTML = `<div class="when"><b>${ns.payBy.getDate()}</b><span>${ns.payBy.toLocaleDateString('en-IN', { month: 'short' })}</span></div>
      <div class="what">${out
        ? `<strong>Pay ${inr(out)} by ${ns.payBy.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</strong>${ns.days <= 0 ? 'That is today' : `In ${ns.days} day${ns.days === 1 ? '' : 's'}`}, so the statement on ${shortDate(iso(ns.date))} reports 0%.`
        : `<strong>Nothing to pay</strong>The statement on ${shortDate(iso(ns.date))} will report 0%.`}</div>`;
  } else {
    sc.classList.remove('urgent');
    sc.innerHTML = `<div class="when"><b>?</b><span>day</span></div><div class="what"><strong>Add your statement day</strong>Then you'll see the date to pay by so the card reports 0%.</div>`;
  }

  $('k-collect').textContent = inr(D.collect);
  $('k-own').textContent = inr(own);
  $('k-zero').textContent = !out ? 'Already' : D.plan.pay ? (D.plan.done ? D.plan.when : '3+ years') : 'Set a plan';
  $('k-fixed').textContent = inr(D.fixed);
  const sp = S.month.spend || { card: 0, bank: 0 };
  $('k-spent').textContent = inr(Math.max(sp.card + sp.bank, 0) + (sp.trip ?? S.month.byType.trip_expense ?? 0));
  $('k-saved').textContent = inr(S.savings ? S.savings.total : 0);

  // this month
  const bt = S.month.byType, sal = +s.income || 0, extra = bt.extra_income || 0;
  const trip = sp.trip ?? bt.trip_expense ?? 0, spends = Math.max(sp.card + sp.bank, 0);
  const saved = Math.max(S.savings ? S.savings.thisMonth : 0, 0);
  const leftFixed = sal + extra - D.fixed, freeM = leftFixed - trip - spends - saved;
  const mx = Math.max(sal + extra, D.fixed + trip + spends + saved, 1), w = v => Math.abs(v) / mx * 100;
  $('m-title').textContent = new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  $('flow').innerHTML =
    bar('Salary', inr(sal), w(sal)) +
    bar('Extra income', inr(extra), w(extra), 'in2') +
    bar('Fixed costs', '−' + inr(D.fixed), w(D.fixed), 'out') +
    bar('Spends', '−' + inr(spends), w(spends), 'out') +
    bar('Trip spends', '−' + inr(trip), w(trip), 'out') +
    bar('Saved', '−' + inr(saved), w(saved), 'save') +
    bar('Left after fixed', inr(leftFixed), w(Math.max(leftFixed, 0)), 'left', 'sum') +
    `<div class="r free"><span>Free after all</span><span class="small mute" style="font-weight:400">${freeM < 0 ? 'Over by this much' : 'Salary + extra − everything'}</span><span class="num" style="color:var(${freeM < 0 ? '--red' : '--ok'})">${inr(freeM)}</span></div>`;

  $('recent').innerHTML = S.activity.length ? S.activity.slice(0, 5).map(e => actRow(e, false)).join('') : empty('Entries you add show here. Tap + to start.');
}

function renderPeople(D) {
  const open = D.recv.filter(r => r.owed > 0), closed = D.recv.filter(r => r.owed <= 0);
  $('p-total').textContent = inr(D.collect);
  $('p-sub').textContent = open.length ? `${open.length} ${open.length === 1 ? 'person' : 'amounts'} open` + (D.s.use_collected ? ' · goes to the card when collected' : '') : 'Nobody owes you anything right now.';
  $('recv').innerHTML = open.map(r => `<li class="person">
      <div class="top"><div class="who">${esc(r.person)}</div><div class="owed num">${inr(r.owed)}</div><button type="button" class="x" data-act="recv-del" data-id="${r.id}" aria-label="Remove what ${esc(r.person)} owes">✕</button></div>
      <div class="sub">${esc(r.note || 'No note')} · since ${shortDate(r.created_on)}${r.received ? ` · got ${inr(r.received)} of ${inr(r.amount)}` : ''}</div>
      ${r.received ? `<div class="prog"><i style="width:${(r.received / r.amount * 100).toFixed(1)}%"></i></div>` : ''}
      <div class="acts"><button type="button" class="btn sm" data-act="part" data-id="${r.id}">Got part</button>
      <button type="button" class="btn sm pri" data-act="paid" data-id="${r.id}">Paid in full</button></div></li>`).join('');
  $('settled-wrap').hidden = !closed.length;
  $('settled-n').textContent = closed.length ? `(${closed.length})` : '';
  $('settled').innerHTML = closed.map(r => `<li><div><div class="t">${esc(r.person)}</div><div class="sub">${esc(r.note || '')}</div></div><div class="amt down">${inr(r.amount)}</div><span></span></li>`).join('');
  const names = [...new Set(D.recv.map(r => r.person))];
  $('people').innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
}

function renderPlan(D) {
  const { plan: P, out, back, s } = D;
  if (document.activeElement !== $('p-pay')) $('p-pay').value = s.monthly_pay ? Math.round(s.monthly_pay) : '';
  for (const c of $('p-quick').children) c.classList.toggle('on', +c.dataset.pay === Math.round(P.pay));
  $('p-use').checked = !!s.use_collected;
  $('ladder').innerHTML = out ? P.rows.map(r => bar(r.l, inr(r.v), out ? Math.max(r.v / out * 100, r.c === 'done' ? 2 : 0) : 0, '', r.c)).join('') : '';
  let note;
  if (!out) note = 'The card is at zero. Keep paying it before each statement date.';
  else if (!P.pay) note = 'Enter how much you can clear each month to see when you reach zero.';
  else if (!P.done) note = `At ${inr(P.pay)} a month it takes more than 3 years. Try a larger amount.`;
  else note = `At ${inr(P.pay)} a month${s.use_collected && back ? ` plus the ${inr(back)} people owe you` : ''}, the card reaches zero by ${P.when}, in ${P.months} month${P.months === 1 ? '' : 's'}. "Net" means what you pay minus new spends that month.`;
  if (+s.income) note += ` Salary leaves ${inr(s.income - D.fixed)} a month after fixed costs; extra income is a bonus on top.`;
  $('plan-note').textContent = note;

  // trips
  $('trips').innerHTML = S.trips.slice().reverse().map(t => {
    const left = t.budget ? t.budget - t.spent : null, over = left != null && left < 0;
    let tn, bad = false;
    if (!t.budget) { tn = `Set a budget for ${t.name}. The card has ${inr(D.free)} of limit left${back ? `; collecting the ${inr(back)} owed to you first gives the trip room` : ''}.`; bad = D.free < 20000; }
    else if (over) { tn = `${t.name} is ${inr(-left)} over budget.`; bad = true; }
    else { const after = D.free - left; bad = after < 0; tn = bad ? `The rest of ${t.name} (${inr(left)}) needs ${inr(-after)} more card limit than you have. Collect money owed or pay the card first.` : `The rest of ${t.name} (${inr(left)}) fits: you'd still have ${inr(after)} of limit left.`; }
    const items = S.tripEntries.filter(x => x.trip_id === t.id).slice(0, 8);
    return `<div class="card">
      <div class="card-h"><h2>${esc(t.name)}</h2><button type="button" class="link" data-act="add" data-kind="trip" data-trip="${t.id}">+ Expense</button></div>
      <label class="field">Budget (₹)<input type="text" inputmode="numeric" data-trip-budget="${t.id}" value="${t.budget ? Math.round(t.budget) : ''}" placeholder="Not set" autocomplete="off"></label>
      ${t.budget ? `<div class="trip-prog ${over ? 'over' : ''}"><i style="width:${Math.min(t.spent / t.budget * 100, 100).toFixed(1)}%"></i></div>` : ''}
      <div class="trip-stats"><div><span class="lbl">Spent</span><b class="num">${inr(t.spent)}</b></div>
        <div><span class="lbl">On card</span><b class="num">${inr(t.spent_on_card)}</b></div>
        <div><span class="lbl">${over ? 'Over' : 'Left'}</span><b class="num">${left == null ? '—' : inr(Math.abs(left))}</b></div></div>
      ${items.length ? `<ul class="rows" style="margin-top:8px">${items.map(x => `<li><div><div class="t">${esc(x.note || 'Trip expense')}</div><div class="sub">${shortDate(x.date)} · ${x.on_card ? 'on card' : 'cash/UPI'}</div></div><div class="amt">${inr(x.amount)}</div><button type="button" class="x" data-act="del" data-id="${x.id}" aria-label="Delete">✕</button></li>`).join('')}</ul>` : ''}
      <p class="note ${bad ? 'bad' : ''}">${esc(tn)}</p></div>`;
  }).join('');
}

function renderMore(D) {
  const ex = S.extra.thisMonth;
  $('extra-list').innerHTML = ex.length
    ? ex.map(x => `<li><div><div class="t">${esc(x.note || 'Extra income')}</div><div class="sub">${shortDate(x.date)}</div></div><div class="amt down">${inr(x.amount)}</div><button type="button" class="x" data-act="del" data-id="${x.id}" aria-label="Delete">✕</button></li>`).join('')
    : empty('Nothing this month yet.');
  $('extra-lbl').textContent = S.extra.earlier ? `This month · ${inr(S.extra.earlier)} earlier` : 'This month';
  $('extra-tot').textContent = inr(sum(ex));

  const fl = $('fixed-list');
  if (!fl.contains(document.activeElement))
    fl.innerHTML = S.fixed.map(f => `<div class="ed"><input aria-label="Name" data-fixed-name="${f.id}" value="${esc(f.name)}" autocapitalize="words">
      <input class="r" aria-label="Amount" inputmode="numeric" data-fixed-amt="${f.id}" value="${Math.round(f.amount)}">
      <button type="button" class="x" data-act="fixed-del" data-id="${f.id}" aria-label="Remove ${esc(f.name)}">✕</button></div>`).join('');
  $('fixed-tot').textContent = inr(D.fixed);

  if (!$('settings').contains(document.activeElement)) {
    $('s-inc').value = D.s.income ? Math.round(D.s.income) : '';
    $('s-limit').value = D.s.card_limit ? Math.round(D.s.card_limit) : '';
    $('s-stmt').value = D.s.statement_day || '';
    $('s-out').value = D.out ? +D.out.toFixed(2) : '';
  }
  $('stmt-note').textContent = D.s.statement_day
    ? 'Utilisation is reported on the statement date, so paying a couple of days before it is what shows 0%.'
    : 'Add your statement day to see the date to pay by on the home screen.';
  $('log').innerHTML = S.activity.length ? S.activity.map(e => actRow(e, true)).join('') : empty('No activity yet.');
}

function renderSavings() {
  const sv = S.savings || { total: 0, thisMonth: 0, byWhere: [], entries: [] };
  $('sv-total').textContent = inr(sv.total);
  $('sv-month').textContent = sv.thisMonth
    ? `${sv.thisMonth > 0 ? 'Saved' : 'Took out'} ${inr(Math.abs(sv.thisMonth))} this month. Tap a place to see or fix its entries.`
    : 'Nothing saved yet this month. Add savings you already have too, so the total is right.';
  const open = new Set([...document.querySelectorAll('#sv-where details[open]')].map(d => d.dataset.place));
  const entries = sv.entries || [];
  $('sv-where').innerHTML = sv.byWhere.map(w => {
    const list = entries.filter(e => e.place === w.name), goal = (S.goals || []).find(g => g.name === w.name);
    return `<details class="sv-place" data-place="${esc(w.name)}" ${open.has(w.name) ? 'open' : ''}>
      <summary><span class="t">${esc(w.name)}${goal ? `<span class="sub">${Math.round(Math.min(w.total / goal.target, 1) * 100)}% of ${inr(goal.target)} goal</span><span class="gbar"><i style="width:${Math.min(w.total / goal.target * 100, 100).toFixed(1)}%"></i></span>` : `<span class="sub">No goal yet</span>`}</span><span class="amt num">${inr(w.total)}</span></summary>
      <ul class="rows">${list.map(e => `<li><div><div class="t">${e.type === 'saving' ? 'Added' : 'Took out'}</div>
          <div class="sub">${shortDate(e.date)}${e.source === 'email' ? ' <span class="badge">email</span>' : ''}</div></div>
        <div class="amt ${e.type === 'saving' ? '' : 'down'}">${e.type === 'saving' ? '' : '−'}${inr(e.amount)}</div>
        <button type="button" class="x" data-act="del" data-id="${e.id}" aria-label="Delete ${inr(e.amount)} ${esc(w.name)}">✕</button></li>`).join('')}</ul>
      <form class="sv-goal" data-place="${esc(w.name)}">
        <label class="field">🎯 Goal for ${esc(w.name)} (₹)<input type="text" inputmode="numeric" value="${goal ? Math.round(goal.target) : ''}" placeholder="e.g. 25000 for the Kashmir trip" autocomplete="off"></label>
        <button type="submit" class="btn sm">Save goal</button>
      </form>
      <form class="sv-set" data-place="${esc(w.name)}" data-total="${w.total}">
        <label class="field">Correct the balance to (₹)<input type="text" inputmode="decimal" placeholder="Balance shown in the app" autocomplete="off"></label>
        <button type="submit" class="btn sm pri">Set balance</button>
      </form>
    </details>`;
  }).join('');
}

$('sv-where').addEventListener('submit', async e => {
  const f = e.target.closest('.sv-goal'); if (!f) return;
  e.preventDefault();
  const v = f.querySelector('input').value.trim(), target = v === '' ? null : num(v);
  if (target !== null && target <= 0) { f.querySelector('input').focus(); return; }
  f.querySelector('input').blur();
  await write('/api/goals', { method: 'PUT', body: { name: f.dataset.place, target } }, target ? `🎯 Goal set: ${inr(target)}` : 'Goal removed');
});
// "Correct the balance": record the difference as a saving or a withdrawal under the same name.
$('sv-where').addEventListener('submit', async e => {
  const f = e.target.closest('.sv-set'); if (!f) return;
  e.preventDefault();
  const input = f.querySelector('input'), target = num(input.value);
  if (input.value.trim() === '' || target < 0) { input.focus(); return; }
  const place = f.dataset.place, diff = Math.round((target - Number(f.dataset.total)) * 100) / 100;
  if (!diff) { toast(`${place} is already ${inr(target)}`); return; }
  if (!confirm(`Set ${place} to ${inr(target)}? This adds ${diff > 0 ? 'a saving' : 'a withdrawal'} of ${inr(Math.abs(diff))}.`)) return;
  input.blur();
  const res = await write('/api/entries', { method: 'POST', body: { kind: diff > 0 ? 'save' : 'withdraw', amount: Math.abs(diff), note: place, date: today() } });
  if (res) toast(`${place} set to ${inr(target)}`, () => write('/api/entries/' + res.id, { method: 'DELETE' }, 'Undone'));
});

// ---------------------------------------------------------------- the fun bits: piggy bank, insights, journey
const REDUCE = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
                set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const pigShown = {};          // fill level each piggy currently shows, so it animates from there
let counted = false;          // big numbers count up once per app open

/** A piggy bank drawn in SVG, filled with gold to `pct` (0..1). */
function piggy(id, pct, drop) {
  const p = Math.max(0, Math.min(pct || 0, 1)), from = pigShown[id] ?? 0;
  const lvl = v => (148 - v * 112).toFixed(1);   // body spans y 36..148
  let wave = 'M-120 0';
  for (let x = -120; x < 340; x += 40) wave += ' q10 -6 20 0 t20 0';
  wave += ' V220 H-120 Z';
  const coins = drop ? [0, 0.25, 0.5].map((d, i) => `<g class="coin" style="animation-delay:${d + 0.2}s"><circle cx="${97 + i * 4}" cy="0" r="10"/><text x="${97 + i * 4}" y="4">₹</text></g>`).join('') : '';
  setTimeout(() => { const g = document.querySelector(`#pig-${id} .pig-fill`); if (g) g.style.transform = `translateY(${lvl(p)}px)`; pigShown[id] = p; }, drop ? 900 : 60);
  return `<svg class="pig" id="pig-${id}" viewBox="0 0 220 175" role="img" aria-label="Piggy bank, ${Math.round(p * 100)}% full">
    <defs><clipPath id="pc-${id}"><ellipse cx="100" cy="92" rx="74" ry="56"/></clipPath></defs>
    <path class="pig-tail" d="M28 88 c-12 -2 -16 -14 -8 -18 c7 -3 10 6 3 9 c-4 2 -8 -2 -6 -6"/>
    <rect class="pig-leg" x="48" y="128" width="20" height="34" rx="7"/><rect class="pig-leg" x="76" y="132" width="20" height="32" rx="7"/>
    <rect class="pig-leg" x="110" y="132" width="20" height="32" rx="7"/><rect class="pig-leg" x="136" y="128" width="20" height="34" rx="7"/>
    <path class="pig-ear back" d="M112 46 L118 16 L138 42 Z"/>
    <ellipse class="pig-body" cx="100" cy="92" rx="74" ry="56"/>
    <g clip-path="url(#pc-${id})"><g class="pig-fill" style="transform:translateY(${lvl(from)}px)"><g class="pig-wave"><path d="${wave}"/></g></g></g>
    <ellipse class="pig-line" cx="100" cy="92" rx="74" ry="56"/>
    <path class="pig-ear" d="M132 44 L146 14 L160 48 Z"/>
    <ellipse class="pig-snout" cx="176" cy="100" rx="17" ry="20"/>
    <circle class="pig-dot" cx="171" cy="96" r="2.8"/><circle class="pig-dot" cx="181" cy="104" r="2.8"/>
    <circle class="pig-dot" cx="150" cy="78" r="5"/><circle class="pig-cheek" cx="152" cy="108" r="8"/>
    <rect class="pig-slot" x="84" y="42" width="34" height="7" rx="3.5"/>
    <g class="pig-coins">${coins}</g>
  </svg>`;
}

function savingsGoal() {
  const sv = S.savings || { total: 0, byWhere: [] }, goals = S.goals || [];
  const withGoal = goals.map(g => ({ ...g, saved: (sv.byWhere.find(w => w.name === g.name) || {}).total || 0 }));
  const target = sum(withGoal, g => g.target), saved = sum(withGoal, g => Math.min(g.saved, g.target));
  return { total: sv.total, target, pct: target ? saved / target : 0, goals: withGoal };
}

function renderFun(D) {
  const sv = S.savings || { total: 0, thisMonth: 0 }, G = savingsGoal();
  const last = store.get('mt-pig-total'), drop = last != null && sv.total > last + 0.5 && !REDUCE;
  store.set('mt-pig-total', sv.total);
  const goalLine = G.target
    ? `<b>${Math.round(G.pct * 100)}%</b> of your ${inr(G.target)} goal${G.pct >= 1 ? ' 🎉' : ` · ${inr(Math.max(G.target - Math.min(G.total, G.target), 0))} to go`}`
    : 'Give your piggy a goal: open it to set one';
  const pigText = `<div class="pig-txt"><div class="lbl">🐷 Savings</div><div class="mid num" data-count="${sv.total}">${inr(sv.total)}</div>
      <div class="small">${goalLine}</div>${sv.thisMonth > 0 ? `<div class="small ok">+${inr(sv.thisMonth)} this month</div>` : ''}</div>`;
  $('piggy-home').innerHTML = piggy('home', G.pct, drop) + pigText;
  $('piggy-plan').innerHTML = piggy('plan', G.pct, false) + `<div class="pig-txt"><div class="small">${goalLine}</div></div>`;
  if (drop) setTimeout(() => toast(`🪙 +${inr(sv.total - last)} into the piggy`), 400);

  // goals newly reached -> confetti
  const done = new Set(store.get('mt-goals-done') || []);
  for (const g of G.goals) if (g.saved >= g.target && !done.has(g.name)) { done.add(g.name); setTimeout(() => { confetti(); toast(`🎉 ${g.name} goal of ${inr(g.target)} reached!`); }, 700); }
  for (const n of [...done]) if (!G.goals.some(g => g.name === n && g.saved >= g.target)) done.delete(n);
  store.set('mt-goals-done', [...done]);

  renderJourney(D);
  renderInsights(D);

  if (!counted && !REDUCE) {
    counted = true;
    for (const el of [$('h-out'), $('piggy-home').querySelector('[data-count]')]) if (el) countUp(el, el === $('h-out') ? D.out : sv.total);
  }
}

function renderJourney(D) {
  const P = D.plan, el = $('journey');
  if (!D.out) { el.innerHTML = `<div class="lbl">Debt-free journey</div><div class="mid">🎉 You made it</div><div class="small mute">The card is at 0%. Keep paying before each statement.</div>`; return; }
  if (!P.pay) { el.innerHTML = `<div class="lbl">Debt-free journey</div><div class="mid">🗺️ Plan it</div><div class="small mute">Tell the app how much you can clear each month to see your finish line.</div>`; return; }
  if (!P.done) { el.innerHTML = `<div class="lbl">Debt-free journey</div><div class="mid">⛰️ 3+ years</div><div class="small mute">Clear more than ${inr(P.pay)} a month to see the flag.</div>`; return; }
  const steps = P.rows.slice(1);                      // after "Now": maybe "Collected", then months
  const shown = steps.length > 9 ? [...steps.slice(0, 7), { l: '…', gap: true }, steps[steps.length - 1]] : steps;
  el.innerHTML = `<div class="lbl">Debt-free journey</div>
    <div class="mid">🏁 ${esc(P.when)}</div>
    <div class="small mute">${P.months} month${P.months === 1 ? '' : 's'} to go · ${inr(D.out)} left</div>
    <div class="jt" aria-hidden="true"><span class="jd you" title="You are here">🏃</span>${shown.map((s, i) =>
      `<span class="jl"></span><span class="jd ${s.gap ? 'gap' : ''} ${i === shown.length - 1 ? 'flag' : ''}" title="${esc(s.l)}: ${s.gap ? '' : inr(s.v)}">${i === shown.length - 1 ? '🏁' : s.l === 'Collected' ? '🤝' : s.gap ? '…' : ''}</span>`).join('')}</div>
    <div class="jm small mute"><span>Now</span><span>${esc(P.when)}</span></div>`;
}

function renderInsights(D) {
  const I = S.insights, el = $('insights');
  if (!I) { el.innerHTML = ''; return; }
  const sp = S.month.spend || { card: 0, bank: 0 }, trip = S.month.spend ? (S.month.spend.trip ?? S.month.byType.trip_expense ?? 0) : 0;
  const spent = Math.max(sp.card + sp.bank, 0) + trip, cards = [];
  if (I.favourite && I.favourite.n > 1) cards.push({ e: ICON[I.favourite.category] && I.favourite.category !== 'Other' ? ICON[I.favourite.category] : '⭐', t: 'Favourite spot', v: I.favourite.name, s: `${I.favourite.n} visits · ${inr(I.favourite.total)}` });
  if (I.biggest) cards.push({ e: '💥', t: 'Biggest spend', v: inr(I.biggest.amount), s: `${I.biggest.name} · ${shortDate(I.biggest.date)}` });
  const free = Math.max(I.day - I.spendDays, 0);
  cards.push({ e: free >= I.day / 2 ? '🧘' : '📅', t: 'No-spend days', v: `${free} of ${I.day}`, s: free ? (free >= I.day / 2 ? 'More calm days than spending days' : 'Days without a single spend') : 'Something every day so far' });
  if (I.prev && I.prev.full > 1000 && I.isCurrent) {
    const d = spent - I.prev.toDate, pct = I.prev.toDate ? Math.round(Math.abs(d) / I.prev.toDate * 100) : 0;
    cards.push({ e: d <= 0 ? '📉' : '📈', t: 'Vs last month', v: d <= 0 ? `${pct}% less` : `${pct}% more`, s: `${inr(spent)} vs ${inr(I.prev.toDate)} by day ${I.day}`, bad: d > 0 });
  }
  if (I.topCategory && spent > 0) cards.push({ e: ICON[I.topCategory.name] || '🏷️', t: 'Top category', v: I.topCategory.name, s: `${Math.round(I.topCategory.total / spent * 100)}% of spends · ${inr(I.topCategory.total)}` });
  if (spent > 0) cards.push({ e: '☕', t: 'Per day', v: inr(spent / Math.max(I.day, 1)), s: `average across ${I.day} days` });
  if (S.savings && S.savings.thisMonth > 0) cards.push({ e: '🐷', t: 'Saved this month', v: inr(S.savings.thisMonth), s: `${I.deposits} deposit${I.deposits === 1 ? '' : 's'} into the piggy` });
  el.innerHTML = cards.map(c => `<button type="button" class="ins ${c.bad ? 'bad' : ''}" data-act="go" data-view="spends">
    <span class="ie" aria-hidden="true">${c.e}</span><span class="it">${esc(c.t)}</span><span class="iv">${esc(c.v)}</span><span class="is">${esc(c.s)}</span></button>`).join('');
}

function countUp(el, to) {
  const t0 = performance.now(), dur = 900;
  const step = t => { const k = Math.min((t - t0) / dur, 1); el.textContent = inr(to * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

function confetti() {
  if (REDUCE) return;
  const box = document.createElement('div'); box.className = 'confetti';
  const colors = ['#1d2bd8', '#f5b941', '#ff7aa8', '#5fd39a', '#7d87ff', '#c9cdfb'];
  for (let i = 0; i < 70; i++) {
    const s = document.createElement('i');
    s.style.left = Math.random() * 100 + '%'; s.style.background = colors[i % colors.length];
    s.style.animationDelay = Math.random() * 0.5 + 's';
    s.style.setProperty('--dx', (Math.random() * 200 - 100) + 'px'); s.style.setProperty('--r', (Math.random() * 900 - 450) + 'deg');
    box.appendChild(s);
  }
  document.body.appendChild(box); setTimeout(() => box.remove(), 3400);
}

// ---------------------------------------------------------------- spends (by month and category)
const SP = { month: ym(), data: null, filter: null, loading: false };
const addMonths = (key, n) => { const [y, m] = key.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthLabel = (key, opt = { month: 'long', year: 'numeric' }) => new Date(key + '-01T00:00').toLocaleDateString('en-IN', opt);

async function loadSpends() {
  if (SP.loading) return;
  SP.loading = true;
  try { SP.data = await api('/api/spends?month=' + SP.month); renderSpends(); }
  catch (e) { if (!(e instanceof SignedOut)) $('sp-list').innerHTML = empty('Could not load: ' + e.message); }
  finally { SP.loading = false; }
}
function spendMonth(n) { SP.month = addMonths(SP.month, n); SP.filter = null; renderSpends(); loadSpends(); }

function renderSpends() {
  $('sp-month').textContent = monthLabel(SP.month);
  $('sp-next').disabled = SP.month >= ym();
  const d = SP.data && SP.data.month === SP.month ? SP.data : null;
  if (!d) { $('sp-list').innerHTML = empty('Loading…'); return; }
  const signed = x => (x.type === 'refund' ? -x.amount : (x.own ?? x.amount));   // your share: friends' part is money owed to you
  const card = sum(d.items.filter(x => x.type !== 'trip_expense' && x.on_card), signed);
  const bank = sum(d.items.filter(x => x.type !== 'trip_expense' && !x.on_card), signed);
  const trip = sum(d.items.filter(x => x.type === 'trip_expense'), signed);
  $('sp-total').textContent = inr(card + bank + trip);
  $('sp-card').textContent = inr(card); $('sp-bank').textContent = inr(bank); $('sp-trip').textContent = inr(trip);

  // last 6 months; tap a bar to open that month
  const hist = []; for (let i = 5; i >= 0; i--) { const k = addMonths(SP.month, -i); hist.push({ k, v: (d.history.find(h => h.month === k) || {}).total || 0 }); }
  const hmax = Math.max(...hist.map(h => h.v), 1);
  $('sp-hist').innerHTML = hist.map(h => `<button type="button" class="hb ${h.k === SP.month ? 'on' : ''}" data-month="${h.k}" aria-label="${monthLabel(h.k)}: ${inr(h.v)}">
    <span class="hv num">${h.v ? (h.v >= 1000 ? '₹' + (h.v / 1000).toFixed(h.v >= 10000 ? 0 : 1) + 'k' : inr(h.v)) : ''}</span>
    <i style="height:${Math.max(h.v / hmax * 100, h.v ? 3 : 0).toFixed(1)}%"></i>
    <span class="hm">${monthLabel(h.k, { month: 'short' })}</span></button>`).join('');

  // categories
  const byCat = {};
  for (const x of d.items) byCat[x.category] = (byCat[x.category] || 0) + signed(x);
  const cats = Object.entries(byCat).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = sum(cats, c => c[1]) || 1;
  $('sp-cats').innerHTML = cats.length ? cats.map(([c, v]) => `<button type="button" class="cat ${SP.filter === c ? 'on' : ''}" data-filter="${esc(c)}">
      <span class="ci" aria-hidden="true">${ICON[c] || '•'}</span>
      <span class="cn">${esc(c)}<span class="bw"><span class="b" style="width:${(v / cats[0][1] * 100).toFixed(1)}%"></span></span></span>
      <span class="cv"><b class="num">${inr(v)}</b><span class="mute small">${Math.round(v / total * 100)}%</span></span></button>`).join('')
    : '<p class="mute">No spends this month yet.</p>';

  // list
  const list = SP.filter ? d.items.filter(x => x.category === SP.filter) : d.items;
  $('sp-list-t').textContent = SP.filter ? `${ICON[SP.filter] || ''} ${SP.filter}` : 'Every spend';
  $('sp-clear').hidden = !SP.filter;
  const cats_ = (S && S.categories) || Object.keys(ICON);
  $('sp-list').innerHTML = list.length ? list.map(x => {
    const shared = x.owed_by && x.own < x.amount;
    const sub = [shortDate(x.date), x.type === 'trip_expense' ? (x.trip || 'Trip') : '', x.on_card ? 'card' : 'bank/UPI', x.type === 'refund' ? 'refund' : ''].filter(Boolean).join(' · ');
    const canSplit = x.type !== 'refund' && x.own > 0;
    return `<li class="sp"><div><div class="t">${esc(x.note || x.merchant || 'Spend')}</div>
        <div class="sub">${esc(sub)}${x.source === 'email' ? ' <span class="badge">email</span>' : ''}</div>
        ${shared ? `<div class="sub owed">👥 Paid ${inr(x.amount)} · ${esc(x.owed_by)} owe${x.owed_by.includes(',') ? '' : 's'} you ${inr(x.amount - x.own)}</div>` : ''}</div>
      <div class="sp-r"><div class="amt ${x.type === 'refund' ? 'down' : ''}">${x.type === 'refund' ? '+' : ''}${inr(x.type === 'refund' ? x.amount : x.own)}${shared ? '<span class="sub"> yours</span>' : ''}</div>
        <div class="sp-acts">${canSplit ? `<button type="button" class="chip mini" data-act="split" data-id="${x.id}" aria-label="Part of this was for someone">👥 For someone</button>` : ''}
        <select class="cat-sel" data-cat-id="${x.id}" aria-label="Category for ${esc(x.note || 'spend')}">${cats_.map(c => `<option ${c === x.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div></li>`;
  }).join('') : empty('Nothing here.');
}
$('sp-prev').addEventListener('click', () => spendMonth(-1));
$('sp-next').addEventListener('click', () => spendMonth(1));
$('sp-clear').addEventListener('click', () => { SP.filter = null; renderSpends(); });
$('sp-hist').addEventListener('click', e => { const b = e.target.closest('[data-month]'); if (b && b.dataset.month !== SP.month) { SP.month = b.dataset.month; SP.filter = null; renderSpends(); loadSpends(); } });
$('sp-cats').addEventListener('click', e => { const b = e.target.closest('[data-filter]'); if (!b) return; SP.filter = SP.filter === b.dataset.filter ? null : b.dataset.filter; renderSpends(); $('sp-list-t').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
$('sp-list').addEventListener('click', e => {
  const b = e.target.closest('[data-act="split"]'); if (!b) return;
  e.stopPropagation();
  const x = SP.data && SP.data.items.find(i => String(i.id) === b.dataset.id); if (x) openSplit(x);
});
$('sp-list').addEventListener('change', async e => {
  const s = e.target.closest('[data-cat-id]'); if (!s) return;
  const it = SP.data && SP.data.items.find(x => String(x.id) === s.dataset.catId);
  try { await api('/api/entries/' + s.dataset.catId, { method: 'PATCH', body: { category: s.value } }); if (it) it.category = s.value; renderSpends(); toast('Moved to ' + s.value); }
  catch (err) { if (!(err instanceof SignedOut)) toast(err.message); }
});

// ---------------------------------------------------------------- add sheet
const KINDS = {
  spend:    { label: 'Spend',           note: 'What for',  ph: 'Swiggy, petrol, Amazon',   show: ['paid', 'note', 'cat', 'split'] },
  payment:  { label: 'Bill paid',       note: 'Note',      ph: 'Paid from bank',           show: ['note'] },
  repaid:   { label: 'Got money back',                                                    show: ['pick'] },
  lend:     { label: 'Someone owes me', note: 'What for',  ph: 'Sent money, tickets',      show: ['person', 'note'] },
  save:     { label: 'Saving',          note: 'Where',     ph: 'SIP, FD, RD, savings a/c', show: ['note'] },
  trip:     { label: 'Trip expense',    note: 'What for',  ph: 'Hotel, cab, food',         show: ['trip', 'note', 'card'] },
  refund:   { label: 'Refund',          note: 'From',      ph: 'Amazon return',            show: ['note', 'cat'] },
  extra:    { label: 'Extra income',    note: 'From',      ph: 'Freelance, side work',     show: ['note'] },
  withdraw: { label: 'Took out savings', note: 'From where', ph: 'SIP, FD, savings a/c',   show: ['note'] },
};
$('kinds').innerHTML = Object.entries(KINDS).map(([k, v]) => `<button type="button" class="chip" role="radio" data-kind="${k}" aria-checked="false">${v.label}</button>`).join('');

let paidFrom = 'card', cat = '';
function setPaid(p) {
  paidFrom = p;
  for (const b of document.querySelectorAll('[data-paid]')) b.setAttribute('aria-checked', b.dataset.paid === p);
}
function setCat(c) {
  cat = c;
  for (const b of $('f-cats').children) b.setAttribute('aria-checked', b.dataset.cat === c);
  $('f-cat-hint').textContent = c ? '' : '· guessed from the name';
}
function fillCats() {
  const list = (S && S.categories) || Object.keys(ICON);
  $('f-cats').innerHTML = `<button type="button" class="chip" role="radio" data-cat="">Auto</button>` +
    list.map(c => `<button type="button" class="chip" role="radio" data-cat="${esc(c)}">${ICON[c] || ''} ${esc(c)}</button>`).join('');
  setCat(cat);
}
document.addEventListener('click', e => {
  const p = e.target.closest('[data-paid]'); if (p) setPaid(p.dataset.paid);
  const c = e.target.closest('#f-cats [data-cat]'); if (c) setCat(c.dataset.cat);
});

// Hidden kind, opened from a spend's "👥 For someone" button: part or all of an existing spend was for friends.
const SPLIT_KIND = { label: 'Spent for someone', show: ['forwho'] };
let fwEntry = null, fwMode = 'all', fwTouched = false;

function setKind(k) {
  kind = k; const K = KINDS[k] || SPLIT_KIND;
  const show = k === 'split' ? K.show : [...K.show, 'amount', 'date'];
  $('kinds').hidden = k === 'split';
  for (const c of $('kinds').children) c.setAttribute('aria-checked', c.dataset.kind === k);
  for (const el of $('f').querySelectorAll('[data-field]')) el.hidden = !show.includes(el.dataset.field);
  $('sheet-t').textContent = K.label;
  if (K.note) { $('f-note-l').textContent = K.note; $('f-note').placeholder = 'e.g. ' + K.ph; }
  $('f-msg').textContent = '';
  if (k === 'repaid') fillPick();
  if (k === 'trip') fillTrips();
  if (k !== 'split') $('kinds').querySelector(`[data-kind="${k}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

const fwNames = () => [...new Set($('fw-people').value.split(',').map(s => s.trim()).filter(Boolean))];
const floor2 = v => Math.floor(v * 100 + 1e-6) / 100;
function setFw(m) {
  fwMode = m; fwTouched = false;
  for (const b of document.querySelectorAll('[data-fw]')) b.setAttribute('aria-checked', b.dataset.fw === m);
  fwCalc();
}
function fwCalc() {
  const x = fwEntry; if (!x) return;
  const n = fwNames().length;
  if (!fwTouched) $('fw-share').value = n ? floor2(fwMode === 'all' ? x.own / n : Math.min(x.amount / (n + 1), x.own / n)) : '';
  const sh = num($('fw-share').value), owed = sh * n;
  $('fw-hint').innerHTML = !n || !sh ? 'Type their names. They show up under People until they pay you back.'
    : owed > x.own + 0.005 ? `<span class="bad">That is more than your share of ${inr(x.own)}.</span>`
    : `${n === 1 ? esc(fwNames()[0]) + ' owes' : n + ' people owe'} you ${inr(owed)} · your own spend becomes ${inr(x.own - owed)}.<br>`
      + `${x.on_card ? `The card still shows the full ${inr(x.amount)}: you did pay it.` : 'Your bank already paid it.'} When they pay you back, tap <b>Paid</b> in People: it is not counted as income.`;
}
$('fw-people').addEventListener('input', fwCalc);
$('fw-share').addEventListener('input', () => { fwTouched = $('fw-share').value !== ''; fwCalc(); });
document.addEventListener('click', e => { const b = e.target.closest('[data-fw]'); if (b) setFw(b.dataset.fw); });

function openSplit(x) {
  openSheet('split');
  fwEntry = x; $('fw-people').value = '';
  $('fw-what').innerHTML = `<div class="t">${esc(x.note || x.merchant || 'Spend')}</div>
    <div class="sub">${shortDate(x.date)} · ${x.on_card ? 'Slice card' : 'bank/UPI'} · paid ${inr(x.amount)}${x.own < x.amount ? ` · ${esc(x.owed_by)} already owe ${inr(x.amount - x.own)}` : ''}</div>`;
  setFw('all');
  setTimeout(() => $('fw-people').focus(), 50);
}

function openOwed() { return S ? S.receivables.filter(r => r.amount - r.received > 0) : []; }
function fillPick(selectId) {
  const open = openOwed();
  $('f-pick').innerHTML = open.length
    ? open.map(r => `<option value="${r.id}">${esc(r.person)}${r.note ? ' · ' + esc(r.note) : ''} (${inr(r.amount - r.received)})</option>`).join('')
    : '<option value="">Nobody owes you anything</option>';
  if (selectId) $('f-pick').value = String(selectId);
  const r = open.find(x => String(x.id) === $('f-pick').value);
  if (r && !$('f-amt').value) $('f-amt').value = Math.round(r.amount - r.received);
}
function fillTrips(selectId) {
  const trips = S ? S.trips.slice().reverse() : [];
  $('f-trip').innerHTML = trips.length ? trips.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('') : '<option value="">No trip yet (add one in Plan)</option>';
  if (selectId) $('f-trip').value = String(selectId);
}

function openSheet(k = 'spend', preset = {}) {
  $('f').reset();
  shareTouched = false; $('split-box').hidden = true; $('f-card').checked = true;
  $('f-date').value = today(); $('f-date').max = today();
  setPaid(preset.paid || 'card'); cat = ''; fillCats(); // most spends are on the Slice card
  fwEntry = null; setKind(k);
  if (preset.rid) { $('f-amt').value = ''; fillPick(preset.rid); }
  if (preset.trip) fillTrips(preset.trip);
  document.body.classList.add('locked');
  $('sheet').showModal();
  if (k !== 'split') $('f-amt').focus();
}
function closeSheet() { $('sheet').close(); }
$('sheet').addEventListener('close', () => document.body.classList.remove('locked'));
$('sheet-x').addEventListener('click', closeSheet);
$('kinds').addEventListener('click', e => { const c = e.target.closest('[data-kind]'); if (c) setKind(c.dataset.kind); });
$('f-pick').addEventListener('change', () => { const r = openOwed().find(x => String(x.id) === $('f-pick').value); if (r) $('f-amt').value = Math.round(r.amount - r.received); });

const splitNames = () => $('f-people').value.split(',').map(s => s.trim()).filter(Boolean);
function autoShare() {
  const a = num($('f-amt').value), n = splitNames().length;
  if (!shareTouched) $('f-share').value = a && n ? Math.round(a / (n + 1)) : '';
  const sh = num($('f-share').value);
  $('split-hint').textContent = a && n && sh ? `${paidFrom === 'card' ? 'Card +' : 'Bank −'}${inr(a)} · ${n} ${n === 1 ? 'person owes' : 'people owe'} you ${inr(sh * n)} · your share ${inr(a - sh * n)}` : 'Equal split includes you; change the amount if it was not equal.';
}
$('f-split').addEventListener('change', () => { $('split-box').hidden = !$('f-split').checked; if ($('f-split').checked) { autoShare(); $('f-people').focus(); } });
$('f-amt').addEventListener('input', autoShare);
$('f-people').addEventListener('input', autoShare);
$('f-share').addEventListener('input', () => { shareTouched = $('f-share').value !== ''; autoShare(); });
$('f-allthem').addEventListener('click', () => {
  const a = num($('f-amt').value), n = splitNames().length;
  if (!a || !n) { $('split-hint').textContent = 'Enter the amount and their names first.'; return; }
  $('f-share').value = floor2(a / n); shareTouched = true; autoShare();
});

async function submitSplit(msg) {
  const x = fwEntry, people = fwNames(), share = num($('fw-share').value);
  if (!x) return;
  if (!people.length) { msg('Who was it for?'); $('fw-people').focus(); return; }
  if (share <= 0) { msg('How much does each of them owe?'); $('fw-share').focus(); return; }
  if (share * people.length > x.own + 0.005) { msg(`Their shares add up to more than your ${inr(x.own)}.`); return; }
  for (const b of [$('f-go'), $('f-go-top')]) b.disabled = true;
  msg('');
  try {
    const res = await api(`/api/entries/${x.id}/split`, { method: 'POST', body: { people, share } });
    closeSheet();
    await load();
    toast(`👥 ${people.join(', ')} owe${people.length === 1 ? 's' : ''} you ${inr(share * people.length)}`, async () => {
      for (const rid of res.ids) await api('/api/receivables/' + rid, { method: 'DELETE' }).catch(() => {});
      await load(); toast('Undone');
    });
  } catch (err) {
    if (!(err instanceof SignedOut)) msg(err.message);
  } finally { for (const b of [$('f-go'), $('f-go-top')]) b.disabled = false; }
}

$('f').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = t => { $('f-msg').textContent = t; };
  if (kind === 'split') return submitSplit(msg);
  const amount = num($('f-amt').value);
  if (amount <= 0) { msg('Enter an amount.'); $('f-amt').focus(); return; }
  const body = { kind, amount, date: $('f-date').value || today(), note: $('f-note').value.trim() };
  if (kind === 'spend') body.paid_from = paidFrom;
  if ((kind === 'spend' || kind === 'refund') && cat) body.category = cat;
  if (kind === 'spend' && $('f-split').checked && splitNames().length) { body.people = splitNames(); body.share = num($('f-share').value); }
  if (kind === 'lend') { body.person = $('f-person').value.trim(); if (!body.person) { msg('Who owes you?'); $('f-person').focus(); return; } }
  if (kind === 'repaid') { body.receivable_id = +$('f-pick').value; if (!body.receivable_id) { msg('Nobody owes you anything right now.'); return; } }
  if (kind === 'trip') { body.trip_id = +$('f-trip').value || null; body.on_card = $('f-card').checked; }

  for (const b of [$('f-go'), $('f-go-top')]) b.disabled = true;
  msg('');
  try {
    const res = await api('/api/entries', { method: 'POST', body });
    closeSheet();
    await load();
    toast(`Saved ${inr(amount)} · ${kind === 'spend' ? (paidFrom === 'card' ? 'card spend' : 'bank spend') : KINDS[kind].label.toLowerCase()}`,() => write('/api/entries/' + res.id, { method: 'DELETE' }, 'Undone'));
  } catch (err) {
    if (!(err instanceof SignedOut)) msg(err.message);
  } finally { for (const b of [$('f-go'), $('f-go-top')]) b.disabled = false; }
});

// ---------------------------------------------------------------- toast with undo
let toastTimer, toastUndo;
function toast(text, undo) {
  $('toast-t').textContent = text; toastUndo = undo;
  $('toast-undo').hidden = !undo; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; toastUndo = null; }, undo ? 6000 : 3000);
}
$('toast-undo').addEventListener('click', () => { const u = toastUndo; $('toast').hidden = true; toastUndo = null; u && u(); });

// ---------------------------------------------------------------- taps
document.addEventListener('click', async e => {
  const t = e.target.closest('button'); if (!t || !S && t.dataset.act) return;
  if (t.dataset.view && t.closest('.tabbar')) return go(t.dataset.view);
  switch (t.dataset.act) {
    case 'go': return go(t.dataset.view, t.dataset.scroll);
    case 'add': return openSheet(t.dataset.kind || (view === 'people' ? 'lend' : 'spend'), { trip: t.dataset.trip });
    case 'part': return openSheet('repaid', { rid: t.dataset.id });
    case 'paid': {
      const r = S.receivables.find(x => String(x.id) === t.dataset.id); if (!r) return;
      t.disabled = true;
      const res = await write('/api/entries', { method: 'POST', body: { kind: 'repaid', receivable_id: r.id, amount: r.amount - r.received, date: today() } });
      if (res) confetti();
      if (res) toast(`🎉 ${r.person} paid ${inr(r.amount - r.received)}`, () => write('/api/entries/' + res.id, { method: 'DELETE' }, 'Undone'));
      return;
    }
    case 'del': {
      const en = S.activity.find(x => String(x.id) === t.dataset.id) || S.tripEntries.find(x => String(x.id) === t.dataset.id) || S.extra.thisMonth.find(x => String(x.id) === t.dataset.id) || (S.savings.entries || []).map(x => ({ ...x, note: x.place })).find(x => String(x.id) === t.dataset.id);
      const extra = en && (en.type === 'lent' || en.type === 'expense') && S.receivables.some(r => r.entry_id === en.id) ? '\n\nThis also removes what people owe you from it.' : '';
      if (!confirm(`Delete ${en ? inr(en.amount) + (en.note ? ' · ' + en.note : '') : 'this entry'}?${extra}`)) return;
      return write('/api/entries/' + t.dataset.id, { method: 'DELETE' }, 'Deleted');
    }
    case 'fixed-del': return write('/api/fixed/' + t.dataset.id, { method: 'DELETE' }, 'Removed');
    case 'recv-del': {
      const r = S.receivables.find(x => String(x.id) === t.dataset.id); if (!r) return;
      if (!confirm(`Remove ${r.person} owing you ${inr(r.amount - r.received)}${r.note ? ' (' + r.note + ')' : ''}?${r.entry_id ? '\n\nThe spend it came from counts fully as yours again.' : ''}`)) return;
      return write('/api/receivables/' + r.id, { method: 'DELETE' }, 'Removed');
    }
  }
  if (t.dataset.pay) { $('p-pay').value = t.dataset.pay; return write('/api/settings', { method: 'PUT', body: { monthly_pay: +t.dataset.pay } }); }
});

$('refresh').addEventListener('click', refreshNow);

// Pull down to refresh. Only in the Home Screen app: Safari in the browser already has its own.
if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) {
  const ind = $('ptr'), NEED = 70;
  let y0 = null, pulled = 0;
  addEventListener('touchstart', e => {
    y0 = scrollY <= 0 && !$('sheet').open && e.touches.length === 1 ? e.touches[0].clientY : null; pulled = 0;
  }, { passive: true });
  addEventListener('touchmove', e => {
    if (y0 == null) return;
    pulled = Math.max(0, e.touches[0].clientY - y0);
    ind.hidden = pulled < 12;
    ind.style.transform = `translateY(${Math.min(pulled, NEED + 20) * 0.8}px) rotate(${pulled * 3}deg)`;
    ind.classList.toggle('ready', pulled >= NEED);
  }, { passive: true });
  addEventListener('touchend', () => {
    if (y0 == null) return;
    y0 = null; ind.hidden = true; ind.style.transform = '';
    if (pulled >= NEED) refreshNow();
  }, { passive: true });
}
$('fixed-add').addEventListener('click', async () => {
  const res = await write('/api/fixed', { method: 'POST', body: { name: 'New cost', amount: 0 } });
  if (res) setTimeout(() => { const i = document.querySelector(`[data-fixed-name="${res.id}"]`); i && (i.focus(), i.select()); }, 50);
});
$('trip-new').addEventListener('click', () => {
  const name = prompt('Trip name', 'Kashmir trip'); if (!name || !name.trim()) return;
  write('/api/trips', { method: 'POST', body: { name: name.trim(), month: ym() } }, 'Trip added');
});

// inline edits save when the field loses focus
document.addEventListener('change', e => {
  const t = e.target; if (!S) return;
  if (t.dataset.fixedName) write('/api/fixed/' + t.dataset.fixedName, { method: 'PUT', body: { name: t.value } });
  else if (t.dataset.fixedAmt) write('/api/fixed/' + t.dataset.fixedAmt, { method: 'PUT', body: { amount: num(t.value) } });
  else if (t.dataset.tripBudget) write('/api/trips/' + t.dataset.tripBudget, { method: 'PUT', body: { budget: num(t.value) || null } }, 'Budget saved');
  else if (t.id === 'p-pay') write('/api/settings', { method: 'PUT', body: { monthly_pay: num(t.value) } });
  else if (t.id === 'p-use') write('/api/settings', { method: 'PUT', body: { use_collected: t.checked } });
});
document.addEventListener('keydown', e => { // "Done"/return on a single inline field: commit it
  if (e.key === 'Enter' && e.target.matches('#p-pay, [data-fixed-name], [data-fixed-amt], [data-trip-budget]')) { e.preventDefault(); e.target.blur(); }
});

$('settings').addEventListener('submit', async e => {
  e.preventDefault();
  const body = { income: num($('s-inc').value), statement_day: $('s-stmt').value.trim() ? num($('s-stmt').value) : null };
  if (num($('s-limit').value) > 0) body.card_limit = num($('s-limit').value);
  const out = $('s-out').value.trim();
  if (out !== '' && Math.abs(num(out) - Math.max(S.outstanding, 0)) >= 0.01) {
    if (!confirm(`Set the card outstanding to ${inr(num(out))}? The difference from ${inr(S.outstanding)} is saved as an adjustment.`)) return;
    body.outstanding = num(out);
  }
  document.activeElement?.blur();
  await write('/api/settings', { method: 'PUT', body }, 'Settings saved');
});

async function signOut() {
  if (!confirm('Sign out on this device?')) return;
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  try { localStorage.removeItem(CACHE); } catch {}
  S = null; showLogin();
}
$('logout').addEventListener('click', signOut);
$('logout-top').addEventListener('click', signOut);

$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('login-go').disabled = true; $('login-msg').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('login-pw').value } });
    $('login-pw').value = '';
    await load();
  } catch (err) { $('login-msg').textContent = err.message; }
  finally { $('login-go').disabled = false; }
});

// Refresh when coming back to the app (another device may have added entries).
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S && Date.now() - lastLoad > 20000) load(); });
window.addEventListener('online', () => S && load());

// ---------------------------------------------------------------- boot
try { const c = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (c && c.settings) { S = c; showApp(); render(); setStatus('Refreshing…'); } } catch {}
try { const v = sessionStorage.getItem('mt-view'); if (v && $('v-' + v)) go(v); } catch {}
load();
})();
