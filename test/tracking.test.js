const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { buildTestApp, TEST_CONFIG } = require("./helpers");
const { signSessionToken } = require("../src/utils/sessionToken");
const { loadEnv } = require("../src/config/env");

const SITE = TEST_CONFIG.corsOrigins[0];
const VISIT = "/api/track/visit";
// A real browser (requests with no or a crawler User-Agent are not saved).
const BROWSER = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const VID = "3f1c2b9e-8d4a-4c3b-9a1e-5b6c7d8e9f00";

const visitorCookie = (res) => (res.headers["set-cookie"] || []).find((c) => c.startsWith("sc_vid="));

// Admin panel requests (shared by the admin tests below).
const HORA_SECRET = "hora-admin-secret-that-is-long-enough-1234";
const DASHBOARD = "https://admin.example.com";
const withAdmin = (overrides = {}) =>
  buildTestApp({ config: { ...TEST_CONFIG, HORA_JWT_SECRET: HORA_SECRET, adminOrigins: [DASHBOARD] }, ...overrides });
// Same shape as Hora's admin_signin token.
const horaToken = (fields = {}, secret = HORA_SECRET, options = { expiresIn: "365d" }) =>
  jwt.sign({ _id: "65a000000000000000000001", name: "Admin", email: "admin@horaservices.com", phone: "", role: "admin", ...fields }, secret, options);

describe("POST /api/track/visit", () => {
  test("a visitor without an ID gets a new one in the sc_vid cookie", async () => {
    const { app, visitors } = buildTestApp();
    const res = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({});
    assert.equal(res.status, 200);
    const { visitorId, signedIn } = res.body.data;
    assert.match(visitorId, /^[0-9a-f-]{36}$/);
    assert.equal(signedIn, false);
    const cookie = visitorCookie(res);
    assert.ok(cookie.startsWith(`sc_vid=${visitorId};`));
    assert.match(cookie, /Max-Age=31536000/);
    assert.doesNotMatch(cookie, /HttpOnly/);
    assert.ok(visitors.rows.has(visitorId));
  });

  test("keeps the visitorId sent in the body, header or cookie", async () => {
    const { app, visitors } = buildTestApp();
    const body = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId: VID });
    assert.equal(body.body.data.visitorId, VID);
    const header = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Visitor-Id", VID).send({});
    assert.equal(header.body.data.visitorId, VID);
    const cookie = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("Cookie", `sc_vid=${VID}`).send({});
    assert.equal(cookie.body.data.visitorId, VID);
    assert.equal(visitors.rows.size, 1);
  });

  test("an invalid visitorId is replaced with a new one", async () => {
    const { app } = buildTestApp();
    for (const visitorId of ["short", "<script>", "x".repeat(65), 12345]) {
      const res = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId });
      assert.notEqual(res.body.data.visitorId, visitorId);
      assert.match(res.body.data.visitorId, /^[0-9a-f-]{36}$/);
    }
  });

  test("a logged-in visitor is saved with their email", async () => {
    const { app, users, visitors } = buildTestApp();
    const user = await users.create({ email: "asha@example.com", emailVerified: true });
    const token = signSessionToken(user.id, { secret: TEST_CONFIG.JWT_SECRET, expiresIn: "1h" });
    const res = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("Cookie", `sc_session=${token}`).send({ visitorId: VID });
    assert.equal(res.body.data.signedIn, true);
    assert.equal(visitors.rows.get(VID).email, "asha@example.com");
    assert.equal(visitors.rows.get(VID).userId, user.id);
  });

  test("an invalid session still saves the visitor, without email", async () => {
    const { app, visitors } = buildTestApp();
    const res = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("Cookie", "sc_session=nope").send({ visitorId: VID });
    assert.equal(res.status, 200);
    assert.equal(visitors.rows.get(VID).email, undefined);
  });

  test("browser requests from other websites are refused", async () => {
    const { app, visitors } = buildTestApp();
    const res = await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", "https://evil.example").send({ visitorId: VID });
    assert.equal(res.status, 403);
    assert.equal(visitors.rows.size, 0);
  });
});

