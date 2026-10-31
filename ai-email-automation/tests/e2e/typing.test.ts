/**
 * Regression test: typing into fields inside pop-up dialogs, ONE KEY AT A TIME,
 * exactly as a person does.
 *
 * Why this exists: an earlier version of the shared <Dialog> moved the cursor
 * back to the first control every time the dialog re-rendered, so after the first
 * keystroke the rest of an email address went nowhere. Tests that used `fill()`
 * (which sets the whole value at once) did not notice. These tests use
 * `pressSequentially()` / `keyboard.type()` so the bug cannot come back silently.
 *
 * Also covers the wizard's "Add people by email" box.
 */
import "../helpers/env";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { bootstrap } from "../../src/server/bootstrap";
import { createApp } from "../../src/server/app";

let server: Server;
let browser: Browser;
let page: Page;
let base = "";

describe("typing into forms and dialogs (browser)", () => {
  before(async () => {
    bootstrap(":memory:");
    server = createApp();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10_000);
    await page.goto(base + "/register");
    await page.getByLabel("Your name").pressSequentially("Key Typer");
    await page.getByLabel("Email", { exact: true }).pressSequentially("typer@test.dev");
    await page.getByLabel("Password", { exact: true }).pressSequentially("password123");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("heading", { name: /Welcome/ }).waitFor();
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  it("keeps every keystroke in the Paste addresses box and in the review table", async () => {
    await page.goto(base + "/app/contacts");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.getByRole("button", { name: "Paste addresses" }).click();
    const box = page.getByLabel("Email addresses");
    await box.click();
    await page.keyboard.type("first@example.com, second@example.com, typo-address");
    assert.equal(await box.inputValue(), "first@example.com, second@example.com, typo-address");

    await page.getByRole("button", { name: "Continue" }).click();
    const bad = page.getByLabel("Email for row 3");
    await bad.click();
    await bad.press("End");
    await page.keyboard.type("@example.com");
    assert.equal(await bad.inputValue(), "typo-address@example.com");

    await page.getByRole("button", { name: "Re-check edits" }).click();
    await page.getByRole("button", { name: /Import 3 contacts/ }).click();
    await page.getByText("Import finished").waitFor();
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: "typo-address@example.com" }).or(page.getByText("typo-address@example.com")).first().waitFor();
  });

  it("keeps every keystroke in other dialogs (new list name, template editor)", async () => {
    await page.getByRole("checkbox", { name: "Select all on this page" }).check();
    await page.getByRole("button", { name: "Add to list" }).click();
    const list = page.getByLabel("New list name");
    await list.click();
    await page.keyboard.type("Typed list");
    assert.equal(await list.inputValue(), "Typed list");
    await page.keyboard.press("Escape");

    await page.goto(base + "/app/templates");
    await page.getByRole("button", { name: "New template" }).click();
    const name = page.getByRole("dialog").getByLabel("Name");
    await name.click();
    await page.keyboard.type("Typed template");
    assert.equal(await name.inputValue(), "Typed template");
    await page.keyboard.press("Escape");
  });

  it("adds people by email directly in the campaign wizard", async () => {
    await page.goto(base + "/app/campaigns/new");
    const quick = page.getByLabel("Add people by email");
    await quick.click();
    await page.keyboard.type("my.own.inbox@example.com, first@example.com, not-an-email");
    await page.getByRole("button", { name: "Add and select" }).click();
    await page.getByText("Added and selected 2 people.").waitFor();
    await page.getByText(/not-an-email: /).waitFor(); // the invalid one is reported, not dropped
    await page.getByText("2 selected").waitFor();
  });

  // Regression: with no AI key, the AI buttons used to return the text unchanged.
  it("Basic AI buttons visibly fix grammar and tone; Personalise buttons use plain names", async () => {
    await page.goto(base + "/app/templates");
    await page.getByRole("button", { name: "New template" }).click();
    const dialog = page.getByRole("dialog");
    const body = dialog.getByLabel("Message body");
    await body.click();
    await page.keyboard.type("hi anurag its a trial email hope it gets delivered");
    await dialog.getByRole("button", { name: "Fix grammar" }).click();
    await page.waitForFunction(() => (document.querySelector("textarea[aria-label='Message body']") as HTMLTextAreaElement)?.value.startsWith("Hi Anurag,"));
    assert.match(await body.inputValue(), /^Hi Anurag,\n\nIt's a trial email\. Hope it gets delivered\.$/);
    await dialog.getByLabel("Tone").selectOption("formal");
    await dialog.getByRole("button", { name: "Apply tone" }).click();
    await page.waitForFunction(() => (document.querySelector("textarea[aria-label='Message body']") as HTMLTextAreaElement)?.value.startsWith("Dear Anurag,"));
    assert.match(await body.inputValue(), /It is a trial email/);
    // The button says "First name"; it inserts the code that is filled in per recipient.
    await body.press("End");
    await dialog.getByRole("button", { name: "+ First name" }).click();
    assert.match(await body.inputValue(), /\{\{first_name\}\}$/);
    await page.keyboard.press("Escape");
  });
});