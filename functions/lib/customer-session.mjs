import { sessionHash } from './checkout-local.mjs';

export const SESSION_SECONDS = 3600;
export const COOKIE_NAME = '__Host-cn_session';

function validToken(token) {
  return typeof token === 'string' &&
    /^[a-f0-9]{64}$/.test(token);
}

export function readSessionToken(request) {
  const cookies = request.headers.get('Cookie') || '';
  const values = cookies.split(';')
    .map(x => x.trim())
    .filter(x => x.startsWith(COOKIE_NAME + '='))
    .map(x => x.slice(COOKIE_NAME.length + 1));

  return values.length === 1 && validToken(values[0])
    ? values[0] : null;
}

export function sessionCookie(token) {
  if (!validToken(token)) throw Error('Invalid token');
  return `${COOKIE_NAME}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
}

export async function createGuestSession(
  db, now = Math.floor(Date.now()/1000)
) {
  if (!db || !Number.isSafeInteger(now) || now < 0)
    throw Error('Session unavailable');

  const token = Array.from(
    crypto.getRandomValues(new Uint8Array(32)),
    x => x.toString(16).padStart(2,'0')
  ).join('');

  const owner = 'guest-' + crypto.randomUUID();
  const expires = now + SESSION_SECONDS;

  await db.prepare(`
    INSERT INTO local_sessions
    (token_hash, owner, vip, address, expires)
    VALUES (?, ?, 0, '', ?)
  `).bind(
    await sessionHash(token), owner, expires
  ).run();

  return { token, owner, expires };
}

export async function getSession(
  db, token, now = Math.floor(Date.now()/1000)
) {
  if (!db || !validToken(token) ||
      !Number.isSafeInteger(now) || now < 0)
    return null;

  return await db.prepare(`
    SELECT owner, vip, address, expires
    FROM local_sessions
    WHERE token_hash=? AND expires>?
  `).bind(await sessionHash(token), now).first();
}

export async function revokeSession(db, token) {
  if (!db || !validToken(token)) return;

  await db.prepare(`
    DELETE FROM local_sessions WHERE token_hash=?
  `).bind(await sessionHash(token)).run();
}
