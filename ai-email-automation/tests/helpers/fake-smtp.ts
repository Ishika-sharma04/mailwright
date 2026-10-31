/**
 * fake-smtp.ts — A tiny SMTP server for tests. It speaks just enough SMTP to
 * check our client: greeting, EHLO, STARTTLS, AUTH PLAIN/LOGIN, MAIL, RCPT,
 * DATA, QUIT. It never relays anything — received messages are kept in memory.
 *
 * It uses the self-signed certificate in tests/fixtures (valid for "localhost"),
 * which the client trusts only because the test passes it as `ca`.
 */
import net from "node:net";
import tls from "node:tls";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixture = (f: string) => readFileSync(fileURLToPath(new URL(`../fixtures/${f}`, import.meta.url)), "utf8");
export const TEST_CERT = fixture("test-smtp-cert.pem");
const TEST_KEY = fixture("test-smtp-key.pem");

export interface FakeSmtp {
  port: number;
  received: { from: string; to: string; data: string; user: string }[];
  /** Next message: accept the data but drop the connection instead of replying (ambiguous outcome). */
  dropAfterData: boolean;
  /** Next message: reply with this to the final "." (e.g. "550 5.4.5 Daily user sending limit exceeded"). */
  dataReply: string | null;
  close(): Promise<void>;
}

export async function startFakeSmtp(opts: { implicitTls: boolean; users: Record<string, string> }): Promise<FakeSmtp> {
  const state: FakeSmtp = { port: 0, received: [], dropAfterData: false, dataReply: null, close: async () => {} };
  const secureContext = tls.createSecureContext({ cert: TEST_CERT, key: TEST_KEY });

  const handle = (socket: net.Socket, isTls: boolean) => {
    let buf = "";
    let user = "";
    let from = "";
    let to = "";
    let inData = false;
    let data = "";
    let loginStep: "user" | "pass" | null = null;
    let loginUser = "";
    const send = (l: string) => socket.write(l + "\r\n");
    const onLine = (line: string) => {
      if (inData) {
        if (line === ".") {
          inData = false;
          state.received.push({ from, to, data: data.replace(/^\.\./gm, "."), user });
          if (state.dropAfterData) {
            state.dropAfterData = false;
            socket.destroy();
            return;
          }
          if (state.dataReply) {
            send(state.dataReply);
            state.dataReply = null;
          } else send("250 2.0.0 OK queued fake-id");
          return;
        }
        data += line + "\r\n";
        return;
      }
      if (loginStep === "user") {
        loginUser = Buffer.from(line, "base64").toString();
        loginStep = "pass";
        return send("334 UGFzc3dvcmQ6");
      }
      if (loginStep === "pass") {
        loginStep = null;
        const pass = Buffer.from(line, "base64").toString();
        if (opts.users[loginUser] === pass) { user = loginUser; return send("235 2.7.0 Accepted"); }
        return send("535 5.7.8 Username and Password not accepted");
      }
      const [cmd, ...rest] = line.split(" ");
      const arg = rest.join(" ");
      switch (cmd.toUpperCase()) {
        case "EHLO":
          return send(["250-fake.smtp", ...(isTls ? [] : ["250-STARTTLS"]), "250-AUTH LOGIN PLAIN", "250 8BITMIME"].join("\r\n"));
        case "STARTTLS": {
          send("220 2.0.0 Ready to start TLS");
          socket.removeAllListeners("data");
          const secure = new tls.TLSSocket(socket, { isServer: true, secureContext });
          handle(secure, true);
          return;
        }
        case "AUTH": {
          if (!isTls) return send("530 5.7.0 Must issue a STARTTLS command first");
          const [mech, token] = arg.split(" ");
          if (mech.toUpperCase() === "LOGIN") { loginStep = "user"; return send("334 VXNlcm5hbWU6"); }
          const [, u, p] = Buffer.from(token ?? "", "base64").toString().split("\u0000");
          if (opts.users[u] === p) { user = u; return send("235 2.7.0 Accepted"); }
          return send("535 5.7.8 Username and Password not accepted");
        }
        case "MAIL":
          if (!user) return send("530 5.7.0 Authentication Required");
          from = arg.replace(/^FROM:<|>$/gi, "");
          return send("250 2.1.0 OK");
        case "RCPT":
          to = arg.replace(/^TO:<|>$/gi, "");
          if (to.startsWith("nobody@")) return send("550 5.1.1 The email account that you tried to reach does not exist");
          return send("250 2.1.5 OK");
        case "DATA":
          inData = true;
          data = "";
          return send("354 Go ahead");
        case "QUIT":
          send("221 2.0.0 closing connection");
          return socket.end();
        default:
          return send("502 5.5.1 Unrecognized command");
      }
    };
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        onLine(line);
      }
    });
    socket.on("error", () => {});
  };

  const server = opts.implicitTls
    ? tls.createServer({ cert: TEST_CERT, key: TEST_KEY }, (s) => { handle(s, true); s.write("220 fake.smtp ESMTP ready\r\n"); })
    : net.createServer((s) => { handle(s, false); s.write("220 fake.smtp ESMTP ready\r\n"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  state.port = (server.address() as net.AddressInfo).port;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}
