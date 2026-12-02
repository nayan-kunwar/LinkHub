import { randomUUID } from "node:crypto";
import type { UserStatus } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../app";
import { env } from "../../config/env";
import { prisma } from "../../lib/db";
import * as mailer from "../../lib/mailer";
import { hashPassword } from "../../lib/password";
import { closeSessionStore, sessionStore } from "../../lib/session-store";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;
const password = "fixture-strong-password";

describeDb("account authentication with PostgreSQL", () => {
  const app = createApp();
  const userIds: string[] = [];
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  afterEach(async () => {
    for (const id of userIds) {
      await prisma.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${id}`;
    }
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    userIds.length = 0;
  });

  afterAll(async () => {
    await closeSessionStore();
    await prisma.$disconnect();
  });

  async function fixture(status: UserStatus = "active") {
    const username = `test-${randomUUID().slice(0, 18)}`;
    const user = await prisma.user.create({
      data: {
        email: `${username}@example.test`,
        passwordHash,
        status,
        profile: { create: { username, displayName: "Test account" } },
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function signIn(email: string) {
    const agent = request.agent(app);
    const start = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent
      .post("/api/v1/auth/login")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", start.body.data.csrfToken)
      .send({ email, password })
      .expect(200);
    return { agent, csrf: login.body.data.csrfToken as string };
  }

  it("lets signed-in pending users confirm their email", async () => {
    const user = await fixture("pending_verification");
    const sendVerification = vi.spyOn(mailer, "sendVerificationEmail").mockResolvedValue();
    const { agent, csrf } = await signIn(user.email);
    await agent.get("/api/v1/links").expect(403);
    await agent
      .post("/api/v1/auth/resend-verification")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", csrf)
      .expect(200);
    expect(sendVerification).toHaveBeenCalledOnce();
    const [[, token]] = sendVerification.mock.calls;

    await agent
      .post("/api/v1/auth/verify-email")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", csrf)
      .send({ token })
      .expect(200);

    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toMatchObject({
      status: "active",
      emailVerifiedAt: expect.any(Date),
    });
    await agent.get("/api/v1/links").expect(200);
  });

  it("revokes existing reset tokens at email confirmation and supports recovery at the new address", async () => {
    const user = await fixture();
    const nextEmail = `new-${user.email}`;
    const sendChange = vi.spyOn(mailer, "sendEmailChangeVerification").mockResolvedValue();
    const sendReset = vi.spyOn(mailer, "sendPasswordResetEmail").mockResolvedValue();

    const { agent, csrf } = await signIn(user.email);
    const recovery = request.agent(app);
    const start = await recovery.get("/api/v1/auth/csrf").expect(200);
    const recoveryCsrf = start.body.data.csrfToken;

    await recovery
      .post("/api/v1/auth/forgot-password")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", recoveryCsrf)
      .send({ email: user.email })
      .expect(200);
    const outstanding = { userId: user.id, type: "password_reset" as const, usedAt: null };
    expect(await prisma.verificationToken.count({ where: outstanding })).toBe(1);

    await agent
      .patch("/api/v1/account/email")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", csrf)
      .send({ email: nextEmail, currentPassword: password })
      .expect(200);
    expect(sendChange).toHaveBeenCalledOnce();
    const [[, token]] = sendChange.mock.calls;
    await agent
      .post("/api/v1/auth/verify-email-change")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", csrf)
      .send({ token })
      .expect(200);

    expect(await prisma.verificationToken.count({ where: outstanding })).toBe(0);
    await expect(prisma.user.findUnique({ where: { id: user.id } })).resolves.toMatchObject({
      email: nextEmail,
      pendingEmail: null,
    });
    await agent.get("/api/v1/auth/me").expect(401);

    await recovery
      .post("/api/v1/auth/forgot-password")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", recoveryCsrf)
      .send({ email: nextEmail })
      .expect(200);
    expect(sendReset).toHaveBeenCalledTimes(2);
    expect(sendReset.mock.lastCall?.[0]).toBe(nextEmail);
    const newPassword = "new-fixture-strong-password";
    await recovery
      .post("/api/v1/auth/reset-password")
      .set("Origin", env.appOrigin)
      .set("X-CSRF-Token", recoveryCsrf)
      .send({ token: sendReset.mock.lastCall?.[1], password: newPassword })
      .expect(200);

    expect(await prisma.verificationToken.count({ where: outstanding })).toBe(0);
  });

  it("returns a retryable error when the session store cannot sign out", async () => {
    const user = await fixture();
    const { agent, csrf } = await signIn(user.email);
    vi.spyOn(sessionStore, "destroy").mockImplementationOnce((_id, callback) =>
      callback?.(new Error("Session store unavailable")),
    );
    const signOut = () =>
      agent.post("/api/v1/auth/logout").set("Origin", env.appOrigin).set("X-CSRF-Token", csrf);

    await signOut().expect(500);
    await agent.get("/api/v1/auth/me").expect(200);
    await signOut().expect(204);
    await agent.get("/api/v1/auth/me").expect(401);
  });
});
