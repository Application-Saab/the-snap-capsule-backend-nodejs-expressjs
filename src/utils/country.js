const geoip = require("geoip-country");

// The visitor's country ("IN", "US"…) from their IP address, for the admin
// panel. Looked up in an offline list (geoip-country, MaxMind GeoLite2 data;
// refresh with `npm update geoip-country` every month or two): no outside
// service is called and the IP address itself is never stored.
//
// On the live server nginx sends /api/* here with the visitor's IP first in
// X-Forwarded-For (the same way the website finds the country).
function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const first = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "";
  return (first || (req.socket && req.socket.remoteAddress) || "").replace(/^::ffff:/, "");
}

/** ISO country code for the request, or null (unknown, private or local address). */
function countryFromRequest(req) {
  try {
    const found = geoip.lookup(clientIp(req));
    return found && /^[A-Z]{2}$/.test(found.country) ? found.country : null;
  } catch {
    return null;
  }
}

module.exports = { countryFromRequest };
