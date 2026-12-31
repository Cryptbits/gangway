import type { NextConfig } from "next";

const origin = (u?: string) => { try { return u ? new URL(u).origin : ""; } catch { return ""; } };
/**
 * smart-account-kit looks up wallet candidates for credentials it doesn't hold locally (new browser/profile) via its
 * default testnet indexer. Without this origin the browser's CSP silently blocks that read-only lookup and
 * "connect existing wallet" fails on any profile that lacks the stored credential.
 */
export const KIT_TESTNET_INDEXER_ORIGIN = "https://testnet.mercurydata.app";
const connect = [
  "'self'", KIT_TESTNET_INDEXER_ORIGIN, origin(process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL), origin(process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL),
  origin(process.env.NEXT_PUBLIC_FRIENDBOT_URL), origin(process.env.NEXT_PUBLIC_API_BASE),
].filter(Boolean).join(" ");
const dev = process.env.NODE_ENV !== "production";

// 'unsafe-inline' for scripts is required by Next's bootstrap without a nonce middleware (documented hardening item).
const csp = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", `connect-src ${connect}${dev ? " ws:" : ""}`, "frame-src 'none'", "object-src 'none'",
  "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "Content-Security-Policy", value: csp },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Permissions-Policy", value: "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ] }];
  },
};
export default config;
