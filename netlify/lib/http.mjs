// Shared helpers for every function: JSON responses, session cookie, input checks, error handling.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

let _sql;
export const db = () => (_sql ??= neon(process.env.DATABASE_URL));

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

// ---- session: cookie value is "v1.<expiry epoch>.<hmac>" signed with SESSION_SECRET ----
const COOKIE = 'mt_session';
const MAX_AGE = 90 * 86400; // stay signed in on the phone for 90 days

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(500, 'SESSION_SECRET must be set (32+ characters)');
  return s;
}
const sign = v => createHmac('sha256', secret()).update(v).digest('base64url');
const sha = s => createHash('sha256').update(String(s)).digest();

/** Constant-time comparison that also hides length differences. */
export const sameSecret = (a, b) => timingSafeEqual(sha(a), sha(b));

function attrs(req, maxAge) {
  const host = new URL(req.url).hostname;
  const local = host === 'localhost' || host === '127.0.0.1';
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${local ? '' : '; Secure'}`;
}
export function sessionCookie(req) {
  const v = `v1.${Math.floor(Date.now() / 1000) + MAX_AGE}`;
  return `${COOKIE}=${v}.${sign(v)}; ${attrs(req, MAX_AGE)}`;
}
export const clearedCookie = req => `${COOKIE}=; ${attrs(req, 0)}`;

export function isSignedIn(req) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)mt_session=([^;]+)/);
  if (!m) return false;
  const [ver, exp, mac] = m[1].split('.');
  if (ver !== 'v1' || !/^\d+$/.test(exp || '') || !mac) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  return sameSecret(mac, sign(`v1.${exp}`));
}

/** Wraps a handler: checks the session (unless auth:false) and turns errors into JSON. */
/** A page load from the address bar or a link (not a script's fetch). Older browsers without Sec-Fetch-* headers: go by Accept. */
function isBrowserNavigation(req) {
  if (req.method !== 'GET') return false;
  const mode = req.headers.get('sec-fetch-mode');
  if (mode) return mode === 'navigate';
  return (req.headers.get('accept') || '').includes('text/html');
}

export function handle(fn, { auth = true } = {}) {
  return async (req, context) => {
    try {
      // Someone typed an /api/... address into the browser: send them to the app instead of showing raw data.
      // The app's own fetch() calls send Sec-Fetch-Mode: cors/same-origin, never "navigate".
      if (isBrowserNavigation(req)) return new Response(null, { status: 302, headers: { location: '/', 'cache-control': 'no-store' } });
      if (auth && !isSignedIn(req)) return json({ error: 'Sign in first' }, 401);
      return await fn(req, context);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server' }, 500);
    }
  };
}

// ---- input checks ----
export async function readJson(req) {
  try { return (await req.json()) ?? {}; } catch { throw new HttpError(400, 'Body must be JSON'); }
}
/** Path segments after /api/, e.g. /api/fixed/3 -> ['fixed', '3'] */
export const route = req => new URL(req.url).pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);

export const todayIST = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export function money(v, { allowZero = false, allowNegative = false } = {}) {
  const n = typeof v === 'string' ? Number(v.replace(/[,₹\s]/g, '')) : Number(v);
  const ok = Number.isFinite(n) && Math.abs(n) <= 1e8 && (allowNegative || n >= 0) && (allowZero || n !== 0);
  if (!ok || v === '' || v == null) throw new HttpError(400, 'Enter a valid amount');
  return Math.round(n * 100) / 100;
}
export function isoDate(v) {
  if (v == null || v === '') return todayIST();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, 'Date must be YYYY-MM-DD');
  return v;
}
export const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
export function id(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Bad id');
  return n;
}
