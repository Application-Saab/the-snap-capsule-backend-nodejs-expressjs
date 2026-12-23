const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { buildTestApp, TEST_CONFIG } = require("./helpers");
const { signSessionToken } = require("../src/utils/sessionToken");

// Checks that don't need MongoDB. Saving the folder needs a real database.
const URL = "/api/internal/create-event-capsule";

async function signedIn() {
  const { app, users } = buildTestApp();
  const user = await users.create({ email: "rahul@example.com", emailVerified: true });
  const token = signSessionToken(user.id, { secret: TEST_CONFIG.JWT_SECRET, expiresIn: "1h" });
  return { app, auth: { Authorization: `Bearer ${token}` } };
}

describe("POST /api/internal/create-event-capsule", () => {
  test("works without signing in, but needs the browser's visitor ID", async () => {
    const { app } = buildTestApp();
    const res = await request(app).post(URL).send({ eventName: "Rahul's Wedding", eventDate: "2026-12-05" });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, true);
    assert.match(res.body.message, /identify this browser/);
  });

  test("rejects an invalid visitor ID when not signed in", async () => {
    const { app } = buildTestApp();
    const res = await request(app).post(URL).send({ eventName: "Rahul's Wedding", eventDate: "2026-12-05", visitorId: "../bad id" });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /identify this browser/);
  });

  test("not signed in: a customerId that isn't this browser's is refused", async () => {
    const { app } = buildTestApp();
    const res = await request(app)
      .post(URL)
      .send({ eventName: "Rahul's Wedding", eventDate: "2026-12-05", visitorId: "11111111-2222-4333-8444-555555555555", customerId: "someone-else" });
    assert.equal(res.status, 403);
  });

  test("not signed in: a request from another website is refused", async () => {
    const { app } = buildTestApp();
    const res = await request(app)
      .post(URL)
      .set("Origin", "https://evil.example")
      .send({ eventName: "Rahul's Wedding", eventDate: "2026-12-05", visitorId: "11111111-2222-4333-8444-555555555555" });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "FORBIDDEN_ORIGIN");
  });

  test("not signed in: still validates the event name and date", async () => {
    const { app } = buildTestApp();
    const visitorId = "11111111-2222-4333-8444-555555555555";
    const badName = await request(app).post(URL).send({ eventName: "A", eventDate: "2026-12-05", visitorId });
    assert.equal(badName.status, 400);
    const badDate = await request(app).post(URL).send({ eventName: "Rahul's Wedding", eventDate: "2026-02-31", visitorId });
    assert.equal(badDate.status, 400);
    assert.match(badDate.body.message, /event date/);
  });

  test("rejects a missing or too-short event name", async () => {
    const { app, auth } = await signedIn();
    for (const eventName of [undefined, "", " ", "A", "x".repeat(81)]) {
      const res = await request(app).post(URL).set(auth).send({ eventName, eventDate: "2026-12-05" });
      assert.equal(res.status, 400, String(eventName));
      assert.equal(res.body.error, true);
      assert.equal(res.body.data, null);
    }
  });

  test("rejects a customerId that isn't the signed-in user", async () => {
    const { app, auth } = await signedIn();
    const res = await request(app).post(URL).set(auth).send({ eventName: "Rahul's Wedding", eventDate: "2026-12-05", customerId: "someone-else" });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, true);
  });

  test("getting a capsule needs the owner: no sign-in and no visitor ID gives 404", async () => {
    const { app } = buildTestApp();
    const res = await request(app).get("/api/internal/event-capsule/abc");
    assert.equal(res.status, 404);
    assert.equal(res.body.error, true);
  });

  test("getting a capsule with an invalid gallery id gives 404, not an error", async () => {
    const { app } = buildTestApp();
    const res = await request(app).get("/api/internal/event-capsule/not-an-id").set("X-Visitor-Id", "11111111-2222-4333-8444-555555555555");
    assert.equal(res.status, 404);
  });

  test("rejects a missing or invalid event date", async () => {
    const { app, auth } = await signedIn();
    for (const eventDate of [undefined, "", "05-12-2026", "2026-13-40", "2026-02-31", "tomorrow"]) {
      const res = await request(app).post(URL).set(auth).send({ eventName: "Rahul's Wedding", eventDate });
      assert.equal(res.status, 400, String(eventDate));
      assert.match(res.body.message, /event date/);
    }
  });
});
