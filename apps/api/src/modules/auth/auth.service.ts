import { Prisma, type TokenType, type User } from "@prisma/client";
import type { Request } from "express";
import { LIMITS } from "@linkhub/shared";
import { env } from "../../config/env";
import { audit } from "../../lib/audit";
import { prisma } from "../../lib/db";
import { meDto, type MeDto } from "../../lib/dto";
import { DEFAULT_APPEARANCE } from "@linkhub/shared";
import { fail } from "../../lib/errors";
import {
  verifyGoogleCredential,
  type GoogleIdentity,
} from "../../lib/google";
import {
  sendAccountRestoreEmail,
  sendEmailChangeVerification,
  sendEmailChangedNotice,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from "../../lib/mailer";
import { enqueueMail } from "../../lib/mail-queue";
import { dummyVerify, hashPassword, verifyPassword } from "../../lib/password";
import { revalidateProfile } from "../../lib/revalidate";
import { isReservedUsername } from "../../lib/validation";
import { randomToken, sha256 } from "../../lib/crypto";
import { getConnectedProviders } from "../account/account.service";
import type {
  GoogleSignupInput,
  LoginInput,
  SignupInput,
} from "./auth.schema";

const GENERIC_REGISTER_RESPONSE = {
  message: "Check your inbox for a verification link.",
};
const GENERIC_RESET_RESPONSE = {
  message: "If that address belongs to an account, a reset link is on its way.",
};
const GENERIC_EMAIL_CHANGE_RESPONSE = {
  message: "If that address is available, a verification link is on its way.",
};

function tokenTtl(type: TokenType): number {
  switch (type) {
    case "email_verification":
    case "email_change":
      return env.EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000;
    case "password_reset":
      return env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000;
    case "account_restore":
      return env.ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;
  }
}

async function issueToken(
  tx: Prisma.TransactionClient,
  userId: string,
  type: TokenType,
): Promise<string> {
  const raw = randomToken(32);
  const tokenHash = sha256(raw);
  await tx.verificationToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: new Date() },
  });
  await tx.verificationToken.create({
    data: {
      userId,
      type,
      tokenHash,
      expiresAt: new Date(Date.now() + tokenTtl(type)),
    },
  });
  return raw;
}

/**
 * Equalize the database work for branches that intentionally return early
 * (unknown reset addresses, duplicate registrations, unavailable email
 * changes) so response timing does not reveal whether an account exists.
 */
async function dummyTokenWork(): Promise<void> {
  await prisma.verificationToken.deleteMany({
    where: { tokenHash: sha256(randomToken(32)), usedAt: null },
  });
}

async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
}

async function consumeToken(tx: Prisma.TransactionClient, raw: string, type: TokenType) {
  const tokenHash = sha256(raw);
  const token = await tx.verificationToken.findUnique({ where: { tokenHash } });
  if (!token || token.type !== type) throw fail.tokenInvalid();
  if (token.usedAt) throw fail.tokenInvalid();
  if (token.expiresAt.getTime() <= Date.now()) throw fail.tokenExpired();

  // Use the same lock order as token issuance and account updates. The
  // conditional write also checks for revocation while waiting for the lock.
  await lockUser(tx, token.userId);
  const consumed = await tx.verificationToken.updateMany({
    where: {
      id: token.id,
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: { usedAt: new Date() },
  });

  if (consumed.count !== 1) throw fail.tokenInvalid();
  return token;
}

function isUniqueError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

export async function register(input: SignupInput) {
  const email = input.email.trim().toLowerCase();
  const username = input.username.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);

  if (isReservedUsername(username)) throw fail.usernameReserved();

  const usernameOwner = await prisma.profile.findUnique({ where: { username } });
  if (usernameOwner) throw fail.usernameTaken();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await dummyTokenWork();
    return GENERIC_REGISTER_RESPONSE;
  }

  let created: { rawToken: string; userId: string };
  try {
    created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          passwordHash,
          status: "pending_verification",
        },
      });
      await tx.profile.create({
        data: {
          userId: user.id,
          username,
          displayName: input.displayName.trim(),
          theme: DEFAULT_APPEARANCE as unknown as Prisma.InputJsonValue,
          socials: {},
          isPublished: false,
        },
      });
      return {
        rawToken: await issueToken(tx, user.id, "email_verification"),
        userId: user.id,
      };
    });
  } catch (error) {
    if (isUniqueError(error)) {
      const target = String(error.meta?.target ?? "");
      if (target.includes("username")) throw fail.usernameTaken();
      return GENERIC_REGISTER_RESPONSE;
    }
    throw error;
  }

  enqueueMail(() => sendVerificationEmail(email, created.rawToken));
  audit({ action: "account.registered", targetUserId: created.userId });

  return GENERIC_REGISTER_RESPONSE;
}

