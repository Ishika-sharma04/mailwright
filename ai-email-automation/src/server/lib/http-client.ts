/**
 * http-client.ts — fetch() with a timeout and an honest error classification
 * used by AI and email provider adapters.
 *
 * A connection that never opened (DNS failure, connection refused) definitely
 * did not deliver anything. A TIMEOUT after the request was sent is ambiguous:
 * the provider may have processed it. Callers use `NetworkFailure.ambiguous` to
 * decide whether an automatic retry is safe.
 */
export class NetworkFailure extends Error {
  constructor(message: string, public readonly ambiguous: boolean) {
    super(message);
    this.name = "NetworkFailure";
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    if (e.name === "AbortError") throw new NetworkFailure(`Request to ${new URL(url).host} timed out after ${timeoutMs} ms.`, true);
    const code = e.cause?.code ?? "";
    const neverConnected = ["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code);
    throw new NetworkFailure(`Network error contacting ${new URL(url).host}: ${code || e.message}`, !neverConnected);
  } finally {
    clearTimeout(timer);
  }
}