describe("login links the visitor to the email", () => {
  test("email login with visitorId in the body", async () => {
    const { app, mailer, visitors } = buildTestApp();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId: VID });
    await request(app).post("/api/auth/email/request-otp").set("Origin", SITE).send({ email: "asha@example.com" }).expect(200);
    const res = await request(app)
      .post("/api/auth/email/verify-otp")
      .set("Origin", SITE)
      .send({ email: "asha@example.com", code: mailer.lastCodeFor("asha@example.com"), visitorId: VID });
    assert.equal(res.status, 200);
    assert.equal(visitors.rows.get(VID).email, "asha@example.com");
  });

  test("Google login with the sc_vid cookie", async () => {
    const { app, visitors } = buildTestApp();
    const res = await request(app).post("/api/auth/google").set("Origin", SITE).set("Cookie", `sc_vid=${VID}`).send({ credential: "token-asha" });
    assert.equal(res.status, 200);
    assert.equal(visitors.rows.get(VID).email, "asha@example.com");
  });

  test("login without a visitorId creates one and sets the cookie", async () => {
    const { app, visitors } = buildTestApp();
    const res = await request(app).post("/api/auth/google").set("Origin", SITE).send({ credential: "token-ravi" });
    const visitorId = visitorCookie(res).split(";")[0].split("=")[1];
    assert.equal(visitors.rows.get(visitorId).email, "ravi@example.com");
  });

  test("a tracking failure never blocks login", async () => {
    const { app, visitors } = buildTestApp();
    visitors.failNext = true;
    const res = await request(app).post("/api/auth/google").set("Origin", SITE).send({ credential: "token-asha", visitorId: VID });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, "asha@example.com");
  });
});

describe("GET /api/admin/users", () => {

  test("returns visitorId, email (null if not logged in) and capsules", async () => {
    const { app } = withAdmin();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "8.8.8.8").send({ visitorId: VID });
    await request(app).post("/api/auth/google").set("Origin", SITE).send({ credential: "token-asha", visitorId: VID });
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId: "anon-visitor-0001" });
    const res = await request(app).get("/api/admin/users").set("Authorization", horaToken());
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.body.data.total, 2);
    const byId = Object.fromEntries(res.body.data.items.map((u) => [u.visitorId, u]));
    assert.deepEqual(Object.keys(byId[VID]).sort(), [
      "capsules", "country", "day", "email", "firstSeenAt", "lastSeenAt", "totalVisits", "visitorFirstSeenAt", "visitorId", "visits",
    ]);
    assert.equal(byId[VID].country, "US");
    assert.equal(byId[VID].visits, 1);
    assert.ok(!Number.isNaN(Date.parse(byId[VID].lastSeenAt)));
    assert.equal(byId["anon-visitor-0001"].country, null);
    // Most recent visitor first.
    assert.equal(res.body.data.items[0].visitorId, "anon-visitor-0001");
    assert.equal(byId[VID].email, "asha@example.com");
    assert.equal(byId["anon-visitor-0001"].email, null);
    assert.deepEqual(byId["anon-visitor-0001"].capsules, []);
  });

  test("search, date check and summary", async () => {
    const { app } = withAdmin();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId: VID });
    await request(app).post("/api/auth/google").set("Origin", SITE).send({ credential: "token-asha", visitorId: VID });
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).send({ visitorId: "anon-visitor-0001" });
    const res = await request(app).get("/api/admin/users?search=asha@").set("Authorization", horaToken());
    assert.equal(res.body.data.total, 1);
    assert.equal(res.body.data.items[0].visitorId, VID);
    assert.deepEqual(res.body.data.summary, { visitors: 2, loggedInVisitors: 1, capsules: 0 });
    assert.equal((await request(app).get("/api/admin/users?from=yesterday").set("Authorization", horaToken())).status, 400);
  });

  test("page and limit", async () => {
    const { app } = withAdmin();
    const res = await request(app).get("/api/admin/users?page=2&limit=500").set("Authorization", `Bearer ${horaToken()}`);
    assert.equal(res.body.data.page, 2);
    assert.equal(res.body.data.limit, 100);
  });

  test("is off (404) without HORA_JWT_SECRET", async () => {
    const { app } = buildTestApp();
    assert.equal((await request(app).get("/api/admin/users").set("Authorization", horaToken())).status, 404);
  });

  test("refuses missing, forged, expired, non-admin and website-session tokens", async () => {
    const { app, users } = withAdmin();
    assert.equal((await request(app).get("/api/admin/users")).status, 401);
    assert.equal((await request(app).get("/api/admin/users").set("Authorization", horaToken({}, "secret"))).status, 401);
    assert.equal((await request(app).get("/api/admin/users").set("Authorization", horaToken({}, HORA_SECRET, { expiresIn: -10 }))).status, 401);
    assert.equal((await request(app).get("/api/admin/users").set("Authorization", jwt.sign({ role: "admin" }, "", { algorithm: "none" }))).status, 401);
    for (const role of ["customer", "supplier", "subadmin", undefined]) {
      assert.equal((await request(app).get("/api/admin/users").set("Authorization", horaToken({ role }))).status, 403, String(role));
    }
    const user = await users.create({ email: "asha@example.com", emailVerified: true });
    const session = signSessionToken(user.id, { secret: TEST_CONFIG.JWT_SECRET, expiresIn: "1h" });
    assert.equal((await request(app).get("/api/admin/users").set("Authorization", `Bearer ${session}`)).status, 401);
  });

  test("the admin panel's website gets CORS", async () => {
    const { app } = withAdmin();
    const res = await request(app).options("/api/admin/users").set("Origin", DASHBOARD).set("Access-Control-Request-Method", "GET").set("Access-Control-Request-Headers", "authorization");
    assert.equal(res.headers["access-control-allow-origin"], DASHBOARD);
  });
});