export async function login(input: LoginInput): Promise<User> {
  const email = input.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });

  if (!user || !user.passwordHash) {
    await dummyVerify(input.password);
    throw fail.invalidCredentials();
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) throw fail.invalidCredentials();

  if (user.status === "deleted" || user.deletedAt) {
    throw fail.invalidCredentials();
  }
  if (user.status === "suspended") {
    throw fail.suspended();
  }

  return user;
}

function googleDisplayName(identity: GoogleIdentity): string {
  const name = identity.name?.trim();
  if (name) return name.slice(0, LIMITS.maxDisplayName).trim();

  const localPart = identity.email.split("@")[0] ?? "";
  const fromEmail = localPart
    .replace(/[._+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (fromEmail || "Link Hub creator").slice(0, LIMITS.maxDisplayName);
}

function usernameBase(name: string, email: string): string {
  const source = name.trim() || email.split("@")[0] || "linkhub";
  const slug = source
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return slug.length >= 3 ? slug : "linkhub";
}

function randomUsernameSuffix(): string {
  return randomToken(4)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6) || "x";
}

/**
 * Suggestions are only a starting point for the claim screen. The user can
 * always edit the value, and the signup transaction checks it again.
 */
async function suggestUsername(identity: GoogleIdentity): Promise<string> {
  const base = usernameBase(identity.name ?? "", identity.email);
  const candidates = [base];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    candidates.push(`${base.slice(0, 23)}-${randomUsernameSuffix()}`);
  }

  for (const candidate of candidates) {
    if (isReservedUsername(candidate)) continue;
    const owner = await prisma.profile.findUnique({
      where: { username: candidate },
      select: { id: true },
    });
    if (!owner) return candidate;
  }

  return `${base.slice(0, 20)}-${randomUsernameSuffix()}`;
}

export type GoogleLoginResult =
  | { status: "authenticated"; user: User }
  | {
      status: "signup_required";
      email: string;
      displayName: string;
      suggestedUsername: string;
    };

/**
 * Google sign-in resolves an existing link only. It never auto-links by
 * verified email and never creates an account. When the Google email does not
 * belong to anyone, the caller gets the data needed to start the claim step.
 */
export async function googleLogin(
  credential: string,
): Promise<GoogleLoginResult> {
  const identity = await verifyGoogleCredential(credential);

  const account = await prisma.account.findUnique({
    where: {
      provider_providerAccountId: {
        provider: "google",
        providerAccountId: identity.sub,
      },
    },
    include: { user: true },
  });
  if (account) {
    const user = account.user;
    if (user.status === "deleted" || user.deletedAt) throw fail.googleNotLinked();
    if (user.status === "suspended") throw fail.suspended();
    return { status: "authenticated", user };
  }

  const email = identity.email.trim().toLowerCase();
  const existing = await prisma.user.findFirst({
    where: { OR: [{ email }, { pendingEmail: email }] },
    select: { id: true },
  });
  if (existing) throw fail.googleAccountExists();
  if (!env.ALLOW_SIGNUP) throw fail.signupDisabled();

  const displayName = googleDisplayName(identity);
  return {
    status: "signup_required",
    email,
    displayName,
    suggestedUsername: await suggestUsername(identity),
  };
}

/**
 * Creates an active, email-verified account from a Google ID token. The
 * username is always the value the user confirmed on the claim screen; it is
 * never generated by the server without that confirmation.
 */
