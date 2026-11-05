/**
 * oauth.ts — OAuth 2.0 (authorization code + PKCE) for Gmail and Microsoft 365.
 *
 * FLOW:
 *  1. startOAuth() creates a random `state` + PKCE verifier, stores them in
 *     oauth_states (10-minute expiry) and returns the provider's consent URL.
 *  2. The provider redirects to APP_URL/api/senders/oauth/<provider>/callback.
 *     The callback URL is built ONLY from our configured APP_URL — never from a
 *     request parameter — so it cannot be redirected to an attacker's site.
 *  3. completeOAuth() checks `state` (CSRF protection; single use), exchanges
 *     the code for tokens, then VERIFIES the mailbox by calling the provider's
 *     profile endpoint. Only after that succeeds is the account "connected".
 *  4. Tokens are encrypted with AES-256-GCM before being stored.
 *
 * We never ask for, receive or store the user's email password.
 */
import { createHash, randomBytes } from "node:crypto";
import { config } from "../config";
import { exec, one } from "../db/database";
import { AppError, badRequest } from "../lib/errors";
import { fetchWithTimeout } from "../lib/http-client";
import { nowIso } from "../lib/ids";
import { decryptSecret, encryptSecret } from "../crypto/encryption";
import { ProviderError, type SenderAccountRecord } from "./provider";

type OAuthProvider = "gmail" | "microsoft";

interface OAuthSpec {
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientId: () => string | undefined;
  clientSecret: () => string | undefined;
  extraAuthParams: Record<string, string>;
  /** Returns the verified mailbox address for the token. */
  fetchProfile: (accessToken: string) => Promise<{ email: string; name: string }>;
}

const SPECS: Record<OAuthProvider, OAuthSpec> = {
  gmail: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // gmail.send to send; gmail.readonly to detect replies for follow-up stop rules.
    scopes: ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly", "openid", "email", "profile"],
    clientId: () => config.GOOGLE_CLIENT_ID,
    clientSecret: () => config.GOOGLE_CLIENT_SECRET,
    extraAuthParams: { access_type: "offline", prompt: "consent" },
    fetchProfile: async (token) => {
      const res = await fetchWithTimeout("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${token}` } }, 15000);
      if (!res.ok) throw new AppError(502, "OAUTH_VERIFY_FAILED", `Could not verify the Gmail mailbox (${res.status}).`);
      const body = (await res.json()) as { emailAddress?: string };
      if (!body.emailAddress) throw new AppError(502, "OAUTH_VERIFY_FAILED", "Gmail did not return a mailbox address.");
      return { email: body.emailAddress, name: "" };
    },
  },
  microsoft: {
    authUrl: `https://login.microsoftonline.com/${config.MICROSOFT_TENANT}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${config.MICROSOFT_TENANT}/oauth2/v2.0/token`,
    scopes: ["offline_access", "User.Read", "Mail.Send", "Mail.Read"],
    clientId: () => config.MICROSOFT_CLIENT_ID,
    clientSecret: () => config.MICROSOFT_CLIENT_SECRET,
    extraAuthParams: { response_mode: "query" },
    fetchProfile: async (token) => {
      const res = await fetchWithTimeout("https://graph.microsoft.com/v1.0/me", { headers: { Authorization: `Bearer ${token}` } }, 15000);
      if (!res.ok) throw new AppError(502, "OAUTH_VERIFY_FAILED", `Could not verify the Microsoft mailbox (${res.status}).`);
      const body = (await res.json()) as { mail?: string; userPrincipalName?: string; displayName?: string };
      const email = body.mail ?? body.userPrincipalName;
      if (!email) throw new AppError(502, "OAUTH_VERIFY_FAILED", "Microsoft did not return a mailbox address.");
      return { email, name: body.displayName ?? "" };
    },
  },
};

export const isOAuthConfigured = (p: OAuthProvider) => Boolean(SPECS[p].clientId() && SPECS[p].clientSecret());

/** The ONLY redirect URI we ever use — derived from server configuration. */
export const callbackUrl = (p: OAuthProvider) => new URL(`/api/senders/oauth/${p}/callback`, config.APP_URL).toString();

