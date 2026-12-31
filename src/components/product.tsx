import { useState } from "react";
import type { FlowController, FlowState } from "../client/flow/controller";
import { ActivityTab } from "./activity";
import { BrandMark } from "./brand";
import { Landing } from "./onboarding";
import { TopBar, type ThemeMode } from "./shell";
import { ErrorNotice, Notice } from "./primitives";
import { Icon } from "./icons";
import { WalletPanel } from "./wallet-panel";
import { WithdrawForm } from "./withdraw-form";
import { WithdrawalFlow } from "./withdraw-flow";

type P = {
  state: FlowState;
  flow: FlowController;
  theme?: ThemeMode;
  onThemeChange?: (mode: ThemeMode) => void;
};
type Tab = "withdraw" | "activity" | "wallet";

const TABS: { id: Tab; label: string; icon: "arrowDown" | "list" | "wallet" }[] = [
  { id: "withdraw", label: "Withdraw", icon: "arrowDown" },
  { id: "activity", label: "Activity", icon: "list" },
  { id: "wallet", label: "Wallet", icon: "wallet" },
];

function AppView({ state, flow }: P) {
  const [tab, setTab] = useState<Tab>("withdraw");
  if (state.withdrawal) {
    return (
      <div className="app app-wide">
        <WithdrawalFlow state={state} flow={flow} />
      </div>
    );
  }
  const unfinished = state.resumable.filter((o) => o.wallet === state.wallet.contractId).length;
  return (
    <div className="app">
      <nav className="tabs" role="tablist" aria-label="Workspace">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className={`tab ${tab === t.id ? "is-on" : ""}`}
            onClick={() => setTab(t.id)}
          >
            <Icon name={t.icon} size={15} />
            <span>{t.label}</span>
            {t.id === "activity" && unfinished > 0 && (
              <span className="tab-count" aria-label={`${unfinished} unfinished`}>
                {unfinished}
              </span>
            )}
          </button>
        ))}
      </nav>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="stack">
        {state.wallet.error && <ErrorNotice error={state.wallet.error} />}
        {tab === "withdraw" && <WithdrawForm state={state} flow={flow} />}
        {tab === "activity" && <ActivityTab state={state} flow={flow} onStart={() => setTab("withdraw")} />}
        {tab === "wallet" && <WalletPanel state={state} flow={flow} />}
      </div>
    </div>
  );
}

/** Pure view of FlowState. The page wires it to the live controller; tests render it from state fixtures. */
export function ProductView({ state, flow, theme, onThemeChange }: P) {
  const ready = state.boot === "ready";
  const connected = ready && state.wallet.phase === "ready" && !!state.wallet.contractId;
  return (
    <>
      <TopBar state={state} flow={flow} theme={theme} onThemeChange={onThemeChange} />
      <main id="main">
        {state.boot === "loading" && (
          <div className="boot" role="status" aria-label="Loading Gangway">
            <BrandMark size={40} />
            <div className="boot-row">
              <span className="spinner" aria-hidden="true" />
              <span>Connecting to Stellar Testnet</span>
            </div>
          </div>
        )}
        {state.boot === "fatal" && state.fatal && (
          <div className="app">
            <Notice tone="bad" title={state.fatal.title}>
              <p>{state.fatal.message}</p>
              {state.fatal.hint && <p className="sub">{state.fatal.hint}</p>}
            </Notice>
          </div>
        )}
        {ready && !connected && <Landing state={state} flow={flow} />}
        {ready && connected && <AppView state={state} flow={flow} />}
      </main>
    </>
  );
}