export async function googleSignup(input: GoogleSignupInput): Promise<User> {
  if (!env.ALLOW_SIGNUP) throw fail.signupDisabled();

  const identity = await verifyGoogleCredential(input.credential);
  const email = identity.email.trim().toLowerCase();
  const username = input.username.trim().toLowerCase();

  if (isReservedUsername(username)) throw fail.usernameReserved();

  const [linkedAccount, emailOwner, usernameOwner] = await Promise.all([
    prisma.account.findUnique({
      where: {
        provider_providerAccountId: {
          provider: "google",
          providerAccountId: identity.sub,
        },
      },
      select: { id: true },
    }),
    prisma.user.findFirst({
      where: { OR: [{ email }, { pendingEmail: email }] },
      select: { id: true },
    }),
    prisma.profile.findUnique({
      where: { username },
      select: { id: true },
    }),
  ]);

  if (linkedAccount) throw fail.googleAlreadyLinked();
  if (emailOwner) throw fail.googleAccountExists();
  if (usernameOwner) throw fail.usernameTaken();

  const displayName = googleDisplayName(identity);
  let created: User | undefined;

  try {
    created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          status: "active",
          emailVerifiedAt: new Date(),
        },
      });
      await tx.profile.create({
        data: {
          userId: user.id,
          username,
          displayName,
          theme: DEFAULT_APPEARANCE as unknown as Prisma.InputJsonValue,
          socials: {},
          isPublished: false,
        },
      });
      await tx.account.create({
        data: {
          userId: user.id,
          provider: "google",
          providerAccountId: identity.sub,
        },
      });
      return user;
    });
  } catch (error) {
    if (isUniqueError(error)) {
      const target = String(error.meta?.target ?? "");
      if (target.includes("username")) throw fail.usernameTaken();
      if (target.includes("email")) throw fail.googleAccountExists();
      if (target.includes("provider") || target.includes("account")) {
        throw fail.googleAlreadyLinked();
      }
    }
    throw error;
  }

  if (!created) throw fail.internal();

  audit({
    action: "account.registered",
    targetUserId: created.id,
    metadata: { via: "google" },
  });

  return created;
}

/**
 * Linking is an explicit, authenticated action. It requires an active,
 * verified account and refuses to move a Google identity between users.
 */
export async function linkGoogleAccount(
  userId: string,
  credential: string,
): Promise<string[]> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { status: true, emailVerifiedAt: true, deletedAt: true },
  });
  if (!user || user.deletedAt || user.status === "deleted") {
    throw fail.unauthenticated();
  }
  if (user.status !== "active" || !user.emailVerifiedAt) {
    throw fail.emailNotVerified();
  }

  const identity = await verifyGoogleCredential(credential);

  const [linkedToUser, linkedToProvider] = await Promise.all([
    prisma.account.findUnique({
      where: { userId_provider: { userId, provider: "google" } },
      select: { id: true },
    }),
    prisma.account.findUnique({
      where: {
        provider_providerAccountId: {
          provider: "google",
          providerAccountId: identity.sub,
        },
      },
      select: { id: true },
    }),
  ]);

  if (linkedToUser || linkedToProvider) throw fail.googleAlreadyLinked();

  try {
    await prisma.account.create({
      data: { userId, provider: "google", providerAccountId: identity.sub },
    });
  } catch (error) {
    if (isUniqueError(error)) throw fail.googleAlreadyLinked();
    throw error;
  }

  audit({ action: "account.google_linked", actorUserId: userId });
  return getConnectedProviders(userId);
}

export async function unlinkGoogleAccount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      passwordHash: true,
      status: true,
      deletedAt: true,
      accounts: { where: { provider: "google" }, select: { id: true } },
    },
  });
  if (!user || user.deletedAt || user.status === "deleted") {
    throw fail.unauthenticated();
  }
  if (user.status !== "active") throw fail.emailNotVerified();
  if (user.accounts.length === 0) throw fail.notFound("Google is not connected.");
  if (!user.passwordHash) throw fail.lastSignInMethod();

  await prisma.account.deleteMany({ where: { userId, provider: "google" } });
  audit({ action: "account.google_unlinked", actorUserId: userId });
}

/**
 * Called by the login route only after the new session has been persisted.
 * If session creation fails, the deletion schedule must remain untouched.
 */
