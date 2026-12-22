const mongoose = require("mongoose");

// The admin panel's visit log: one row per visitor per day (IST).
// The same visitor coming back on the same day updates the row; the next
// day gets a new row (src/utils/visitDay.js has the rules).
const visitorDaySchema = new mongoose.Schema(
  {
    visitorId: { type: String, required: true },
    day: { type: String, required: true }, // "2026-12-22", Indian Standard Time
    firstVisitAt: { type: Date, required: true }, // first activity that day
    lastVisitAt: { type: Date, required: true, index: true }, // latest activity that day
    // Visits that day (30 minutes apart). No default: it's set with $inc,
    // and a default would clash with that when the row is created.
    visits: { type: Number },
    country: { type: String, uppercase: true, trim: true, maxlength: 2 }, // latest that day
  },
  { timestamps: true }
);

visitorDaySchema.index({ visitorId: 1, day: 1 }, { unique: true });
visitorDaySchema.index({ day: 1, lastVisitAt: -1 });

module.exports = mongoose.models.VisitorDay || mongoose.model("VisitorDay", visitorDaySchema);
