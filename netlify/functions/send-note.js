const crypto = require('crypto');

const CORS_ORIGINS = new Set([
  'https://app-lab7.github.io',
  'https://harmonious-nasturtium-2838aa.netlify.app',
]);

function response(statusCode, body, origin) {
  const allowOrigin = CORS_ORIGINS.has(origin) ? origin : 'https://app-lab7.github.io';
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Vary': 'Origin',
    },
    body: JSON.stringify(body),
  };
}

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}

function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(serviceAccount.private_key, 'base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const assertion = `${unsigned}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!tokenRes.ok) throw new Error(`token:${tokenRes.status}`);
  const token = await tokenRes.json();
  return token.access_token;
}

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  if (event.httpMethod === 'OPTIONS') return response(204, {}, origin);
  if (event.httpMethod !== 'POST') return response(405, { ok: false, error: 'method_not_allowed' }, origin);
  if (!CORS_ORIGINS.has(origin)) return response(403, { ok: false, error: 'origin_not_allowed' }, origin);

  const expectedPassphrase = process.env.SYNCNOTES_PASSPHRASE;
  const uid = process.env.SYNCNOTES_UID;
  const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!expectedPassphrase || !uid || !serviceAccountRaw) {
    return response(503, { ok: false, error: 'server_not_configured' }, origin);
  }

  let data;
  try { data = JSON.parse(event.body || '{}'); }
  catch { return response(400, { ok: false, error: 'invalid_json' }, origin); }

  if (!safeEqual(data.passphrase, expectedPassphrase)) {
    return response(401, { ok: false, error: 'wrong_passphrase' }, origin);
  }

  const title = String(data.title || '文書メモ').trim().slice(0, 120) || '文書メモ';
  const content = String(data.content || '').trim();
  if (!content) return response(400, { ok: false, error: 'empty_content' }, origin);
  if (content.length > 200000) return response(413, { ok: false, error: 'too_large' }, origin);

  try {
    const serviceAccount = JSON.parse(serviceAccountRaw);
    const token = await getAccessToken(serviceAccount);
    const projectId = serviceAccount.project_id || 'syncnotes-8efba';
    const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/users/${encodeURIComponent(uid)}/notes`;
    const now = new Date().toISOString();
    const doc = {
      fields: {
        title: { stringValue: title },
        content: { stringValue: content },
        tags: { arrayValue: { values: [] } },
        createdAt: { timestampValue: now },
        updatedAt: { timestampValue: now },
        source: { stringValue: 'document-editor' },
      },
    };
    const saveRes = await fetch(firestoreUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(doc),
    });
    if (!saveRes.ok) {
      const detail = await saveRes.text();
      console.error('Firestore write failed', saveRes.status, detail);
      throw new Error(`firestore:${saveRes.status}`);
    }
    const saved = await saveRes.json();
    return response(200, { ok: true, id: String(saved.name || '').split('/').pop() }, origin);
  } catch (err) {
    console.error(err);
    return response(500, { ok: false, error: 'save_failed' }, origin);
  }
};