export async function restoreScheduledDeletion(userId: string): Promise<void> {
  const result = await prisma.user.updateMany({
    where: { id: userId, deletionScheduledFor: { not: null } },
    data: { deletionScheduledFor: null },
  });
  if (result.count > 0) {
    audit({
      action: "account.deletion_cancelled",
      targetUserId: userId,
      metadata: { via: "login" },
    });
  }
}

export async function getMe(userId: string): Promise<MeDto> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { profile: true },
  });
  if (!user || user.status === "deleted" || user.deletedAt) {
    throw fail.unauthenticated();
  }
  return meDto(user, user.profile);
}

export async function verifyEmail(rawToken: string): Promise<void> {
  const userId = await prisma.$transaction(async (tx) => {
    const token = await consumeToken(tx, rawToken, "email_verification");
    const user = await tx.user.findUnique({ where: { id: token.userId } });
    if (!user || user.status === "deleted" || user.deletedAt) throw fail.tokenInvalid();
    if (user.status === "suspended") throw fail.suspended();

    await tx.user.update({
      where: { id: user.id },
      data: {
        status: "active",
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      },
    });
    return user.id;
  });

  audit({ action: "account.email_verified", actorUserId: userId });
}

export async function verifyEmailChange(rawToken: string): Promise<void> {
  const { userId, previousEmail, target } = await prisma
    .$transaction(async (tx) => {
      const token = await consumeToken(tx, rawToken, "email_change");
      const user = await tx.user.findUnique({ where: { id: token.userId } });
      if (!user || !user.pendingEmail || user.deletedAt) throw fail.tokenInvalid();
      if (user.status === "suspended") throw fail.suspended();
      if (user.status !== "active") throw fail.tokenInvalid();

      const target = user.pendingEmail;
      const conflict = await tx.user.findFirst({
        where: {
          id: { not: user.id },
          OR: [{ email: target }, { pendingEmail: target }],
        },
        select: { id: true },
      });
      if (conflict) throw fail.conflict("That email address is no longer available.");

      const now = new Date();
      await tx.user.update({
        where: { id: user.id },
        data: { email: target, pendingEmail: null, emailVerifiedAt: now },
      });
      await tx.verificationToken.updateMany({
        where: { userId: user.id, type: "password_reset", usedAt: null },
        data: { usedAt: now },
      });
      return { userId: user.id, previousEmail: user.email, target };
    })
    .catch((error: unknown) => {
      if (isUniqueError(error)) {
        throw fail.conflict("That email address is no longer available.");
      }
      throw error;
    });

  await revokeAllSessions(userId);
  enqueueMail(() => sendEmailChangedNotice(previousEmail, target));
  audit({ action: "account.email_changed", actorUserId: userId });
}

export async function resendVerification(userId: string): Promise<void> {
  const verification = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== "pending_verification") return null;
    const rawToken = await issueToken(tx, user.id, "email_verification");
    return { email: user.email, rawToken };
  });
  if (verification) {
    enqueueMail(() => sendVerificationEmail(verification.email, verification.rawToken));
  }
}

export async function forgotPassword(emailInput: string) {
  const email = emailInput.trim().toLowerCase();
  const reset = await prisma.$transaction(async (tx) => {
    // Match the address under the lock so an email change cannot race token
    // issuance for the previous address.
    const [user] = await tx.$queryRaw<Array<{ id: string; email: string }>>`
      SELECT id, email::text AS email
      FROM users
      WHERE email = ${email}::citext AND status = 'active' AND deleted_at IS NULL
      FOR UPDATE
    `;
    if (!user) return null;
    const rawToken = await issueToken(tx, user.id, "password_reset");
    return { email: user.email, rawToken };
  });
  if (!reset) {
    await dummyTokenWork();
    return GENERIC_RESET_RESPONSE;
  }

  enqueueMail(() => sendPasswordResetEmail(reset.email, reset.rawToken));
  return GENERIC_RESET_RESPONSE;
}

export async function resetPassword(rawToken: string, password: string): Promise<void> {
  const userId = await prisma.$transaction(async (tx) => {
    const token = await consumeToken(tx, rawToken, "password_reset");
    const user = await tx.user.findUnique({
      where: { id: token.userId },
      select: { status: true },
    });
    if (!user) throw fail.tokenInvalid();

    const passwordHash = await hashPassword(password);
    await tx.user.update({
      where: { id: token.userId },
      data: {
        passwordHash,
        ...(user.status === "pending_verification"
          ? { status: "active", emailVerifiedAt: new Date() }
          : {}),
      },
    });
    return token.userId;
  });

  await revokeAllSessions(userId);
  audit({ action: "account.password_reset", targetUserId: userId });
}

