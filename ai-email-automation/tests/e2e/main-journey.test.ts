/**
 * End-to-end test of the main user journey in a real (headless) browser:
 *
 *   open app → register → add a contact → import a CSV → pick a template →
 *   describe the campaign → generate drafts → preview recipients → edit and
 *   approve → queue through the MOCK sender → watch status → cancel the
 *   messages that are still queued → check analytics.
 *
 * The server runs in-process on a random port with an in-memory database,
 * simulated AI and the simulated (mock) email provider — no real email can be
 * sent. Screenshots are written to tests/e2e/screenshots/.
 *
 * Requires Playwright's Chromium: `npx playwright install chromium`.
 */
import "../helpers/env";
process.env.WORKER_POLL_MS = "300";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { bootstrap } from "../../src/server/bootstrap";
import { createApp } from "../../src/server/app";
import { startWorkerLoop, stopWorkerLoop } from "../../src/server/modules/queue/worker";
import { one } from "../../src/server/db/database";

const SHOTS = fileURLToPath(new URL("./screenshots/", import.meta.url));
const CSV = fileURLToPath(new URL("../../sample-data/contacts-sample.csv", import.meta.url));

let server: Server;
let browser: Browser;
let page: Page;
let base = "";
const consoleErrors: string[] = [];
/** Click an item in the sidebar navigation. */
const nav = (name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }).click();
const shot = (name: string) => page.screenshot({ path: `${SHOTS}${name}.png`, fullPage: true });

