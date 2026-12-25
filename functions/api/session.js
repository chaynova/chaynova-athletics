import {
  json,
  requirePurchasing
} from '../_shared/purchasing.js';

import {
  createGuestSession,
  getSession,
  readSessionToken,
  sessionCookie,
  clearSessionCookie,
  revokeSession
} from '../lib/customer-session.mjs';

function sameOrigin(request) {
  return request.headers.get('Origin') ===
    new URL(request.url).origin;
}

function reply(data, cookie) {
  const response = json(data);
  if (cookie) response.headers.set('Set-Cookie', cookie);
  return response;
}

export async function onRequestPost({request, env}) {
  if (!sameOrigin(request))
    return json({status:'error'}, 403);

  const guard = await requirePurchasing(env);
  if (!guard.allowed) return guard.response;

  try {
    const db = env.CHAYNOVA_DB;
    const existing = await getSession(
      db, readSessionToken(request)
    );

    if (existing) {
      return reply({
        status:'success',
        authenticated:true,
        expires:existing.expires
      });
    }

    const session = await createGuestSession(db);

    return reply({
      status:'success',
      authenticated:true,
      expires:session.expires
    }, sessionCookie(session.token));

  } catch {
    return json({
      status:'error',
      message:'Session unavailable.'
    }, 503);
  }
}

export async function onRequestDelete({request, env}) {
  if (!sameOrigin(request))
    return json({status:'error'}, 403);

  try {
    await revokeSession(
      env.CHAYNOVA_DB, readSessionToken(request)
    );

    return reply({
      status:'success',
      authenticated:false
    }, clearSessionCookie());

  } catch {
    return json({
      status:'error',
      message:'Unable to close session.'
    }, 503);
  }
}
