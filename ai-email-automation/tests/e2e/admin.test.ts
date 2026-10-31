/**
 * End-to-end (real browser): the admin dashboard.
 *  - only the ADMIN_EMAIL account sees "Admin dashboard" in the sidebar;
 *  - a normal user sees no admin link and gets "Page not found" at /app/admin;
 *  - the admin can switch a chart to its table view, open the Users tab and
 *    disable another user through the confirmation dialog.
 */
import "../helpers/env";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { bootstrap } from "../../src/server/bootstrap";
import { createApp } from "../../src/server/app";
import { config } from "../../src/server/config";

let server: Server;
let browser: Browser;
let base = "";

async function register(page: Page, name: string, email: string) {
  await page.goto(base + "/register");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: /Welcome/ }).waitFor();
}

describe("admin dashboard (browser)", () => {
  let admin: Page;
  let member: Page;

  before(async () => {
    config.adminEmail = "ada@test.dev";
    bootstrap(":memory:");
    server = createApp();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
    admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    member = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    admin.setDefaultTimeout(10_000);
    member.setDefaultTimeout(10_000);
    await register(admin, "Ada Admin", "ada@test.dev");
    await register(member, "Max Member", "max@test.dev");
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  it("hides the admin area from normal users", async () => {
    assert.equal(await member.getByRole("link", { name: "Admin dashboard" }).count(), 0);
    await member.goto(base + "/app/admin");
    await member.getByRole("heading", { name: "Page not found" }).waitFor();
  });

  it("shows the dashboard to the admin, with a table view for each chart", async () => {
    await admin.getByRole("link", { name: "Admin dashboard" }).click();
    await admin.getByRole("heading", { name: "Admin", exact: true }).waitFor();
    await admin.getByText("Total users").waitFor();
    // Count-up animation settles on the real number.
    await admin.locator(".kpi", { hasText: "Total users" }).locator(".kpi-num", { hasText: "2" }).waitFor();
    await admin.getByRole("group", { name: "New sign-ups per day: view" }).getByRole("button", { name: "Table" }).click();
    const table = admin.locator(".chart-card", { hasText: "New sign-ups" }).locator(".chart-table table");
    await table.waitFor();
    assert.match(await table.innerText(), /Sign-ups[\s\S]*\b2\b/, "today's two sign-ups are listed");
  });

  it("lets the admin disable another user after confirming (and offers no 'make admin')", async () => {
    await admin.getByRole("tab", { name: "Users" }).click();
    const row = admin.getByRole("row", { name: /Max Member/ });
    assert.equal(await row.getByRole("button", { name: /admin/i }).count(), 0);
    await row.getByRole("button", { name: "Disable" }).click();
    await admin.getByRole("dialog").getByRole("button", { name: "Disable account" }).click();
    await row.getByText("Disabled", { exact: true }).waitFor();
    // The admin's own row has no action buttons.
    assert.equal(await admin.getByRole("row", { name: /Ada Admin/ }).getByRole("button").count(), 0);
    // The disabled member is signed out on their next page load.
    await member.goto(base + "/app");
    await member.waitForURL("**/login");
  });
});
