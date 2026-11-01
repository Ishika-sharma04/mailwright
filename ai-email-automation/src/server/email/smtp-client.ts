/**
 * smtp-client.ts — A small SMTP client (RFC 5321) for sending through Gmail and
 * other mail servers with an APP PASSWORD.
 *
 * WHY HAND-WRITTEN: the project was built without access to the npm registry, so
 * libraries like nodemailer were not available. SMTP is a simple line-based
 * protocol; the whole conversation for one email is:
 *
 *     server: 220 smtp.gmail.com ready                 (greeting)
 *     client: EHLO mailwright           server: 250-... (capabilities)
 *     client: AUTH PLAIN <base64>       server: 235 accepted
 *     client: MAIL FROM:<me@gmail.com>  server: 250
 *     client: RCPT TO:<them@x.com>      server: 250
 *     client: DATA                      server: 354 go ahead
 *     client: <the message> \r\n.\r\n   server: 250 queued as ...
 *     client: QUIT                      server: 221 bye
 *
 * SECURITY RULES
 *  - Credentials are only ever sent over TLS: port 465 is TLS from the first byte
 *    ("implicit TLS"); any other port must upgrade with STARTTLS or we stop.
 *  - Certificates are always verified (no "rejectUnauthorized: false").
 *  - The password is never logged; errors only contain the server's reply text.
 */
import net from "node:net";
import tls from "node:tls";

export interface SmtpOptions {
  host: string;
  port: number;
  /** Login name — for Gmail, the full email address. */
  user: string;
  /** App password (Gmail shows it as 4 groups of 4 letters; spaces are removed). */
  pass: string;
  timeoutMs?: number;
  /** TLS from the first byte (port 465). Default: true for port 465, otherwise STARTTLS. */
  secure?: boolean;
  /** Name the certificate must match (default: host). */
  servername?: string;
  /** Extra trusted CA certificate — used by tests with a local server, never in production. */
  ca?: string;
}

/** Where in the conversation something went wrong (drives retry decisions). */
export type SmtpStage = "connect" | "greeting" | "ehlo" | "starttls" | "auth" | "mail" | "rcpt" | "data" | "message" | "quit";

export class SmtpError extends Error {
  constructor(
    message: string,
    public readonly stage: SmtpStage,
    /** SMTP reply code (e.g. 535) or null for network errors. */
    public readonly code: number | null,
    /** True when the full message was already handed to the server — it MAY have been accepted. */
    public readonly afterMessageSent = false,
  ) {
    super(message);
    this.name = "SmtpError";
  }
}

interface Reply { code: number; text: string }

/** One SMTP connection. Reads multi-line replies ("250-a", "250-b", "250 c"). */
class Connection {
  private buffer = "";
  private waiting: ((r: Reply) => void) | null = null;
  private failed: Error | null = null;
  private failWaiting: ((e: Error) => void) | null = null;
  constructor(private socket: net.Socket, private timeoutMs: number) {
    this.attach(socket);
  }

  private attach(socket: net.Socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error(`No response from the mail server for ${Math.round(this.timeoutMs / 1000)} s`)));
    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.flush();
    });
    socket.on("error", (err) => this.fail(err));
    socket.on("close", () => this.fail(new Error("The mail server closed the connection")));
  }

  private fail(err: Error) {
    if (this.failed) return;
    this.failed = err;
    this.failWaiting?.(err);
  }

  /** If a complete reply is in the buffer, hand it to whoever is waiting. */
  private flush() {
    if (!this.waiting) return;
    const lines = this.buffer.split("\r\n");
    // A reply ends with a line "NNN text" (space after the code, not a dash).
    const endIdx = lines.findIndex((l) => /^\d{3}(?: |$)/.test(l));
    if (endIdx === -1 || endIdx === lines.length - 1) return; // last line not terminated yet
    const replyLines = lines.slice(0, endIdx + 1);
    this.buffer = lines.slice(endIdx + 1).join("\r\n");
    const resolve = this.waiting;
    this.waiting = null;
    this.failWaiting = null;
    resolve({ code: Number(replyLines[endIdx].slice(0, 3)), text: replyLines.map((l) => l.slice(4)).join("\n") });
  }

  read(): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.failed) return reject(this.failed);
      this.waiting = resolve;
      this.failWaiting = reject;
      this.flush();
    });
  }

  write(line: string) {
    this.socket.write(line);
  }

  /** Send a command and wait for the reply; throws SmtpError unless the code is expected. */
  async command(line: string, expect: number[], stage: SmtpStage, afterMessageSent = false): Promise<Reply> {
    this.write(line + "\r\n");
    let reply: Reply;
    try {
      reply = await this.read();
    } catch (err) {
      throw new SmtpError((err as Error).message, stage, null, afterMessageSent);
    }
    if (!expect.includes(reply.code)) throw new SmtpError(`${reply.code} ${reply.text}`.slice(0, 400), stage, reply.code, afterMessageSent);
    return reply;
  }

  /** Upgrade this plain connection to TLS (STARTTLS). */
  async upgrade(host: string, ca?: string): Promise<void> {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("close");
    this.socket.removeAllListeners("error");
    this.socket.setTimeout(0);
    const secure = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const s = tls.connect({ socket: this.socket, servername: host, ca, minVersion: "TLSv1.2" }, () => resolve(s));
      s.once("error", reject);
    });
    this.buffer = "";
    this.attach(secure);
  }

  close() {
    this.socket.end();
  }
  destroy() {
    this.socket.destroy();
  }
}