export function startOAuth(userId: string, provider: OAuthProvider): string {
  const spec = SPECS[provider];
  if (!isOAuthConfigured(provider)) {
    throw new AppError(400, "PROVIDER_NOT_CONFIGURED", `${provider} OAuth is not configured on this server. See README → "Email providers".`);
  }
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  exec("DELETE FROM oauth_states WHERE expires_at < ?", [nowIso()]);
  exec("INSERT INTO oauth_states (state, user_id, provider, code_verifier, expires_at) VALUES (?, ?, ?, ?, ?)", [
    state,
    userId,
    provider,
    encryptSecret(verifier),
    new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  ]);
  const params = new URLSearchParams({
    client_id: spec.clientId()!,
    redirect_uri: callbackUrl(provider),
    response_type: "code",
    scope: spec.scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...spec.extraAuthParams,
  });
  return `${spec.authUrl}?${params}`;
}

export interface OAuthResult {
  userId: string;
  email: string;
  name: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  scopes: string[];
}

export async function completeOAuth(provider: OAuthProvider, code: string, state: string): Promise<OAuthResult> {
  const row = one<{ user_id: string; code_verifier: string; expires_at: string; provider: string }>(
    "SELECT * FROM oauth_states WHERE state = ?",
    [state],
  );
  // Single use: delete immediately whether or not the rest succeeds.
  exec("DELETE FROM oauth_states WHERE state = ?", [state]);
  if (!row || row.provider !== provider || new Date(row.expires_at) < new Date()) {
    throw badRequest("This connection link has expired or is invalid. Please start the connection again.");
  }
  const spec = SPECS[provider];
  const res = await fetchWithTimeout(
    spec.tokenUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl(provider),
        client_id: spec.clientId()!,
        client_secret: spec.clientSecret()!,
        code_verifier: decryptSecret(row.code_verifier),
      }),
    },
    15000,
  );
  if (!res.ok) throw new AppError(502, "OAUTH_EXCHANGE_FAILED", `The provider rejected the authorization code (${res.status}).`);
  const tok = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
  const profile = await spec.fetchProfile(tok.access_token);
  return {
    userId: row.user_id,
    email: profile.email,
    name: profile.name,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token ?? null,
    expiresAt: new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString(),
    scopes: (tok.scope ?? spec.scopes.join(" ")).split(/\s+/),
  };
}

/** Return a valid access token, refreshing (and re-encrypting) it when expired. */
export async function getAccessToken(account: SenderAccountRecord): Promise<string> {
  if (!account.accessTokenEnc) throw new ProviderError("auth", "Sender account has no stored authorization. Reconnect it.");
  const expiresSoon = !account.tokenExpiresAt || new Date(account.tokenExpiresAt).getTime() - Date.now() < 60_000;
  if (!expiresSoon) return decryptSecret(account.accessTokenEnc);
  if (!account.refreshTokenEnc || (account.provider !== "gmail" && account.provider !== "microsoft")) {
    throw new ProviderError("auth", "Authorization expired and cannot be refreshed. Reconnect the sender account.");
  }
  const spec = SPECS[account.provider];
  const res = await fetchWithTimeout(
    spec.tokenUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: decryptSecret(account.refreshTokenEnc),
        client_id: spec.clientId() ?? "",
        client_secret: spec.clientSecret() ?? "",
      }),
    },
    15000,
  );
  if (!res.ok) throw new ProviderError(res.status >= 500 ? "temporary" : "auth", `Token refresh failed (${res.status}). Reconnect the sender account.`);
  const tok = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
  const expiresAt = new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString();
  exec(
    "UPDATE sender_accounts SET access_token_enc = ?, refresh_token_enc = COALESCE(?, refresh_token_enc), token_expires_at = ?, updated_at = ? WHERE id = ?",
    [encryptSecret(tok.access_token), tok.refresh_token ? encryptSecret(tok.refresh_token) : null, expiresAt, nowIso(), account.id],
  );
  return tok.access_token;
}

// ------------------------------------------------------- setup check (admin) ---

export interface SetupStep { name: string; ok: boolean; detail: string }

/** Google's error pages carry the reason base64-encoded in ?authError=…; pull the readable text out. */
function googleAuthError(location: string): string | null {
  const raw = new URL(location, "https://accounts.google.com").searchParams.get("authError");
  if (!raw) return null;
  const text = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
  const parts = text.split(/[\x00-\x1f]+/).map((s) => s.replace(/[^\x20-\x7e]/g, "").trim()).filter((s) => s.length > 3);
  return parts.slice(0, 2).join(": ") || "unknown error";
}