export async function createSessionForUser(
  req: Request,
  userId: string,
  userAgent: string | undefined,
  options: { remember?: boolean } = {},
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
  const now = new Date().toISOString();
  req.session.userId = userId;
  req.session.userAgent = (userAgent ?? "Unknown device").slice(0, 512);
  req.session.createdAt = now;
  req.session.lastSeenAt = now;

  // The session middleware has no default maxAge. "Remember me" opts into a
  // persistent seven-day cookie; otherwise the browser discards it on close.
  if (options.remember) {
    req.session.cookie.maxAge = env.sessionMaxAgeMs;
  }

  await new Promise<void>((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

export async function destroySession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.destroy((error) => (error ? reject(error) : resolve()));
  });
}

export async function revokeAllSessions(userId: string, exceptSid?: string): Promise<void> {
  if (exceptSid) {
    await prisma.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${userId} AND sid <> ${exceptSid}`;
  } else {
    await prisma.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${userId}`;
  }
  audit({
    action: "account.sessions_revoked",
    targetUserId: userId,
    metadata: { exceptCurrent: Boolean(exceptSid) },
  });
}

export interface SessionSummaryDto {
  id: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

interface SessionRow {
  sid: string;
  sess: unknown;
  expire: Date;
}

export async function listSessions(
  userId: string,
  currentSid: string,
): Promise<SessionSummaryDto[]> {
  const rows = await prisma.$queryRaw<SessionRow[]>`
    SELECT sid, sess, expire
    FROM sessions
    WHERE sess->>'userId' = ${userId}
      AND expire > now()
    ORDER BY COALESCE((sess->>'lastSeenAt')::timestamptz, (sess->>'createdAt')::timestamptz) DESC NULLS LAST
  `;

  return rows.map((row) => {
    const sess = (
      typeof row.sess === "string" ? JSON.parse(row.sess) : row.sess
    ) as Record<string, unknown>;
    const createdAt =
      typeof sess.createdAt === "string" ? sess.createdAt : new Date(0).toISOString();
    return {
      id: row.sid,
      userAgent:
        typeof sess.userAgent === "string" && sess.userAgent
          ? sess.userAgent
          : "Unknown device",
      createdAt,
      lastSeenAt:
        typeof sess.lastSeenAt === "string" ? sess.lastSeenAt : createdAt,
      current: row.sid === currentSid,
    };
  });
}

export async function deleteSession(userId: string, sid: string): Promise<void> {
  const count = await prisma.$executeRaw`
    DELETE FROM sessions
    WHERE sid = ${sid} AND sess->>'userId' = ${userId}
  `;
  if (count === 0) throw fail.notFound();
  audit({ action: "account.session_revoked", actorUserId: userId });
}

export async function scheduleAccountDeletion(
  user: User,
  password: string,
  confirmUsername: string,
  currentSid: string,
): Promise<Date> {
  // Always re-authenticate, even when deletion is already scheduled. The early
  // return used to skip both the password and username confirmation.
  if (!user.passwordHash || !(await verifyPassword(user.passwordHash, password))) {
    throw fail.invalidCredentials("Password is incorrect.");
  }

  const profile = await prisma.profile.findUnique({
    where: { userId: user.id },
    select: { username: true },
  });
  if (!profile) throw fail.conflict("Your profile is missing.");
  if (confirmUsername.trim().toLowerCase() !== profile.username.toLowerCase()) {
    throw fail.validation("Type your username exactly to confirm deletion.");
  }

  if (user.deletionScheduledFor) {
    // A repeat request must restore the "unpublished immediately" invariant.
    await prisma.$transaction(async (tx) => {
      await tx.profile.update({
        where: { userId: user.id },
        data: { isPublished: false },
      });
      await tx.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${user.id} AND sid <> ${currentSid}`;
    });
    await revalidateProfile(profile.username);
    audit({
      action: "account.deletion_scheduled",
      actorUserId: user.id,
      metadata: {
        scheduledFor: user.deletionScheduledFor.toISOString(),
        repeated: true,
      },
    });
    return user.deletionScheduledFor;
  }

  const scheduledFor = new Date(
    Date.now() + env.ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000,
  );

  const rawToken = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { deletionScheduledFor: scheduledFor },
    });
    await tx.profile.update({
      where: { userId: user.id },
      data: { isPublished: false },
    });
    await tx.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${user.id} AND sid <> ${currentSid}`;
    return issueToken(tx, user.id, "account_restore");
  });

  enqueueMail(() => sendAccountRestoreEmail(user.email, rawToken));

  // Unpublishing the profile changes the public page immediately.
  await revalidateProfile(profile.username);

  audit({
    action: "account.deletion_scheduled",
    actorUserId: user.id,
    metadata: { scheduledFor: scheduledFor.toISOString() },
  });

  return scheduledFor;
}

export async function restoreAccount(rawToken: string): Promise<void> {
  const userId = await prisma.$transaction(async (tx) => {
    const token = await consumeToken(tx, rawToken, "account_restore");
    await tx.user.update({
      where: { id: token.userId },
      data: { deletionScheduledFor: null },
    });
    return token.userId;
  });
  audit({
    action: "account.restored",
    targetUserId: userId,
    metadata: { via: "email" },
  });
}

/**
 * Authenticated restore for owners who are already signed in. Signing in also
 * clears the deletion flag, but the settings/profile screens let an active
 * session cancel it without a round-trip through email.
 */
export async function cancelAccountDeletion(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { deletionScheduledFor: true },
  });
  if (!user) throw fail.unauthenticated();
  if (!user.deletionScheduledFor) return;

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { deletionScheduledFor: null },
    });
    await tx.verificationToken.updateMany({
      where: { userId, type: "account_restore", usedAt: null },
      data: { usedAt: new Date() },
    });
  });
  audit({
    action: "account.deletion_cancelled",
    actorUserId: userId,
    metadata: { via: "session" },
  });
}

