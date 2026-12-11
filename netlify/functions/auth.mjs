// POST /api/login {password}  -> sets the session cookie
// POST /api/logout            -> clears it
import { handle, json, readJson, route, sameSecret, sessionCookie, clearedCookie, HttpError } from '../lib/http.mjs';

export default handle(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
  const [action] = route(req);

  if (action === 'logout') return json({ ok: true }, 200, { 'set-cookie': clearedCookie(req) });

  const expected = process.env.APP_PASSWORD;
  if (!expected) throw new HttpError(500, 'APP_PASSWORD is not set');
  const { password } = await readJson(req);
  if (!sameSecret(password ?? '', expected)) {
    await new Promise(r => setTimeout(r, 800)); // slow down guessing
    throw new HttpError(401, 'Wrong password');
  }
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req) });
}, { auth: false });

export const config = { path: ['/api/login', '/api/logout'] };