describe("main user journey (browser)", () => {
  before(async () => {
    mkdirSync(SHOTS, { recursive: true });
    bootstrap(":memory:");
    server = createApp();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    startWorkerLoop();
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (e) => consoleErrors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
  });

  after(async () => {
    stopWorkerLoop();
    await browser?.close();
    server?.close();
  });

  it("1–2: opens the site and registers an account", async () => {
    await page.goto(base + "/");
    await assert.doesNotReject(page.getByRole("heading", { name: /approved by you/ }).waitFor());
    await shot("01-landing");
    await page.getByRole("link", { name: "Sign up", exact: true }).first().click();
    await page.getByLabel("Your name").fill("Riya Test");
    await page.getByLabel("Email", { exact: true }).fill("riya@test.dev");
    await page.getByLabel("Password", { exact: true }).fill("password123");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("heading", { name: /Welcome, Riya/ }).waitFor();
    await shot("02-dashboard-empty");
  });

  it("3: adds a contact manually", async () => {
    await nav("Contacts");
    await page.getByRole("button", { name: "Add contact" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Email", { exact: true }).fill("lena.fischer@example.com");
    await dialog.getByLabel("First name").fill("Lena");
    await dialog.getByLabel("Company").fill("Fischer Optics");
    await dialog.getByLabel("Job title").fill("Owner");
    await dialog.getByRole("button", { name: "Add contact" }).click();
    await page.getByRole("link", { name: "Lena" }).waitFor();
  });

  it("4: imports a CSV, reviews problems and imports the valid rows", async () => {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.getByTestId("csv-file").setInputFiles(CSV);
    await page.getByText("Loaded: contacts-sample.csv").waitFor();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("10 rows found").waitFor();
    await shot("03-import-mapping");
    await page.getByRole("button", { name: "Check rows" }).click();
    await page.getByText("2 invalid").waitFor();
    await assert.doesNotReject(page.getByText("1 duplicates in file").waitFor());
    await shot("04-import-review");
    await page.getByRole("button", { name: /Import 7 contacts/ }).click();
    await page.getByText("Import finished").waitFor();
    await page.getByText(/7 added, 0 updated, 3 not imported/).waitFor();
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: "Grace Nguyen" }).waitFor();
    await shot("05-contacts");
  });

  it("5–6: builds a campaign from a template with natural-language instructions and generates drafts", async () => {
    await nav("New campaign");
    await page.getByLabel("Campaign name").fill("Autumn partnership intro");
    await page.getByRole("button", { name: "Select all shown" }).click();
    await page.getByText("8 selected").waitFor();
    await page.getByRole("button", { name: /Save and continue/ }).click();

    await page.getByLabel("Start from a template").selectOption({ label: "Partnership proposal — Partnership proposal" });
    await assert.doesNotReject(page.getByLabel("Subject", { exact: true }).waitFor());
    await page.getByRole("button", { name: "Preview" }).click();
    await shot("06-composer-preview");

    // Tone and length sit under the message; the detailed settings are behind "More options".
    await page.getByRole("button", { name: "Professional" }).click();
    await page.getByText("More options").click();
    await page.getByLabel("Describe this campaign in your own words").fill(
      "Create a concise partnership introduction. Use a professional but approachable tone, under 110 words. Personalise the opening using the company name and job title, and ask for a short call. Avoid the word synergy.",
    );
    await page.getByRole("button", { name: "Turn into settings" }).click();
    await page.getByText("Interpreted by simulated AI").waitFor();
    assert.equal(await page.getByLabel("Maximum words").inputValue(), "110");
    await shot("07-personalisation");
    await page.getByRole("button", { name: /Save and continue/ }).click(); // message + style
    await page.getByRole("button", { name: /Save and continue/ }).click(); // no follow-ups
    await page.getByText("Ready to prepare drafts").waitFor();
    await shot("08-generate");
    await page.getByRole("button", { name: "Generate drafts for review" }).click();
    await page.getByRole("heading", { name: /Review: Autumn partnership intro/ }).waitFor();
    await page.getByText("Recipient 1 of 8").waitFor();
  });

  it("7: previews each recipient's email", async () => {
    const letter = page.getByRole("article");
    const first = await letter.innerText();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByText("Recipient 2 of 8").waitFor();
    assert.notEqual(await letter.innerText(), first, "each recipient gets their own email");
    await page.getByRole("button", { name: "Compare with original" }).click();
    await page.getByText("Your template (merge fields filled)").waitFor();
    await shot("09-compare");
    await page.getByRole("button", { name: "Show email" }).click();
    await shot("10-review");
  });

  it("8: edits one draft, approves all passing drafts and approves the campaign", async () => {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const body = page.getByLabel("Message");
    await body.fill((await body.inputValue()) + "\n\nP.S. Edited by hand.");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Version 2 of 2").waitFor();
    await page.getByRole("button", { name: /Approve all passing/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve passing drafts" }).click();
    await page.getByText(/Approved 8\./).waitFor();
    await page.getByRole("button", { name: "Approve campaign" }).click();
    await page.getByRole("heading", { name: "Send or schedule" }).waitFor();
    await shot("11-send-panel");
  });

  it("9–10: queues through the mock provider and shows status", async () => {
    // A long gap between messages so some remain queued for the cancellation step.
    // Allow every day and hour so the test does not depend on when it runs
    // (by default sending is Mon–Fri 09:00–17:00 and is correctly deferred otherwise).
    for (const day of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) await page.getByLabel(day, { exact: true }).check();
    await page.getByLabel("Window starts").fill("00:00");
    await page.getByLabel("Window ends").fill("23:59");
    await page.getByLabel("Seconds between emails").fill("3600");
    await page.getByLabel(/I have reviewed the 8 approved emails/).check();
    await page.getByRole("button", { name: "Queue 8 emails" }).click();
    await page.getByRole("heading", { name: "Autumn partnership intro" }).waitFor();
    await page.getByText("Sent through the simulated sender").waitFor({ timeout: 10_000 });
    await page.locator("td").getByText("sent", { exact: true }).first().waitFor({ timeout: 10_000 });
    const sent = one<{ n: number }>("SELECT COUNT(*) AS n FROM mock_outbox")!.n;
    assert.equal(sent, 1, "only the first message is due; the rest wait for the delay");
    await shot("12-campaign-sending");
  });

  it("11: cancels the remaining queued messages", async () => {
    await page.getByLabel("Filter messages").selectOption("queued");
    for (const box of await page.getByRole("checkbox", { name: /Select message to/ }).all()) await box.check();
    await page.getByRole("button", { name: "Cancel selected" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel messages" }).click();
    await page.getByText("Cancelled 7.").waitFor();
    const counts = one<{ q: number; c: number }>("SELECT SUM(status='queued') AS q, SUM(status='cancelled') AS c FROM email_jobs")!;
    assert.deepEqual([counts.q, counts.c], [0, 7]);
    await page.getByLabel("Filter messages").selectOption("");
    await page.getByText("Completed").first().waitFor({ timeout: 10_000 });
    await page.getByRole("tab", { name: "Simulated outbox" }).click();
    await page.getByRole("button", { name: "View" }).first().click();
    await page.getByText("This message was not delivered").waitFor();
    await shot("13-outbox");
    await page.keyboard.press("Escape");
  });

  it("12: shows honest metrics in analytics", async () => {
    await nav("Analytics");
    await page.getByText("Simulated sends").waitFor();
    await page.getByText(/No delivery reports have been received/).waitFor();
    await shot("14-analytics");
    for (const path of ["/app/templates", "/app/automations", "/app/senders", "/app/integrations", "/app/settings", "/app/campaigns"]) {
      await page.goto(base + path);
      await page.locator("h1").first().waitFor();
      await shot(`15${path.replace(/\//g, "-")}`);
    }
    assert.deepEqual(consoleErrors, [], "no JavaScript errors in the browser");
  });
});
