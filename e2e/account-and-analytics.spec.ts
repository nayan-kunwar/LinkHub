import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { readFixtures } from "./fixtures";
import { login, mockRemoteAssets } from "./helpers";

const unavailable = {
  status: 503,
  json: { success: false, error: { code: "INTERNAL_ERROR", message: "Temporarily unavailable." } },
};

test("saving profile fields after an account restore preserves unpublished visibility", async ({
  page,
  request,
}) => {
  const prisma = new PrismaClient();
  const username = `test-${randomUUID().slice(0, 18)}`;
  const credentials = { email: `${username}@example.test`, password: randomUUID() };

  try {
    const csrf = await request.get("/api/v1/auth/csrf");
    expect(csrf.ok()).toBe(true);
    const signup = await request.post("/api/v1/auth/register", {
      headers: {
        Origin: new URL(csrf.url()).origin,
        "X-CSRF-Token": (await csrf.json()).data.csrfToken,
      },
      data: {
        ...credentials,
        username,
        displayName: "Test Profile",
        confirmPassword: credentials.password,
      },
    });
    expect(signup.status()).toBe(201);
    await prisma.user.update({
      where: { email: credentials.email },
      data: { status: "active", emailVerifiedAt: new Date(), profile: { update: { isPublished: true } } },
    });

    await login(page, credentials);
    await page.goto("/dashboard/profile");
    await expect(page.getByRole("switch", { name: "Published", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Delete account", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#delete-password").fill(credentials.password);
    await dialog.locator("#delete-confirm").fill(username);
    await dialog.getByRole("button", { name: "Delete account", exact: true }).click();

    const restore = page.getByRole("button", { name: "Restore account", exact: true });
    await restore.first().click();
    await expect(restore).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Unpublished", exact: true })).not.toBeChecked();
    await expect(page.getByRole("button", { name: "Save profile" })).toBeDisabled();

    const headline = "Updated headline";
    await page.getByLabel("Headline", { exact: true }).fill(headline);
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByText("Profile saved", { exact: true })).toBeVisible();

    const response = await page.request.get("/api/v1/profile");
    expect((await response.json()).data).toMatchObject({ headline, isPublished: false });
    await expect(page.getByRole("switch", { name: "Unpublished", exact: true })).not.toBeChecked();
  } finally {
    const user = await prisma.user.findUnique({ where: { email: credentials.email } });
    if (user) {
      await prisma.$transaction([
        prisma.$executeRaw`DELETE FROM sessions WHERE sess->>'userId' = ${user.id}`,
        prisma.user.delete({ where: { id: user.id } }),
      ]);
    }
    await prisma.$disconnect();
  }
});

test("failed sign-out leaves the dashboard open and can be retried", async ({ page }) => {
  await page.route("**/api/v1/auth/logout", (route) => route.fulfill(unavailable), { times: 1 });
  await login(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  await expect(page.getByText("Could not sign out.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect((await page.request.get("/api/v1/auth/me")).ok()).toBe(true);

  await page.getByRole("button", { name: "Retry sign-out" }).click();
  await expect(page).toHaveURL(/\/login(?:[?]|$)/);
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(401);
});

for (const pathname of ["/dashboard", "/dashboard/analytics"]) {
  test(`analytics retries after an overview outage on ${pathname}`, async ({ page }) => {
    let available = false;
    await page.route("**/api/v1/analytics/overview?*", (route) => {
      if (!available) return route.fulfill(unavailable);
      return route.fulfill({
        json: {
          success: true,
          data: {
            total: 7,
            change: null,
            activeLinks: 1,
            totalLinks: 1,
            averagePerDay: 0.2,
            series: [],
            referrers: [],
            devices: [],
            countries: [],
            insights: [],
            topLinks: [],
          },
        },
      });
    });
    await login(page);
    if (pathname !== "/dashboard") await page.goto(pathname);

    await expect(page.getByRole("alert").filter({ hasText: "Could not load analytics." })).toBeVisible();
    const recordedClicks = page.getByRole("button", { name: "About Total recorded clicks" })
      .locator("xpath=ancestor::p[1]/parent::div/following-sibling::p[1]");
    if (pathname === "/dashboard") {
      await expect(recordedClicks).toHaveText("—");
    } else {
      await expect(recordedClicks).toHaveCount(0);
    }

    available = true;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(recordedClicks).toHaveText("7");
    await expect(page.getByText("Could not load analytics.", { exact: true })).toHaveCount(0);
  });
}

test("the flat dashboard preview hides links assigned to a hidden category", async ({ page }) => {
  const { links } = readFixtures();
  const hiddenCategoryId = randomUUID();
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockRemoteAssets(page);
  await page.route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const payload = await response.json();
    payload.data.profile.appearance.layout = "flat";
    await route.fulfill({ response, json: payload });
  });
  await page.route("**/api/v1/categories", (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [{
          id: hiddenCategoryId,
          name: "Hidden category",
          description: "",
          color: "#7c3aed",
          icon: "folder",
          isVisible: false,
          sortOrder: 0,
        }],
      },
    }),
  );
  await page.route("**/api/v1/links", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    const hidden = payload.data.find((link: { id: string }) => link.id === links.preview);
    hidden.categoryId = hiddenCategoryId;
    await route.fulfill({ response, json: payload });
  });

  await login(page);
  const preview = page.getByRole("complementary", { name: "Public profile preview" });
  await expect(preview.getByRole("link", { name: /E2E manual image card/ })).toBeVisible();
  await expect(preview.getByRole("link", { name: /E2E preview image card/ })).toHaveCount(0);
});
