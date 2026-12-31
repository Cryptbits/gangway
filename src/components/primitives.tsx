import { useEffect, useRef, useState, type ReactNode } from "react";
import type { UiError } from "../client/flow/errors";
import { short } from "../client/format";
import { GangwayLogo } from "./brand";
import { Icon } from "./icons";

export function Logo({ size = 26 }: { size?: number }) {
  return <GangwayLogo size={size} />;
}

export function Spinner({ label, className = "" }: { label: string; className?: string }) {
  return (
    <div className={`spin-row ${className}`} role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Notice({ tone, title, children }: { tone: "warn" | "bad" | "good" | "info"; title?: string; children?: ReactNode }) {
  const icon = tone === "good" ? "check" : tone === "info" ? "clock" : "alert";
  return (
    <div className={`notice notice-${tone}`} role={tone === "bad" ? "alert" : "status"}>
      <Icon name={icon} size={18} className="notice-ic" />
      <div className="notice-body">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
    </div>
  );
}

export function ErrorNotice({ error, onRetry, retryLabel = "Try again" }: { error: UiError; onRetry?: () => void; retryLabel?: string }) {
  return (
    <Notice tone="bad" title={error.title}>
      <p>{error.message}</p>
      {error.hint && <p className="sub">{error.hint}</p>}
      {error.retryable && onRetry && (
        <p className="notice-action">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>{retryLabel}</button>
        </p>
      )}
    </Notice>
  );
}

/** Unboxed semantic status label (always dot + explicit text, zero candy-pill clutter). */
export function StatusLabel({ tone, children }: { tone: "good" | "warn" | "bad" | "info"; children: ReactNode }) {
  return <span className={`status-label status-${tone}`}>{children}</span>;
}

export function CopyButton({ text, label = "Copy", className = "btn-ghost btn-sm" }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`btn ${className}`}
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      <Icon name={done ? "check" : "copy"} size={15} />
      {done ? "Copied" : label}
    </button>
  );
}

/** Compact icon-only copy affordance for ticket values and terminal commands. */
export function CopyIconButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`copy-inline ${done ? "is-copied" : ""}`}
      aria-label={done ? `${label} copied` : label}
      title={done ? "Copied" : label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      <Icon name={done ? "check" : "copy"} size={15} />
    </button>
  );
}

export function TxLink({ explorer, hash, label }: { explorer: string; hash: string; label?: string }) {
  return (
    <a className="txlink" href={`${explorer}/tx/${hash}`} target="_blank" rel="noopener noreferrer">
      {label ?? short(hash, 8, 8)}
      <Icon name="external" size={13} />
    </a>
  );
}

/** Real logos only where the code has one; every other test asset gets a neutral token mark. */
const LOGOS: Record<string, string> = { XLM: "/tokens/xlm.svg", USDC: "/tokens/usdc.svg" };

export function Coin({ code, size = 36 }: { code: string; size?: number }) {
  const [failed, setFailed] = useState<string>();
  const src = LOGOS[code];
  const style = { width: size, height: size };
  if (src && failed !== src)
    return <img className={`coin coin-img coin-${code.toLowerCase()}`} style={style} src={src} alt="" onError={() => setFailed(src)} />;
  return (
    <span className="coin coin-fallback" style={{ ...style, fontSize: Math.max(8, Math.round(size * 0.28)) }} aria-hidden="true">
      {code.slice(0, 4)}
    </span>
  );
}

/** Dialog that is a centred modal on desktop and a bottom sheet on phones. Closes on Escape and backdrop click. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = "";
      prev?.focus();
    };
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Small disclosure used for progressive disclosure without cluttering the main path. */
export function More({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="more">
      <summary>
        <span>{summary}</span>
        <Icon name="chevron" size={16} />
      </summary>
      <div className="more-body">{children}</div>
    </details>
  );
}
