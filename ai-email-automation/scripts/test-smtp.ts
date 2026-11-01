/**
 * test-smtp.ts — Check a Gmail (or other) app password from the command line,
 * without the web app. Prints the mail server's exact reply.
 *
 *   npm run smtp:test -- you@gmail.com "abcd efgh ijkl mnop"
 *   npm run smtp:test -- you@company.com "app-password" smtp.gmail.com 587
 *
 * Nothing is saved. The password is never printed.
 */
import { normaliseAppPassword, SmtpError, smtpVerify } from "../src/server/email/smtp-client";

const [email, rawPass, hostArg, portArg] = process.argv.slice(2);
if (!email || !rawPass) {
  console.error('Usage: npm run smtp:test -- you@gmail.com "abcd efgh ijkl mnop" [host] [port]');
  process.exit(2);
}
const host = hostArg ?? "smtp.gmail.com";
const pass = normaliseAppPassword(rawPass);
console.log(`Password after removing spaces: ${pass.length} characters${/^[a-z]{16}$/i.test(pass) ? " (looks like a Gmail app password)" : " — a Gmail app password is exactly 16 letters"}`);

for (const port of portArg ? [Number(portArg)] : [465, 587]) {
  try {
    await smtpVerify({ host, port, user: email.trim().toLowerCase(), pass, timeoutMs: 20_000 });
    console.log(`${host}:${port}  OK — signed in. This app password works; use it in Sender accounts.`);
  } catch (err) {
    const e = err as SmtpError;
    console.log(`${host}:${port}  FAILED at "${e.stage ?? "?"}" — ${e.message}`);
  }
}
