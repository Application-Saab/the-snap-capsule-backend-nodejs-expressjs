// Event Capsule routes, following the Hora backend (Hora-backend-api:
// createEventCapsuleFolder in routes/order.js, and routes/weblink.js mounted
// at /api/internal). In Hora the folder is created after an Event Capsule
// order; in Snap Capsule the visitor creates it from the "Let's Create Your
// Capsule" screen. Signing in is optional.
//
// Who owns a capsule (folder.customerId):
//   - a signed-in user: their user id;
//   - anyone else: "visitor_<visitorId>", the random ID of their browser
//     (sc_vid cookie, sent as body visitorId, X-Visitor-Id or the cookie).
// The same two identities can open it again (GET .../event-capsule/:id).
const express = require("express");
const mongoose = require("mongoose");
const FolderModel = require("../models/folder");
const capsuleGenerateShortCode = require("../utils/capsuleGenerateShortCode");
const capsuleUtils = require("../utils/capsule");
const { visitorIdFrom } = require("../utils/visitor");

const sendResponse = (res, status, error, message, data = null) =>
  res.status(status).json({ error, status, message, data });

// A capsule made without signing in is owned by the browser's visitor ID.
const ANONYMOUS_PREFIX = "visitor_";
const anonymousOwnerId = (visitorId) => `${ANONYMOUS_PREFIX}${visitorId}`;
// One browser can't fill the database with capsules.
const MAX_ANONYMOUS_CAPSULES = 50;

function createWeblinkRouter({ config }) {
  const router = express.Router();

  const toCapsule = (folder, eventName) => capsuleUtils.toCapsule(config, folder, eventName);
  const { eventNameOf } = capsuleUtils;

  // Create Event Capsule folder: { eventName, eventDate: "YYYY-MM-DD", customerId?, visitorId? }
  // Signed in (req.user): the customer is that user, and a body customerId
  // must match. Not signed in: the customer is this browser's visitor ID,
  // which must be sent (body visitorId, X-Visitor-Id header or sc_vid cookie).
  router.post("/create-event-capsule", async (req, res, next) => {
    try {
      const eventName = typeof req.body?.eventName === "string" ? req.body.eventName.trim() : "";
      const eventDate = typeof req.body?.eventDate === "string" ? req.body.eventDate : "";

      if (eventName.length < 2 || eventName.length > 80) {
        return sendResponse(res, 400, true, "Please enter an event name (2–80 characters).");
      }
      const parsedDate = new Date(`${eventDate}T00:00:00Z`);
      // Also rejects impossible dates like 2026-02-31 (JS would turn it into 3 March).
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(eventDate) ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== eventDate
      ) {
        return sendResponse(res, 400, true, "Please choose a valid event date (YYYY-MM-DD).");
      }

      // Browser that created it (body visitorId, X-Visitor-Id or sc_vid cookie), for the admin panel.
      const visitorId = visitorIdFrom(req) || undefined;
      const signedInUser = req.user || null;
      if (!signedInUser && !visitorId) {
        return sendResponse(res, 400, true, "We couldn't identify this browser. Please reload the page and try again.");
      }
      const customerId = signedInUser ? String(signedInUser.id) : anonymousOwnerId(visitorId);
      if (req.body?.customerId !== undefined && String(req.body.customerId) !== customerId) {
        return sendResponse(res, 403, true, "customerId doesn't match the signed-in user");
      }
      // Hora: `${orderId}_${customerId}_${phoneNo}`. Snap Capsule:
      // `${eventName}_${customerId}_${eventDate}` (e.g. "Rahul's Wedding_<id>_2026-12-05").
      const folderName = `${eventName}_${customerId}_${eventDate}`;

      const existingFolder = await FolderModel.findOne({ folderName, customerId });
      if (existingFolder) {
        console.log(`Event Capsule folder already exists for ${customerId}: ${existingFolder._id}`);
        return sendResponse(res, 200, false, "Event capsule already exists", toCapsule(existingFolder, eventName));
      }

      if (!signedInUser && (await FolderModel.countDocuments({ customerId })) >= MAX_ANONYMOUS_CAPSULES) {
        return sendResponse(res, 429, true, "Too many capsules from this browser. Please sign in to create more.");
      }

      const shortCode = await capsuleGenerateShortCode();

      const folder = new FolderModel({
        folderName,
        customerId,
        status: "processing",
        shortCode,
        eventDate: parsedDate,
        visitorId,
      });

      await folder.save();

      console.log(`Event Capsule folder created for ${customerId}: ${folder._id}`);

      return sendResponse(res, 201, false, "Event capsule created successfully", toCapsule(folder, eventName));
    } catch (error) {
      console.error("Failed to create Event Capsule folder:", error);
      next(error);
    }
  });

  // Get an Event Capsule by its galleryId (the folder _id in the webLink).
  // Only the capsule's owner can open it for now: the signed-in user, or the
  // browser (visitor ID) that created it without signing in.
  router.get("/event-capsule/:galleryId", async (req, res, next) => {
    try {
      const visitorId = visitorIdFrom(req);
      const owners = [];
      if (req.user) owners.push(String(req.user.id));
      if (visitorId) owners.push(anonymousOwnerId(visitorId));
      const galleryId = String(req.params.galleryId);
      const folder = owners.length && mongoose.isValidObjectId(galleryId) ? await FolderModel.findById(galleryId) : null;
      if (!folder || !owners.includes(folder.customerId)) {
        return sendResponse(res, 404, true, "Event capsule not found");
      }
      return sendResponse(res, 200, false, "Event capsule found", {
        ...toCapsule(folder, eventNameOf(folder)),
        subFolders: folder.subFolders || [],
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createWeblinkRouter };
