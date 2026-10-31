/**
 * encryption.ts — Encrypt sensitive integration credentials at rest, and sign
 * unsubscribe tokens.
 *
 * OAuth access/refresh tokens are stored as AES-256-GCM ciphertext:
 *   "v1:<ivBase64>:<authTagBase64>:<ciphertextBase64>"
 * GCM is authenticated encryption, so tampered ciphertext fails to decrypt.
 * The key is derived from APP_SECRET (env var), never stored in the database.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config";

const key = () => createHash("sha256").update(`enc:${config.APP_SECRET}`).digest();

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(payload: string): string {
  const [version, iv, tag, data] = payload.split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Unsupported encrypted payload.");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** HMAC signature used for unsubscribe links (no database lookup needed to verify). */
export function sign(value: string): string {
  return createHmac("sha256", `sig:${config.APP_SECRET}`).update(value).digest("base64url").slice(0, 32);
}

export function verifySignature(value: string, signature: string): boolean {
  const expected = Buffer.from(sign(value));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