export async function requestEmailChange(
  userId: string,
  emailInput: string,
  currentPassword: string,
): Promise<typeof GENERIC_EMAIL_CHANGE_RESPONSE> {
  const email = emailInput.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw fail.unauthenticated();
  if (!user.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
    throw fail.invalidCredentials("Current password is incorrect.");
  }

  if (email === user.email.toLowerCase()) {
    await dummyTokenWork();
    return GENERIC_EMAIL_CHANGE_RESPONSE;
  }

  const conflict = await prisma.user.findFirst({
    where: {
      id: { not: userId },
      OR: [{ email }, { pendingEmail: email }],
    },
    select: { id: true },
  });
  if (conflict) {
    await dummyTokenWork();
    return GENERIC_EMAIL_CHANGE_RESPONSE;
  }

  let rawToken: string;
  try {
    rawToken = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { pendingEmail: email },
      });
      return issueToken(tx, userId, "email_change");
    });
  } catch (error) {
    if (isUniqueError(error)) return GENERIC_EMAIL_CHANGE_RESPONSE;
    throw error;
  }

  enqueueMail(() => sendEmailChangeVerification(email, rawToken));
  audit({ action: "account.email_change_requested", actorUserId: userId });
  return GENERIC_EMAIL_CHANGE_RESPONSE;
}

export async function cancelPendingEmailChange(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { pendingEmail: null },
    });
    await tx.verificationToken.updateMany({
      where: { userId, type: "email_change", usedAt: null },
      data: { usedAt: new Date() },
    });
  });
  audit({ action: "account.email_change_cancelled", actorUserId: userId });
}

export async function changePassword(
  user: User,
  currentPassword: string | undefined,
  newPassword: string,
  currentSid: string,
): Promise<void> {
  const hadPassword = Boolean(user.passwordHash);
  if (
    hadPassword &&
    (!currentPassword ||
      !(await verifyPassword(user.passwordHash as string, currentPassword)))
  ) {
    throw fail.invalidCredentials("Current password is incorrect.");
  }

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash },
  });
  await revokeAllSessions(user.id, currentSid);
  audit({
    action: hadPassword ? "account.password_changed" : "account.password_set",
    actorUserId: user.id,
  });
}
