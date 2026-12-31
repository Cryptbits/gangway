import { useEffect, useRef, useState } from "react";
import type { FlowController, FlowState } from "../client/flow/controller";
import { short } from "../client/format";
import { GangwayLogo } from "./brand";
import { Icon } from "./icons";
import { CopyButton } from "./primitives";

export type ThemeMode = "system" | "light" | "dark";

type P = {
  state: FlowState;
  flow: FlowController;
  theme?: ThemeMode;
  onThemeChange?: (mode: ThemeMode) => void;
};

export function NetworkPill({ state }: { state: FlowState }) {
  const n = state.network;
  const label = n.status === "online" ? "Testnet" : n.status === "offline" ? "Disconnected" : "Connecting";
  const title =
    n.status === "online" && n.ledger !== undefined
      ? `Stellar Testnet, latest ledger ${n.ledger.toLocaleString("en-US")}. Test network only.`
      : n.status === "offline"
        ? "Can’t reach the Stellar Testnet RPC."
        : "Checking Stellar Testnet connection.";
  return (
    <span className={`net-status net-${n.status}`} title={title}>
      <span className="dot" aria-hidden="true" />
      <span className="net-label">{label}</span>
    </span>
  );
}

const THEME_OPTIONS: { id: ThemeMode; label: string; icon: "monitor" | "sun" | "moon" }[] = [
  { id: "system", label: "System", icon: "monitor" },
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
];

function ThemeMenu({ theme, onChange }: { theme: ThemeMode; onChange: (mode: ThemeMode) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = THEME_OPTIONS.find((o) => o.id === theme) ?? THEME_OPTIONS[0]!;

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className="icon-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Appearance: ${current.label}`}
        title={`Appearance: ${current.label}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name={current.icon} size={16} />
      </button>
      {open && (
        <div className="menu-pop menu-pop-sm" role="menu" aria-label="Appearance">
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="menuitemradio"
              aria-checked={theme === opt.id}
              className={`btn btn-menu ${theme === opt.id ? "is-selected" : ""}`}
              onClick={() => {
                onChange(opt.id);
                setOpen(false);
              }}
            >
              <Icon name={opt.icon} size={15} />
              <span className="menu-label">{opt.label}</span>
              {theme === opt.id && <Icon name="check" size={14} className="menu-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function WalletMenu({ state, flow }: { state: FlowState; flow: FlowController }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const addr = state.wallet.contractId!;
  const explorer = state.cfg?.explorerBase;

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className="wallet-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Passkey wallet ${short(addr, 4, 4)}`}
        onClick={() => setOpen(!open)}
      >
        <Icon name="wallet" size={15} />
        <span className="mono">{short(addr, 4, 4)}</span>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          <div className="menu-head">
            <span className="sub">Passkey wallet</span>
            <span className="mono wrap-any">{addr}</span>
          </div>
          <CopyButton text={addr} label="Copy address" className="btn-menu" />
          {explorer && (
            <a role="menuitem" className="btn btn-menu" href={`${explorer}/contract/${addr}`} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={15} />
              View on explorer
            </a>
          )}
          <button
            type="button"
            role="menuitem"
            className="btn btn-menu btn-danger-text"
            onClick={() => { setOpen(false); void flow.disconnect(); }}
          >
            <Icon name="logout" size={15} />
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

export function TopBar({ state, flow, theme, onThemeChange }: P) {
  const connected = state.boot === "ready" && state.wallet.phase === "ready" && !!state.wallet.contractId;
  return (
    <header className="topbar">
      <div className="topbar-in">
        <a href="/" className="logo-link" aria-label="Gangway home">
          <GangwayLogo size={26} />
        </a>
        <div className="topbar-right">
          {(connected || state.network.status !== "online") && <NetworkPill state={state} />}
          {theme && onThemeChange && <ThemeMenu theme={theme} onChange={onThemeChange} />}
          {connected && <WalletMenu state={state} flow={flow} />}
        </div>
      </div>
    </header>
  );
}
