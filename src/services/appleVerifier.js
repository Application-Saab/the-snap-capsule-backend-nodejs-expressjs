const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys";
const KEYS_TTL_MS = 24 * 60 * 60 * 1000; // Apple rotates keys rarely
const MIN_REFETCH_MS = 60 * 1000; // an unknown key ID refetches at most once a minute

/**
 * Returns a function that verifies a "Sign in with Apple" ID token (the
 * `id_token` Apple's JS gives the browser) and returns the user's profile.
 *
 * It checks the signature against Apple's published public keys (RS256),
 * that Apple issued it, that it's for our Services ID (audience) and that it
 * hasn't expired. The nonce is returned for the caller to compare.
 *
 * Only the Services ID is needed. No private key: we don't exchange the
 * authorization code, we only trust the signed ID token.
 *
 * @param {string} clientId  Apple Services ID, e.g. com.thesnapcapsule.web
 * @param {object} [options]
 * @param {Function} [options.fetchKeys] () => Promise<{ keys: JWK[] }> (tests)
 */
function createAppleVerifier(clientId, { fetchKeys = defaultFetchKeys, now = () => Date.now() } = {}) {
  let cache = new Map(); // kid → KeyObject
  let fetchedAt = 0;

  async function refreshKeys() {
    const { keys } = await fetchKeys();
    const next = new Map();
    for (const jwk of keys || []) {
      if (jwk.kty === "RSA" && jwk.kid) next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: "jwk" }));
    }
    cache = next;
    fetchedAt = now();
  }

  async function keyFor(kid) {
    const stale = now() - fetchedAt > KEYS_TTL_MS;
    if (stale || (!cache.has(kid) && now() - fetchedAt > MIN_REFETCH_MS)) await refreshKeys();
    const key = cache.get(kid);
    if (!key) throw new Error("Unknown Apple signing key");
    return key;
  }

  return async function verifyAppleIdToken(idToken) {
    const decoded = jwt.decode(idToken, { complete: true });
    if (!decoded || !decoded.header || !decoded.header.kid) throw new Error("Not an Apple ID token");
    const key = await keyFor(decoded.header.kid);
    const payload = jwt.verify(idToken, key, {
      algorithms: ["RS256"],
      issuer: APPLE_ISSUER,
      audience: clientId,
    });
    if (!payload.sub) throw new Error("Apple token has no subject");
    return {
      appleId: payload.sub,
      email: payload.email ? String(payload.email).toLowerCase() : undefined,
      // Apple sends these as booleans or as the strings "true"/"false".
      emailVerified: payload.email_verified === true || payload.email_verified === "true",
      privateEmail: payload.is_private_email === true || payload.is_private_email === "true",
      nonce: payload.nonce,
    };
  };
}

async function defaultFetchKeys() {
  const res = await fetch(APPLE_KEYS_URL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Apple keys request failed (${res.status})`);
  return res.json();
}

module.exports = { createAppleVerifier, APPLE_ISSUER };
