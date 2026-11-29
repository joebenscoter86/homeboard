// Google service-account access tokens: sign an RS256 JWT with the account's private key and
// exchange it at the token endpoint (OAuth 2.0 JWT bearer grant). WebCrypto only, no libraries,
// so the same code runs in Cloudflare Workers and in Node for tests.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const JWT_LIFETIME_S = 3600;
/** A cached token is replaced once fewer than this many ms of its life remain. */
const REFRESH_MARGIN_MS = 60_000;

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The base64 body of a PEM block, with the BEGIN/END lines and all whitespace removed. */
function pemBody(pem: string): string {
  return pem.replace(/-----(?:BEGIN|END)[A-Z ]*-----|\s/g, '');
}

interface Signer {
  email: string;
  key: CryptoKey;
  /** Strings that must never appear in an error message. */
  secrets: string[];
}

async function loadSigner(keyJson: string): Promise<Signer> {
  let parsed: { client_email?: unknown; private_key?: unknown } | null;
  try {
    parsed = JSON.parse(keyJson);
  } catch {
    // Not chained: V8's JSON error text quotes part of the input, which is the secret.
    throw new Error('GOOGLE_SA_KEY_JSON is not valid JSON');
  }
  const email = parsed?.client_email;
  const pem = parsed?.private_key;
  if (typeof email !== 'string' || typeof pem !== 'string') {
    throw new Error('GOOGLE_SA_KEY_JSON must contain client_email and private_key');
  }
  const body = pemBody(pem);
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return { email, key, secrets: [pem, body] };
}

/** Truncated text with every PEM block and known secret masked, safe to put in an error. */
function redact(text: string, secrets: string[]): string {
  let out = text.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    '[redacted]',
  );
  for (const secret of secrets) out = out.split(secret).join('[redacted]');
  return out.length > 500 ? `${out.slice(0, 500)}...` : out;
}

/**
 * Returns a function that yields a Google access token for the given service account and scopes.
 * The token is cached and replaced when fewer than 60 s of its lifetime remain. Failures
 * (bad key JSON, non-200 from Google) reject the returned promise and never include the key.
 */
export function makeTokenSource(
  keyJson: string,
  scopes: string[],
  deps: { fetchImpl?: typeof fetch; now?: () => number } = {},
): () => Promise<string> {
  const fetchImpl: typeof fetch = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;
  let signer: Promise<Signer> | undefined;
  let cached: { token: string; expiresAt: number } | undefined;

  return async () => {
    const startedAt = now();
    if (cached && cached.expiresAt - startedAt >= REFRESH_MARGIN_MS) return cached.token;

    signer ??= loadSigner(keyJson);
    const { email, key, secrets } = await signer;

    const iat = Math.floor(startedAt / 1000);
    const claims = { iss: email, scope: scopes.join(' '), aud: TOKEN_URL, iat, exp: iat + JWT_LIFETIME_S };
    const signingInput = `${base64Url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))}.${base64Url(utf8(JSON.stringify(claims)))}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(signingInput));
    const assertion = `${signingInput}.${base64Url(new Uint8Array(signature))}`;

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: GRANT_TYPE, assertion }).toString(),
    });
    if (res.status !== 200) {
      const detail = redact(await res.text(), [...secrets, assertion]);
      throw new Error(`Google token request failed: HTTP ${res.status} ${detail}`);
    }

    const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: access_token, expiresAt: startedAt + expires_in * 1000 };
    return access_token;
  };
}
