import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";

// Bundled (SIL OFL) so the strict CSP stays `font-src 'self'` and nothing loads from a third party.
const sans = localFont({ src: "./fonts/DMSans-latin.woff2", variable: "--font-sans", display: "swap", weight: "100 1000" });

export const metadata = {
  title: "Gangway: withdraw from your passkey wallet",
  description: "Withdraw from a Stellar passkey smart wallet to a bank or exchange through an anchor, with every step verified on the ledger. Testnet only.",
};
export const viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f2f4f8" }, { media: "(prefers-color-scheme: dark)", color: "#090f1f" }] };

// Applies a saved light/dark choice before first paint, so the page never flashes the other theme.
const themeBoot = `try{var t=localStorage.getItem("gangway.theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (<html lang="en" className={sans.variable} suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: themeBoot }} /></head><body><a className="skip" href="#main">Skip to content</a>{children}</body></html>);
}
