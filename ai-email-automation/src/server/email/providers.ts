/**
 * providers.ts — Registry mapping a sender account's provider id to its adapter.
 * To add a provider: implement EmailProvider and add it to this map.
 */
import { mockProvider } from "./mock-provider";
import { gmailProvider, microsoftProvider, resendProvider } from "./real-providers";
import { smtpProvider } from "./smtp-provider";
import { appsScriptProvider } from "./apps-script-provider";
import type { EmailProvider, ProviderId } from "./provider";

export const PROVIDERS: Record<ProviderId, EmailProvider> = {
  mock: mockProvider,
  gmail: gmailProvider,
  microsoft: microsoftProvider,
  resend: resendProvider,
  smtp: smtpProvider,
  apps_script: appsScriptProvider,
};

export const getProvider = (id: ProviderId): EmailProvider => PROVIDERS[id];