describe("config", () => {
  test("HORA_JWT_SECRET is optional; ADMIN_ORIGINS is a trimmed list", () => {
    const base = { MONGODB_URI: "mongodb://localhost/test", GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", JWT_SECRET: "a".repeat(40) };
    assert.equal(loadEnv(base).HORA_JWT_SECRET, undefined);
    const env = loadEnv({ ...base, HORA_JWT_SECRET: "abc", ADMIN_ORIGINS: "https://admin.example.com/ , https://b.example.com" });
    assert.equal(env.HORA_JWT_SECRET, "abc");
    assert.deepEqual(env.adminOrigins, ["https://admin.example.com", "https://b.example.com"]);
  });

  test("CORS_ORIGINS ignores spaces and a trailing slash", () => {
    const base = { MONGODB_URI: "mongodb://localhost/test", GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", JWT_SECRET: "a".repeat(40) };
    const env = loadEnv({ ...base, CORS_ORIGINS: " https://thesnapcapsule.com/ , http://localhost:3000 " });
    assert.deepEqual(env.corsOrigins, ["https://thesnapcapsule.com", "http://localhost:3000"]);
  });
});

describe("visitor country and visit dates", () => {
  test("saves the country from X-Forwarded-For and counts visits", async () => {
    const { app, visitors } = buildTestApp();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "8.8.8.8, 10.0.0.1").send({ visitorId: VID });
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "8.8.8.8").send({ visitorId: VID });
    const row = visitors.rows.get(VID);
    assert.equal(row.country, "US");
    assert.equal(row.visits, 1); // two page loads within 30 minutes = one visit
    assert.ok(row.firstSeenAt <= row.lastSeenAt);
  });

  test("an unknown or local address keeps the last known country", async () => {
    const { app, visitors } = buildTestApp();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "49.36.128.1").send({ visitorId: VID });
    assert.equal(visitors.rows.get(VID).country, "IN");
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "127.0.0.1").send({ visitorId: VID });
    assert.equal(visitors.rows.get(VID).country, "IN");
    assert.equal(visitors.rows.get(VID).visits, 1);
  });
});

describe("crawlers are not saved as visitors", () => {
  const CRAWLERS = [
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.204 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "curl/8.5.0",
    "",
  ];
  for (const ua of CRAWLERS) {
    test(`skips ${ua.slice(0, 40) || "(no user agent)"}`, async () => {
      const { app, visitors } = buildTestApp();
      const res = await request(app).post(VISIT).set("User-Agent", ua).set("Origin", SITE).set("X-Forwarded-For", "8.8.8.8").send({ visitorId: VID });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.skipped, true);
      assert.equal(res.body.data.visitorId, null);
      assert.equal(visitors.rows.size, 0);
      assert.equal(res.headers["set-cookie"], undefined);
    });
  }

  test("a normal browser is still saved", async () => {
    const { app, visitors } = buildTestApp();
    await request(app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", "8.8.8.8").send({ visitorId: VID });
    assert.equal(visitors.rows.size, 1);
  });
});

