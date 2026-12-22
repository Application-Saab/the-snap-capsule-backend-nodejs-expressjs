const express = require("express");
const { istDay } = require("../utils/visitDay");

const sendResponse = (res, status, error, message, data = null) =>
  res.status(status).json({ error, status, message, data });

// Admin panel API (read-only). Mounted behind requireAdmin (the admin
// panel's login token in the Authorization header).
function createAdminRouter({ visitors, now = () => new Date() }) {
  const router = express.Router();

  // from / to: an IST day ("2026-11-24"); a date-time is turned into its IST day.
  const parseDay = (value) => {
    if (typeof value !== "string" || !value) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()) ? null : value;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : istDay(date);
  };

  // GET /api/admin/users?page=1&limit=20&search=&from=&to=
  // The visit log: one row per visitor per day (Indian Standard Time),
  // latest activity first. A visitor back on the same day updates that
  // day's row; the next day gets a new row.
  //   { visitorId, email (null if never logged in), day ("2026-12-22"),
  //     country ("IN", "US"… or null), visits (that day; a new visit after
  //     30 minutes without activity), firstSeenAt / lastSeenAt (first and
  //     latest visit that day), visitorFirstSeenAt (first time this visitor
  //     came), totalVisits (all days),
  //     capsules: [{ folderId, folderName, eventName, eventDate, shortCode, status, webLink, createdAt }] }
  // search: email, visitor ID, event name or short code.
  // from / to: IST days to show (both included).
  // summary: totals for the cards at the top of the admin page (whole site, not filtered).
  router.get("/users", async (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 120) : "";
    const fromDay = parseDay(req.query.from);
    const toDay = parseDay(req.query.to);
    if (fromDay === null || toDay === null) return sendResponse(res, 400, true, "from/to must be dates like 2026-11-24");

    const [list, summary] = await Promise.all([
      visitors.listUsers({ page, limit, search, fromDay, toDay }),
      visitors.summary({ now: now() }),
    ]);
    res.set("Cache-Control", "no-store");
    return sendResponse(res, 200, false, "Users", { ...list, summary });
  });

  return router;
}

module.exports = { createAdminRouter };
