const { verifySessionToken } = require("../utils/sessionToken");
const { HttpError } = require("../utils/httpError");
const { SESSION_COOKIE, readCookie } = require("../utils/sessionCookie");
const { requestOrigin, isAllowedOrigin, logRefused, SAFE_METHODS } = require("./originCheck");

// Protects a route and puts the signed-in user on req.user. The session
// token is read from `Authorization: Bearer <token>` (servers, apps,
// Postman) or from the httpOnly session cookie (the website in a browser).
//
// A cookie is sent by the browser automatically, so a request that changes
// something and is signed in by cookie must also show it comes from one of
// our own sites (Origin/Referer in CORS_ORIGINS); otherwise another website
// could submit a form on the visitor's behalf.
function createRequireAuth({ config, users }) {
  return async function requireAuth(req, res, next) {
    const header = req.get("authorization") || "";
    const [scheme, bearer] = header.split(" ");
    const fromHeader = scheme === "Bearer" && bearer ? bearer : "";
    const token = fromHeader || readCookie(req, SESSION_COOKIE);
    if (!token) {
      return next(new HttpError(401, "Please sign in to continue.", "UNAUTHENTICATED"));
    }

    if (!fromHeader && !SAFE_METHODS.has(req.method) && !isAllowedOrigin(config, requestOrigin(req))) {
      logRefused(config, requestOrigin(req), req);
      return next(new HttpError(403, "This request isn't allowed from this website.", "FORBIDDEN_ORIGIN"));
    }

    let userId;
    try {
      userId = verifySessionToken(token, { secret: config.JWT_SECRET });
    } catch {
      return next(new HttpError(401, "Your session has expired. Please sign in again.", "UNAUTHENTICATED"));
    }

    const user = await users.findById(userId);
    if (!user) {
      return next(new HttpError(401, "Please sign in to continue.", "UNAUTHENTICATED"));
    }
    req.user = user;
    req.authVia = fromHeader ? "bearer" : "cookie";
    return next();
  };
}

/**
 * The signed-in user for a request, or null (no token, expired, unknown
 * user). For routes that work signed in or not, like visitor tracking.
 */
async function resolveSessionUser(req, { config, users }) {
  const header = req.get("authorization") || "";
  const [scheme, bearer] = header.split(" ");
  const token = (scheme === "Bearer" && bearer) || readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  try {
    return await users.findById(verifySessionToken(token, { secret: config.JWT_SECRET }));
  } catch {
    return null;
  }
}

/**
 * Like createRequireAuth, but a visitor who isn't signed in may continue:
 * req.user is then null. Used for Event Capsules, which can be created and
 * opened without an account (the browser's visitor ID is the owner).
 *
 * A valid session still puts the user on req.user, and a request signed in by
 * cookie that changes something must still come from one of our own sites.
 * A missing, expired or unknown session is treated as "not signed in".
 */
function createOptionalAuth({ config, users }) {
  return async function optionalAuth(req, res, next) {
    const header = req.get("authorization") || "";
    const [scheme, bearer] = header.split(" ");
    const fromHeader = scheme === "Bearer" && bearer ? bearer : "";
    const token = fromHeader || readCookie(req, SESSION_COOKIE);
    req.user = null;
    if (!token) return next();

    let user = null;
    try {
      user = await users.findById(verifySessionToken(token, { secret: config.JWT_SECRET }));
    } catch {
      user = null;
    }
    if (!user) return next();

    if (!fromHeader && !SAFE_METHODS.has(req.method) && !isAllowedOrigin(config, requestOrigin(req))) {
      logRefused(config, requestOrigin(req), req);
      return next(new HttpError(403, "This request isn't allowed from this website.", "FORBIDDEN_ORIGIN"));
    }
    req.user = user;
    req.authVia = fromHeader ? "bearer" : "cookie";
    return next();
  };
}

module.exports = { createRequireAuth, createOptionalAuth, resolveSessionUser };