async function open(opts: SmtpOptions): Promise<Connection> {
  const timeout = opts.timeoutMs ?? 30_000;
  const implicitTls = opts.secure ?? opts.port === 465;
  const servername = opts.servername ?? opts.host;
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    // When every address fails, Node raises an AggregateError whose message is empty; use the inner error / code instead.
    const reason = (err: Error & { code?: string; errors?: (Error & { code?: string })[] }) =>
      err.message || err.errors?.map((e) => e.code || e.message).join(", ") || err.code || "connection failed";
    const onError = (err: Error) => reject(new SmtpError(`Could not connect to ${opts.host}:${opts.port} — ${reason(err)}`, "connect", null));
    const s = implicitTls
      ? tls.connect({ host: opts.host, port: opts.port, servername, ca: opts.ca, minVersion: "TLSv1.2" }, () => resolve(s))
      : net.connect({ host: opts.host, port: opts.port }, () => resolve(s));
    s.once("error", onError);
    s.setTimeout(timeout, () => s.destroy(new Error("connection timed out")));
  });
  socket.removeAllListeners("error");
  const conn = new Connection(socket, timeout);
  try {
    await handshake(conn, opts, implicitTls, servername);
  } catch (err) {
    conn.destroy(); // never leave a half-open connection behind (e.g. wrong password)
    throw err;
  }
  return conn;
}

/** Greeting → EHLO → (STARTTLS → EHLO) → AUTH. */
async function handshake(conn: Connection, opts: SmtpOptions, implicitTls: boolean, servername: string): Promise<void> {
  const greeting = await conn.read().catch((e) => {
    throw new SmtpError((e as Error).message, "greeting", null);
  });
  if (greeting.code !== 220) throw new SmtpError(`${greeting.code} ${greeting.text}`, "greeting", greeting.code);

  let ehlo = await conn.command("EHLO mailwright.local", [250], "ehlo");
  if (!implicitTls) {
    // Never send a password over an unencrypted connection.
    if (!/^STARTTLS\b/im.test(ehlo.text)) throw new SmtpError("This mail server does not offer encryption (STARTTLS), so the password was not sent.", "starttls", null);
    await conn.command("STARTTLS", [220], "starttls");
    await conn.upgrade(servername, opts.ca);
    ehlo = await conn.command("EHLO mailwright.local", [250], "ehlo");
  }

  // AUTH PLAIN if offered (one round trip), otherwise AUTH LOGIN.
  const mechanisms = (ehlo.text.match(/^AUTH[ =](.*)$/im)?.[1] ?? "").toUpperCase().split(/\s+/);
  if (mechanisms.includes("PLAIN") || !mechanisms.includes("LOGIN")) {
    const token = Buffer.from(`\u0000${opts.user}\u0000${opts.pass}`, "utf8").toString("base64");
    await conn.command(`AUTH PLAIN ${token}`, [235], "auth");
  } else {
    await conn.command("AUTH LOGIN", [334], "auth");
    await conn.command(Buffer.from(opts.user).toString("base64"), [334], "auth");
    await conn.command(Buffer.from(opts.pass).toString("base64"), [235], "auth");
  }
}

/** Log in and log out again. Used to check an app password before saving it. */
export async function smtpVerify(opts: SmtpOptions): Promise<void> {
  const conn = await open(opts);
  try {
    await conn.command("QUIT", [221], "quit").catch(() => undefined);
  } finally {
    conn.destroy();
  }
}

/** Remove characters that could inject extra SMTP commands into an address. */
const cleanAddress = (a: string) => a.replace(/[<>\r\n\s]/g, "");

/**
 * Send one already-built MIME message (see provider.ts → buildMimeMessage).
 * Returns the server's final reply, e.g. "2.0.0 OK 1730000000 abc.123 - gsmtp".
 */
export async function smtpSend(opts: SmtpOptions, envelope: { from: string; to: string }, rawMessage: string): Promise<{ response: string }> {
  const conn = await open(opts);
  try {
    await conn.command(`MAIL FROM:<${cleanAddress(envelope.from)}>`, [250], "mail");
    await conn.command(`RCPT TO:<${cleanAddress(envelope.to)}>`, [250, 251], "rcpt");
    await conn.command("DATA", [354], "data");
    // Normalise line endings to CRLF and "dot-stuff" lines that start with "." —
    // otherwise a line containing only "." would end the message early.
    const body = rawMessage.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    conn.write(body.endsWith("\r\n") ? body : body + "\r\n");
    // From here on, a lost connection is ambiguous: the server may already have accepted the email.
    const done = await conn.command(".", [250], "message", true);
    await conn.command("QUIT", [221], "quit").catch(() => undefined);
    return { response: done.text };
  } finally {
    conn.destroy();
  }
}

/**
 * Gmail shows app passwords as "abcd efgh ijkl mnop"; people paste them with spaces.
 * Copying from Google's dialog can also bring invisible characters along
 * (zero-width spaces, word joiners, BOM), which \s does not match.
 */
export const normaliseAppPassword = (p: string) => p.replace(/[\s​-‍⁠﻿]+/g, "");
