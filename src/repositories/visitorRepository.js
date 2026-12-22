const Visitor = require("../models/Visitor");
const VisitorDay = require("../models/VisitorDay");
const { istDay, isNewVisit } = require("../utils/visitDay");
const FolderModel = require("../models/folder");
const { toCapsule } = require("../utils/capsule");

// Visitor storage, plus the one read query behind the admin panel's
// Snap Capsule page. Tests swap in an in-memory version.

// Snap Capsule folders never have an orderId (Hora's always do), so this
// keeps Hora folders out if both apps share a database.
const SNAP_CAPSULE_FOLDERS = { orderId: { $exists: false } };
const DAY_MS = 24 * 60 * 60 * 1000;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Visitors matching `search` (email, visitor ID, or one of their capsules'
// event name / short code).
async function visitorFilter({ search }) {
  const filter = {};
  if (search) {
    const folders = await FolderModel.find(
      {
        ...SNAP_CAPSULE_FOLDERS,
        $or: [{ folderName: { $regex: escapeRegex(search), $options: "i" } }, { shortCode: search }],
      },
      { visitorId: 1, customerId: 1 }
    ).lean();
    filter.$or = [
      { visitorId: search },
      { email: { $regex: escapeRegex(search.toLowerCase()) } },
      ...(folders.length
        ? [
            { visitorId: { $in: folders.map((f) => f.visitorId).filter(Boolean) } },
            { userId: { $in: folders.map((f) => f.customerId).filter(Boolean) } },
          ]
        : []),
    ];
  }
  return filter;
}

function createMongoVisitorRepository({ config }) {
  return {
    /**
     * Creates or updates a visitor; links the user when there is one.
     * country: from the request's IP (kept from the last visit if unknown).
     * visit: true for a website visit (counted), false for a login.
     */
    async saveVisitor({ visitorId, user, now, country = null, visit = false }) {
      const update = {
        $setOnInsert: { visitorId, firstSeenAt: now },
        $set: {
          lastSeenAt: now,
          ...(country ? { country } : {}),
          ...(user ? { userId: user.id, ...(user.email ? { email: user.email } : {}) } : {}),
        },
      };
      // The previous activity time decides whether this is a new visit.
      const before = await upsertRetry(Visitor, { visitorId }, update, { projection: { lastSeenAt: 1 } });
      if (!visit) return;
      const newVisit = isNewVisit(before && before.lastSeenAt, now);
      if (newVisit) await Visitor.updateOne({ visitorId }, { $inc: { visits: 1 } });

      // Today's row in the visit log.
      const day = istDay(now);
      await upsertRetry(
        VisitorDay,
        { visitorId, day },
        {
          $setOnInsert: { visitorId, day, firstVisitAt: now },
          $set: { lastVisitAt: now, ...(country ? { country } : {}) },
          $inc: { visits: newVisit ? 1 : 0 },
        }
      );
      // A row created without a new visit (visitor from before the log
      // existed, active earlier today): it still counts as one visit.
      if (!newVisit) await VisitorDay.updateOne({ visitorId, day, visits: { $lt: 1 } }, { $set: { visits: 1 } });
    },

    /**
     * The visit log for the admin panel: one row per visitor per day (IST),
     * latest activity first. fromDay / toDay: "2026-12-01" (IST days,
     * both included). Each row carries the visitor's email and capsules
     * (created from this browser, plus all of the account's if logged in).
     */
    async listUsers({ page, limit, search = "", fromDay, toDay }) {
      const filter = {};
      if (fromDay || toDay) {
        filter.day = {};
        if (fromDay) filter.day.$gte = fromDay;
        if (toDay) filter.day.$lte = toDay;
      }
      if (search) {
        const ids = await Visitor.distinct("visitorId", await visitorFilter({ search }));
        filter.visitorId = { $in: ids };
      }
      const [total, days] = await Promise.all([
        VisitorDay.countDocuments(filter),
        VisitorDay.find(filter).sort({ lastVisitAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      ]);
      const visitorIds = [...new Set(days.map((d) => d.visitorId))];
      const visitorRows = visitorIds.length ? await Visitor.find({ visitorId: { $in: visitorIds } }).lean() : [];
      const byId = new Map(visitorRows.map((v) => [v.visitorId, v]));
      const userIds = [...new Set(visitorRows.map((v) => v.userId).filter(Boolean))];
      const folders = days.length
        ? await FolderModel.find({
            ...SNAP_CAPSULE_FOLDERS,
            $or: [{ visitorId: { $in: visitorIds } }, ...(userIds.length ? [{ customerId: { $in: userIds } }] : [])],
          })
            .sort({ createdAt: -1 })
            .lean()
        : [];
      const items = days.map((row) => {
        const visitor = byId.get(row.visitorId) || { visitorId: row.visitorId };
        return {
          visitorId: row.visitorId,
          email: visitor.email || null,
          day: row.day,
          country: row.country || visitor.country || null,
          visits: row.visits || 1,
          firstSeenAt: row.firstVisitAt, // first visit that day
          lastSeenAt: row.lastVisitAt, // latest visit that day
          visitorFirstSeenAt: visitor.firstSeenAt || null, // first time this visitor came
          totalVisits: visitor.visits || 0,
          capsules: folders
            .filter((f) => f.visitorId === row.visitorId || (visitor.userId && f.customerId === visitor.userId))
            .map((f) => ({ ...toCapsule(config, f), createdAt: f.createdAt })),
        };
      });
      return { items, total, page, limit };
    },

    /** Totals for the admin page's summary cards. */
    async summary({ now }) {
      const since = new Date(now.getTime() - DAY_MS);
      const [visitors, newVisitors24h, loggedInVisitors, activeVisitors24h, capsules, capsules24h] = await Promise.all([
        Visitor.countDocuments({}),
        Visitor.countDocuments({ firstSeenAt: { $gte: since } }),
        Visitor.countDocuments({ email: { $exists: true } }),
        Visitor.countDocuments({ lastSeenAt: { $gte: since } }),
        FolderModel.countDocuments(SNAP_CAPSULE_FOLDERS),
        FolderModel.countDocuments({ ...SNAP_CAPSULE_FOLDERS, createdAt: { $gte: since } }),
      ]);
      return { visitors, newVisitors24h, loggedInVisitors, activeVisitors24h, capsules, capsules24h };
    },
  };
}

// Upsert; if two first requests race on the unique key, update the row the
// other one created. Returns the document as it was before (or null).
async function upsertRetry(Model, filter, update, options = {}) {
  try {
    return await Model.findOneAndUpdate(filter, update, { upsert: true, new: false, lean: true, ...options });
  } catch (error) {
    if (!error || error.code !== 11000) throw error;
    return Model.findOneAndUpdate(filter, update, { new: false, lean: true, ...options });
  }
}

// Visitors from before the visit log existed get one row, dated their last
// visit (their earlier days weren't stored). Safe to run again: visitors
// that already have a row are skipped. Runs at server start.
async function backfillVisitorDays() {
  const logged = new Set(await VisitorDay.distinct("visitorId"));
  const missing = (await Visitor.find({}, { visitorId: 1, firstSeenAt: 1, lastSeenAt: 1, country: 1, visits: 1 }).lean()).filter(
    (v) => v.lastSeenAt && !logged.has(v.visitorId)
  );
  if (!missing.length) return 0;
  const rows = missing.map((v) => {
    const day = istDay(v.lastSeenAt);
    const sameDay = v.firstSeenAt && istDay(v.firstSeenAt) === day;
    return {
      visitorId: v.visitorId,
      day,
      firstVisitAt: sameDay ? v.firstSeenAt : v.lastSeenAt,
      lastVisitAt: v.lastSeenAt,
      visits: sameDay ? Math.max(1, v.visits || 0) : 1,
      ...(v.country ? { country: v.country } : {}),
    };
  });
  try {
    await VisitorDay.insertMany(rows, { ordered: false });
  } catch (error) {
    if (!error || error.code !== 11000) throw error; // rows created meanwhile: fine
  }
  return rows.length;
}

module.exports = { createMongoVisitorRepository, backfillVisitorDays };