/**
 * Ask Google whether this server's Gmail sign-in settings work, without signing
 * anyone in: (1) values present and well-formed, (2) the consent page accepts the
 * client ID and redirect URI, (3) the token endpoint accepts the client secret
 * (a dummy code must fail with "invalid_grant", not "invalid_client").
 * Secrets are never returned; the client ID is shown shortened.
 */
export async function checkGoogleSetup(): Promise<{ ok: boolean; redirectUri: string; appUrl: string; clientIdPreview: string; steps: SetupStep[] }> {
  const id = config.GOOGLE_CLIENT_ID ?? "";
  const secret = config.GOOGLE_CLIENT_SECRET ?? "";
  const redirectUri = callbackUrl("gmail");
  const steps: SetupStep[] = [];
  const clientIdPreview = id ? `${id.slice(0, 10)}…${id.slice(-28)}` : "(not set)";

  steps.push({ name: "Settings present", ok: Boolean(id && secret), detail: id && secret ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set." : `Missing on the server: ${[!id && "GOOGLE_CLIENT_ID", !secret && "GOOGLE_CLIENT_SECRET"].filter(Boolean).join(" and ")}. Add them in Render → Environment.` });
  const idProblem = !id ? "" : /\s|["']/.test(id) ? "contains spaces or quotes — paste only the ID itself" : id.startsWith("GOCSPX-") ? "is the client SECRET — the ID ends with .apps.googleusercontent.com" : !id.endsWith(".apps.googleusercontent.com") ? "does not end with .apps.googleusercontent.com — copy the Client ID again" : "";
  const secretProblem = !secret ? "" : /\s|["']/.test(secret) ? "contains spaces or quotes" : secret.endsWith(".apps.googleusercontent.com") ? "is the client ID — the secret starts with GOCSPX-" : "";
  if (id || secret) steps.push({ name: "Values look right", ok: !idProblem && !secretProblem, detail: [idProblem && `GOOGLE_CLIENT_ID ${idProblem}.`, secretProblem && `GOOGLE_CLIENT_SECRET ${secretProblem}.`].filter(Boolean).join(" ") || "Format is correct." });
  if (!/^https:\/\//.test(config.APP_URL)) steps.push({ name: "APP_URL", ok: false, detail: `APP_URL is "${config.APP_URL}". On Render set it to your site address, e.g. https://mailwright.onrender.com (Google needs https).` });

  if (id && !idProblem) {
    const url = `${SPECS.gmail.authUrl}?${new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: "code", scope: SPECS.gmail.scopes.join(" "), access_type: "offline" })}`;
    try {
      const res = await fetchWithTimeout(url, { redirect: "manual" }, 15000);
      const location = res.headers.get("location") ?? "";
      const err = location ? googleAuthError(location) : null;
      const hint = !err ? "" : /invalid_client/i.test(err) ? " Google doesn't know this Client ID: copy it again from Google Cloud → Clients, and check it is from the same project." : /redirect_uri/i.test(err) ? ` Add exactly ${redirectUri} under "Authorised redirect URIs" in the Google client and save (it can take a few minutes).` : "";
      steps.push({ name: "Client ID and redirect URI", ok: !err && res.status < 400, detail: err ? `Google said: ${err.replace(/\.+$/, "")}.${hint}` : res.status >= 400 ? `Google answered ${res.status}.` : "Google accepts the Client ID and the redirect URI." });
    } catch (e) {
      steps.push({ name: "Client ID and redirect URI", ok: false, detail: `Could not reach Google: ${(e as Error).message}` });
    }
  }
  if (id && secret && !idProblem && !secretProblem) {
    try {
      const res = await fetchWithTimeout(SPECS.gmail.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: "setup-check", client_id: id, client_secret: secret, redirect_uri: redirectUri }),
      }, 15000);
      const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
      const ok = body.error === "invalid_grant"; // the dummy code is rejected, which proves the ID + secret were accepted
      steps.push({ name: "Client secret", ok, detail: ok ? "Google accepts the client secret." : `Google said: ${body.error ?? res.status}${body.error_description ? ` (${body.error_description})` : ""}. Copy the secret again (Google Cloud → Clients → your client → Add secret if it is hidden).` });
    } catch (e) {
      steps.push({ name: "Client secret", ok: false, detail: `Could not reach Google: ${(e as Error).message}` });
    }
  }
  return { ok: steps.every((s) => s.ok), redirectUri, appUrl: config.APP_URL, clientIdPreview, steps };
}
