const { HttpError } = require("../utils/httpError");

// Fields a client may see. Never expose provider IDs or internal fields.
function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name || null,
    email: user.email || null,
    emailVerified: Boolean(user.emailVerified),
    avatarUrl: user.avatarUrl || null,
    createdAt: user.createdAt || null,
  };
}

/**
 * Finds or creates the user for a verified Google profile.
 *
 *  1. Same Google account signed in before → that user.
 *  2. Otherwise, a user with the same *verified* email exists (e.g. signed up
 *     with email OTP) → link this Google account to them.
 *  3. Otherwise → create a new user.
 */
async function findOrCreateGoogleUser(profile, users, now = new Date()) {
  const byGoogle = await users.findByGoogleId(profile.googleId);
  if (byGoogle) {
    return users.update(byGoogle.id, {
      lastLoginAt: now,
      name: byGoogle.name || profile.name,
      avatarUrl: profile.avatarUrl || byGoogle.avatarUrl,
    });
  }

  const trustedEmail = profile.emailVerified && profile.email ? profile.email : undefined;

  if (trustedEmail) {
    const byEmail = await users.findByEmail(trustedEmail);
    if (byEmail) {
      if (byEmail.googleId && byEmail.googleId !== profile.googleId) {
        // The email belongs to a user already linked to a different Google
        // account. Don't silently re-link; that could hand over the account.
        throw new HttpError(
          409,
          "This email is already linked to a different Google account. Please contact support.",
          "GOOGLE_ACCOUNT_CONFLICT"
        );
      }
      return users.update(byEmail.id, {
        googleId: profile.googleId,
        emailVerified: true,
        lastLoginAt: now,
        name: byEmail.name || profile.name,
        avatarUrl: byEmail.avatarUrl || profile.avatarUrl,
      });
    }
  }

  try {
    return await users.create({
      googleId: profile.googleId,
      email: trustedEmail,
      emailVerified: Boolean(trustedEmail),
      name: profile.name,
      avatarUrl: profile.avatarUrl,
      lastLoginAt: now,
    });
  } catch (err) {
    // Two first-time sign-ins racing each other: the second insert hits the
    // unique index. The other request created the user, so just use it.
    if (err && err.code === 11000) {
      const existing = await users.findByGoogleId(profile.googleId);
      if (existing) return existing;
    }
    throw err;
  }
}

/**
 * Finds or creates the user for an email address that was just proven with a
 * one-time code. Signing in by email reaches the same account as Google
 * sign-in with that email, so users can use either method.
 */
async function findOrCreateEmailUser(email, users, now = new Date()) {
  const existing = await users.findByEmail(email);
  if (existing) {
    return users.update(existing.id, { emailVerified: true, lastLoginAt: now });
  }
  try {
    return await users.create({ email, emailVerified: true, lastLoginAt: now });
  } catch (err) {
    if (err && err.code === 11000) {
      const again = await users.findByEmail(email);
      if (again) return again;
    }
    throw err;
  }
}

/**
 * Finds or creates the user for a verified "Sign in with Apple" profile.
 * Same rules as Google:
 *
 *  1. Same Apple account signed in before → that user.
 *  2. Otherwise, a user with the same *verified* email exists (signed up with
 *     Google or an email code) → link this Apple account to them. A private
 *     relay address (…@privaterelay.appleid.com) only matches a user who used
 *     that same relay address before.
 *  3. Otherwise → create a new user.
 *
 * Apple sends the user's name only on their very first sign-in, from the
 * browser (not inside the token); `name` is that value, if any.
 */
async function findOrCreateAppleUser(profile, users, now = new Date()) {
  const byApple = await users.findByAppleId(profile.appleId);
  if (byApple) {
    return users.update(byApple.id, {
      lastLoginAt: now,
      name: byApple.name || profile.name,
      // The user may have changed which email Apple shares; keep it current.
      ...(profile.emailVerified && profile.email && !byApple.email ? { email: profile.email, emailVerified: true } : {}),
    });
  }

  const trustedEmail = profile.emailVerified && profile.email ? profile.email : undefined;

  if (trustedEmail) {
    const byEmail = await users.findByEmail(trustedEmail);
    if (byEmail) {
      if (byEmail.appleId && byEmail.appleId !== profile.appleId) {
        throw new HttpError(
          409,
          "This email is already linked to a different Apple account. Please contact support.",
          "APPLE_ACCOUNT_CONFLICT"
        );
      }
      return users.update(byEmail.id, {
        appleId: profile.appleId,
        emailVerified: true,
        lastLoginAt: now,
        name: byEmail.name || profile.name,
      });
    }
  }

  try {
    return await users.create({
      appleId: profile.appleId,
      email: trustedEmail,
      emailVerified: Boolean(trustedEmail),
      name: profile.name,
      lastLoginAt: now,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await users.findByAppleId(profile.appleId);
      if (existing) return existing;
    }
    throw err;
  }
}

module.exports = { findOrCreateGoogleUser, findOrCreateAppleUser, findOrCreateEmailUser, toPublicUser };
