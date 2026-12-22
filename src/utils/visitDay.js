// Rules for the admin panel's visit log (one row per visitor per day):
// - Days are Indian Standard Time (UTC+05:30, no daylight saving): a new
//   row starts at midnight IST.
// - A visit is a new one after 30 minutes without activity (like Google
//   Analytics sessions). Reloading or opening more pages within 30 minutes
//   is the same visit. The first activity of a new day is always a new visit.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const VISIT_GAP_MS = 30 * 60 * 1000;

/** "2026-12-22": the IST calendar day of a date. */
function istDay(date) {
  return new Date(new Date(date).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** True if activity at `now` starts a new visit, given the previous activity time. */
function isNewVisit(previousAt, now) {
  if (!previousAt) return true;
  const prev = new Date(previousAt);
  return now.getTime() - prev.getTime() >= VISIT_GAP_MS || istDay(prev) !== istDay(now);
}

module.exports = { istDay, isNewVisit, IST_OFFSET_MS, VISIT_GAP_MS };
