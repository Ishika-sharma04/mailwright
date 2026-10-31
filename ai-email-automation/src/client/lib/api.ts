/**
 * api.ts — The browser's only way to talk to the server.
 *
 * - Sends cookies (session) automatically; never stores tokens in JS.
 * - Adds `X-Requested-With: fetch`, which the server requires on every
 *   state-changing request (CSRF protection).
 * - Unwraps `{ data }` responses and turns `{ error }` responses into ApiError,
 *   so pages can show the server's human-readable message.
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

// The single place where the browser calls the server. Steps:
//  1. fetch() with the session cookie (credentials: same-origin) and the CSRF header
//  2. parse the JSON reply
//  3. on { error } → throw ApiError with the server's message (pages show it to the user)
//  4. on success → return the `data` part
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { "X-Requested-With": "fetch", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Cannot reach the server. Check that it is running and try again.");
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload || "error" in payload) {
    const e = payload?.error ?? {};
    // Session expired: tell AuthProvider, which switches the app to the signed-out state.
    if (res.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("auth:expired"));
    throw new ApiError(res.status, e.code ?? "ERROR", e.message ?? `Request failed (${res.status}).`, e.details);
  }
  return payload.data as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

// Build "?a=1&b=2" from an object, skipping empty values. Used for filters and search.
export const qs = (params: Record<string, string | number | undefined | null | false>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