describe("visit log: one row per visitor per IST day", () => {
  // A clock the test moves forward.
  function clockApp(start) {
    let current = new Date(start);
    const built = withAdmin({ now: () => current });
    const visit = (minutes = 0, vid = VID, ip = "49.36.128.1") => {
      current = new Date(current.getTime() + minutes * 60 * 1000);
      return request(built.app).post(VISIT).set("User-Agent", BROWSER).set("Origin", SITE).set("X-Forwarded-For", ip).send({ visitorId: vid });
    };
    const list = (query = "") => request(built.app).get(`/api/admin/users${query}`).set("Authorization", horaToken());
    return { ...built, visit, list };
  }

  test("4 visits on one day (30+ minutes apart) are one row with visits = 4", async () => {
    const { visit, list } = clockApp("2026-12-22T04:00:00Z"); // 09:30 IST
    await visit(0);
    await visit(120); // 2 hours later
    await visit(45);
    await visit(31);
    const { items, total } = (await list()).body.data;
    assert.equal(total, 1);
    assert.equal(items[0].day, "2026-12-22");
    assert.equal(items[0].visits, 4);
    assert.equal(items[0].firstSeenAt, "2026-12-22T04:00:00.000Z");
    assert.equal(items[0].lastSeenAt, "2026-12-22T07:16:00.000Z");
    assert.equal(items[0].country, "IN");
  });

  test("reloading or browsing within 30 minutes is the same visit", async () => {
    const { visit, list } = clockApp("2026-12-22T04:00:00Z");
    await visit(0);
    await visit(5);
    await visit(20);
    await visit(29); // 29 minutes after the last activity
    const item = (await list()).body.data.items[0];
    assert.equal(item.visits, 1);
    assert.equal(item.lastSeenAt, "2026-12-22T04:54:00.000Z");
  });

  test("the next day gets a new row; newest row first; First Seen stays", async () => {
    const { visit, list } = clockApp("2026-12-22T04:00:00Z");
    await visit(0);
    await visit(24 * 60); // next day, same time
    await visit(60);
    const { items, total } = (await list()).body.data;
    assert.equal(total, 2);
    assert.deepEqual(items.map((i) => [i.day, i.visits]), [["2026-12-23", 2], ["2026-12-22", 1]]);
    assert.equal(items[0].visitorFirstSeenAt, "2026-12-22T04:00:00.000Z");
    assert.equal(items[1].visitorFirstSeenAt, "2026-12-22T04:00:00.000Z");
    assert.equal(items[0].totalVisits, 3);
  });

  test("days change at midnight IST, even within 30 minutes", async () => {
    const { visit, list } = clockApp("2026-12-22T18:20:00Z"); // 23:50 IST, 22 Dec
    await visit(0);
    await visit(15); // 00:05 IST, 23 Dec
    const { items } = (await list()).body.data;
    assert.deepEqual(items.map((i) => [i.day, i.visits]), [["2026-12-23", 1], ["2026-12-22", 1]]);
  });

  test("latest activity first across visitors, and from/to filter by IST day", async () => {
    const { visit, list } = clockApp("2026-12-20T05:00:00Z");
    await visit(0, "visitor-a-000001");
    await visit(24 * 60, "visitor-b-000001"); // 21 Dec
    await visit(24 * 60, "visitor-a-000001"); // 22 Dec
    await visit(10, "visitor-c-000001"); // 22 Dec, later
    const all = (await list()).body.data.items.map((i) => `${i.visitorId.slice(8, 9)} ${i.day}`);
    assert.deepEqual(all, ["c 2026-12-22", "a 2026-12-22", "b 2026-12-21", "a 2026-12-20"]);
    const filtered = (await list("?from=2026-12-21&to=2026-12-21")).body.data;
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].visitorId, "visitor-b-000001");
    const fromOnly = (await list("?from=2026-12-22")).body.data;
    assert.equal(fromOnly.total, 2);
  });
});
