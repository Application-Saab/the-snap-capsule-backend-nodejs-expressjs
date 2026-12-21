// Search engine crawlers, link previews, monitoring and scripts are not
// visitors: their requests are not saved (src/routes/track.routes.js).
// Googlebot, for example, crawls from US addresses and runs the website's
// JavaScript with a fresh browser each time, so without this every crawl
// would show up in the admin panel as a new "United States" visitor.
const CRAWLER_UA =
  /bot\b|bot\/|crawl|spider|slurp|google-inspectiontool|googleother|google-read-aloud|mediapartners-google|adsbot|apis-google|feedfetcher|storebot|bingpreview|facebookexternalhit|meta-externalagent|embedly|preview|headlesschrome|phantomjs|lighthouse|chrome-lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|python-requests|python-urllib|aiohttp|httpx|curl\/|wget\/|axios\/|node-fetch|undici|go-http-client|okhttp|java\/|libwww|scrapy|postmanruntime/i;

/** True if the request comes from a crawler or a script, not a person's browser. */
function isCrawler(req) {
  const ua = String((req.headers && req.headers["user-agent"]) || "");
  return ua === "" || CRAWLER_UA.test(ua);
}

module.exports = { isCrawler, CRAWLER_UA };
