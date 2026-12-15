const { z } = require("zod");

// Empty values in .env (e.g. `SMTP_HOST=`) count as "not set".
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

// All configuration comes from environment variables (.env locally, the
// hosting provider's settings in production). See .env.example.
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(5000),
  MONGODB_URI: z.string({ error: "MONGODB_URI is required" }).min(1, "MONGODB_URI is required"),

  // OAuth client ID from Google Cloud → Google Auth Platform → Clients.
  // Only the client ID is needed to verify Google sign-in tokens; the client
  // secret is not used by this flow.
  GOOGLE_CLIENT_ID: z
    .string({ error: "GOOGLE_CLIENT_ID is required" })
    .min(1, "GOOGLE_CLIENT_ID is required")
    .refine((v) => v.endsWith(".apps.googleusercontent.com"), {
      message: "GOOGLE_CLIENT_ID should end with .apps.googleusercontent.com",
    }),

  // "Sign in with Apple": the Services ID from Apple Developer → Certificates,
  // Identifiers & Profiles → Identifiers → Services IDs (e.g.
  // com.thesnapcapsule.web). Only the ID is needed, no private key.
  // Empty = Apple sign-in off (POST /api/auth/apple answers 503).
  APPLE_CLIENT_ID: optionalString,

  // Long random string used to sign session tokens. Generate one with:
  //   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
  JWT_SECRET: z.string({ error: "JWT_SECRET is required" }).min(32, "JWT_SECRET must be at least 32 characters"),
  JWT_EXPIRES_IN: z.string().default("7d"),

  // Comma-separated list of browser origins allowed to call this API.
  CORS_ORIGINS: z.string().default("http://localhost:3000"),

  // Website address used to build capsule weblinks
  // (<WEB_APP_URL>/weblink-gallery?galleryId=<folder _id>).
  WEB_APP_URL: z.string().url().default("https://thesnapcapsule.com"),

  // Number of reverse proxies in front of the app (e.g. 1 on Render/Railway/
  // Heroku-style hosts) so rate limiting sees the real client IP.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  // Email one-time codes
  OTP_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),

  // Outgoing email (SMTP). Works with any provider: Google Workspace, Resend,
  // Brevo, SendGrid, Amazon SES… Required in production. In development, if
  // SMTP_HOST is empty, codes are printed to the console instead.
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: z.string().default("Snap Capsule <support@thesnapcapsule.com>"),

  // Admin dashboard (/api/admin/*). The team logs in on the admin panel
  // (Hora's /api/admin/admin_signin); the panel sends that token here.
  // HORA_JWT_SECRET is the secret Hora signs those tokens with, so this
  // server can check them. Empty = dashboard API off.
  HORA_JWT_SECRET: optionalString,
  // Websites the admin panel runs on, comma-separated
  // (e.g. https://admin.horaservices.com). Lets their browser call /api/admin.
  ADMIN_ORIGINS: z.string().default(""),
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === "production" && !env.SMTP_HOST) {
    ctx.addIssue({ code: "custom", path: ["SMTP_HOST"], message: "SMTP_HOST is required in production to send login codes" });
  }
});

const list = (value) =>
  String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  const env = result.data;
  return {
    ...env,
    corsOrigins: list(env.CORS_ORIGINS).map((origin) => origin.replace(/\/+$/, "")),
    adminOrigins: list(env.ADMIN_ORIGINS).map((origin) => origin.replace(/\/+$/, "")),
  };
}

module.exports = { loadEnv };
