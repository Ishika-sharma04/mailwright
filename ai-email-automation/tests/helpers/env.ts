/**
 * env.ts — MUST be the first import in every test file.
 * Sets a safe, isolated environment before the app's config module loads:
 * in-memory database, mock AI, no .env file, no rate limits, no real secrets.
 * Tests can never send real email: only the mock provider is ever connected.
 */
process.env.NODE_ENV = "test";
process.env.SKIP_DOTENV = "1";
process.env.APP_SECRET = "test-secret-test-secret-test-secret-123456";
process.env.APP_URL = "http://localhost:3999";
process.env.DATABASE_PATH = ":memory:";
process.env.AI_PROVIDER = "mock";
process.env.EMBEDDED_WORKER = "false";
process.env.DISABLE_RATE_LIMIT = "1";
process.env.WEBHOOK_SECRET = "whsec_test";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.MICROSOFT_CLIENT_ID;
delete process.env.RESEND_API_KEY;
export {};
