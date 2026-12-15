const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { buildTestApp } = require("./helpers");
const { createAppleVerifier, APPLE_ISSUER } = require("../src/services/appleVerifier");

const ORIGIN = "http://localhost:3000";

// Starts a sign-in like the website does: gets a nonce (and its cookie).
async function startSignIn(agent) {
  const res = await agent.get("/api/auth/apple/nonce").set("Origin", ORIGIN);
  assert.equal(res.status, 200);
  return res.body.nonce;
}

describe("Sign in with Apple: endpoints", () => {
  test("GET /apple/nonce returns a random nonce and an httpOnly cookie for /api/auth/apple", async () => {
    const { app } = buildTestApp();
    const res = await request(app).get("/api/auth/apple/nonce").set("Origin", ORIGIN);
    assert.equal(res.status, 200);
    assert.match(res.body.nonce, /^[A-Za-z0-9_-]{43}$/);
    const cookie = res.headers["set-cookie"].find((c) => c.startsWith("sc_apple_nonce="));
    assert.ok(cookie.includes(`sc_apple_nonce=${res.body.nonce}`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Path=\/api\/auth\/apple/);
    assert.match(cookie, /Max-Age=600/);
    assert.equal(res.headers["cache-control"], "no-store");
    const again = await request(app).get("/api/auth/apple/nonce").set("Origin", ORIGIN);
    assert.notEqual(again.body.nonce, res.body.nonce);
  });

  test("creates a user and signs in (cookie, no token for browsers)", async () => {
    const { app, users } = buildTestApp();
    const agent = request.agent(app);
    const nonce = await startSignIn(agent);
    const res = await agent
      .post("/api/auth/apple")
      .set("Origin", ORIGIN)
      .send({ idToken: `apple-meera|${nonce}`, firstName: "Meera", lastName: "Shah" });
    assert.equal(res.status, 200);
    assert.deepEqual(
      { name: res.body.user.name, email: res.body.user.email, emailVerified: res.body.user.emailVerified },
      { name: "Meera Shah", email: "meera@example.com", emailVerified: true }
    );
    assert.equal("token" in res.body, false);
    assert.equal("appleId" in res.body.user, false);
    const cookies = res.headers["set-cookie"].join("\n");
    assert.match(cookies, /sc_session=[^;]+; Path=\//);
    assert.match(cookies, /sc_apple_nonce=; Path=\/api\/auth\/apple; HttpOnly; SameSite=Lax; Max-Age=0/);
    assert.equal(users.rows.size, 1);
    assert.equal([...users.rows.values()][0].appleId, "a-meera");
  });

  test("signing in again: same user; the name from the first time is kept", async () => {
    const { app, users } = buildTestApp();
    const agent = request.agent(app);
    const nonce1 = await startSignIn(agent);
    const first = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-meera|${nonce1}`, firstName: "Meera" });
    const nonce2 = await startSignIn(agent);
    const second = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-meera|${nonce2}` });
    assert.equal(second.status, 200);
    assert.equal(second.body.user.id, first.body.user.id);
    assert.equal(second.body.user.name, "Meera");
    assert.equal(users.rows.size, 1);
  });

  test("links Apple to an existing Google/email user with the same verified email", async () => {
    const { app, users } = buildTestApp();
    const existing = await users.create({ email: "ravi@example.com", emailVerified: true, name: "Ravi", googleId: "g-ravi" });
    const agent = request.agent(app);
    const nonce3 = await startSignIn(agent);
    const res = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-ravi|${nonce3}` });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.id, existing.id);
    const row = users.rows.get(existing.id);
    assert.equal(row.appleId, "a-ravi");
    assert.equal(row.googleId, "g-ravi");
    assert.equal(users.rows.size, 1);
  });

  test("refuses to re-link an email already linked to a different Apple account", async () => {
    const { app, users } = buildTestApp();
    await users.create({ email: "ravi@example.com", emailVerified: true, appleId: "a-ravi" });
    const agent = request.agent(app);
    const nonce4 = await startSignIn(agent);
    const res = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-ravi-other|${nonce4}` });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "APPLE_ACCOUNT_CONFLICT");
  });

  test("private relay email: new account with that relay address", async () => {
    const { app, users } = buildTestApp();
    const agent = request.agent(app);
    const nonce5 = await startSignIn(agent);
    const res = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-relay|${nonce5}` });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, "x7k2@privaterelay.appleid.com");
    assert.equal(users.rows.size, 1);
  });

  test("works without an email (user shared none)", async () => {
    const { app } = buildTestApp();
    const agent = request.agent(app);
    const nonce6 = await startSignIn(agent);
    const res = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-no-email|${nonce6}` });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, null);
  });

  test("rejects a token Apple did not sign", async () => {
    const { app, users } = buildTestApp();
    const agent = request.agent(app);
    const nonce7 = await startSignIn(agent);
    const res = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `forged|${nonce7}` });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, "INVALID_APPLE_TOKEN");
    assert.equal(users.rows.size, 0);
  });

  test("rejects a token without this browser's nonce (no cookie, wrong nonce, or reused)", async () => {
    const { app, users } = buildTestApp();
    // No nonce cookie at all (e.g. a token stolen and replayed elsewhere)
    const noCookie = await request(app).post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: "apple-meera|abc" });
    assert.equal(noCookie.status, 401);
    assert.equal(noCookie.body.code, "INVALID_APPLE_NONCE");
    // Cookie present, token carries another nonce
    const agent = request.agent(app);
    await startSignIn(agent);
    const wrong = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: "apple-meera|someone-elses-nonce" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, "INVALID_APPLE_NONCE");
    // A good sign-in, then the same token again: the nonce was used up
    const nonce = await startSignIn(agent);
    assert.equal((await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-meera|${nonce}` })).status, 200);
    const replay = await agent.post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: `apple-meera|${nonce}` });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, "INVALID_APPLE_NONCE");
    assert.equal(users.rows.size, 1);
  });

  test("rejects a missing token and over-long names", async () => {
    const { app } = buildTestApp();
    assert.equal((await request(app).post("/api/auth/apple").set("Origin", ORIGIN).send({})).body.code, "INVALID_REQUEST");
    const long = await request(app).post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: "x", firstName: "a".repeat(61) });
    assert.equal(long.status, 400);
  });

  test("refuses sign-in from another website (origin check)", async () => {
    const { app } = buildTestApp();
    const res = await request(app).post("/api/auth/apple").set("Origin", "https://evil.example").send({ idToken: "apple-meera|x" });
    assert.equal(res.status, 403);
  });

  test("Apple sign-in off (no APPLE_CLIENT_ID): 503 on both endpoints", async () => {
    const { app } = buildTestApp({ verifyAppleToken: undefined });
    const nonce = await request(app).get("/api/auth/apple/nonce").set("Origin", ORIGIN);
    assert.equal(nonce.status, 503);
    assert.equal(nonce.body.code, "APPLE_NOT_CONFIGURED");
    const res = await request(app).post("/api/auth/apple").set("Origin", ORIGIN).send({ idToken: "apple-meera|x" });
    assert.equal(res.status, 503);
  });
});

describe("Sign in with Apple: token verification (appleVerifier)", () => {
  // A key pair standing in for Apple's, published as a JWKS like Apple does.
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" };
  const CLIENT_ID = "com.thesnapcapsule.web";
  const sign = (claims, opts = {}) =>
    jwt.sign({ sub: "001234.abc", email: "Meera@Example.com", email_verified: "true", nonce: "n1", ...claims }, opts.key || privateKey, {
      algorithm: "RS256",
      keyid: opts.kid || "test-kid",
      issuer: opts.issuer || APPLE_ISSUER,
      audience: opts.audience || CLIENT_ID,
      expiresIn: opts.expiresIn || "10m",
    });
  const verifier = (fetches = { n: 0 }) =>
    createAppleVerifier(CLIENT_ID, {
      fetchKeys: async () => {
        fetches.n += 1;
        return { keys: [jwk] };
      },
    });

  test("accepts a valid token and returns the profile", async () => {
    const profile = await verifier()(sign({ is_private_email: "false" }));
    assert.deepEqual(profile, { appleId: "001234.abc", email: "meera@example.com", emailVerified: true, privateEmail: false, nonce: "n1" });
  });

  test("email_verified as a boolean also works", async () => {
    assert.equal((await verifier()(sign({ email_verified: true }))).emailVerified, true);
    assert.equal((await verifier()(sign({ email_verified: "false" }))).emailVerified, false);
  });

  test("rejects: wrong audience, wrong issuer, expired, other key, unknown key ID, not a JWT", async () => {
    const v = verifier();
    await assert.rejects(v(sign({}, { audience: "com.someone.else" })));
    await assert.rejects(v(sign({}, { issuer: "https://evil.example" })));
    await assert.rejects(v(sign({}, { expiresIn: "-1s" })));
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await assert.rejects(v(sign({}, { key: other })));
    await assert.rejects(v(sign({}, { kid: "unknown-kid" })), /Unknown Apple signing key/);
    await assert.rejects(v("not-a-token"));
  });

  test("rejects an HS256 token signed with the public key (algorithm confusion)", async () => {
    const forged = jwt.sign({ sub: "x", nonce: "n1" }, publicKey.export({ format: "pem", type: "spki" }), {
      algorithm: "HS256",
      keyid: "test-kid",
      issuer: APPLE_ISSUER,
      audience: CLIENT_ID,
    });
    await assert.rejects(verifier()(forged));
  });

  test("caches Apple's keys: many sign-ins, one download", async () => {
    const fetches = { n: 0 };
    const v = verifier(fetches);
    for (let i = 0; i < 5; i++) await v(sign({}));
    assert.equal(fetches.n, 1);
  });
});
