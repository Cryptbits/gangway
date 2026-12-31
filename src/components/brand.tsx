/**
 * Gangway Brand Identity
 * A sloping deck with two posts and a rope rail, for a secure, controlled crossing
 * from a smart-account wallet to a financial anchor. Optically balanced for 16px
 * favicon, navigation lockup, and splash contexts.
 */

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="8" fill="var(--brand-bg)" />
      <path d="M4.5 26.5L27.5 17" stroke="var(--brand-fg)" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M10 24.2V10.5M22 19.3V5.5" stroke="var(--brand-fg)" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M10 13Q17.5 16.5 22 8" stroke="var(--brand-fg)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function GangwayLogo({ size = 26, compact = false }: { size?: number; compact?: boolean }) {
  return (
    <span className="logo">
      <BrandMark size={size} />
      {!compact && <span className="logo-word">Gangway</span>}
    </span>
  );
}
