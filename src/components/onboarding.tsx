import type { FlowController, FlowState } from "../client/flow/controller";
import { short } from "../client/format";
import { CopyIconButton, ErrorNotice, More, Notice, Spinner, StatusLabel } from "./primitives";
import { Icon } from "./icons";

type P = { state: FlowState; flow: FlowController };

/** Live result of checking the selected anchor. Used on the welcome screen and in the wallet tab. */
export function AnchorStatus({ state, flow }: P) {
  const a = state.anchor;
  const configured = Boolean(a.caps?.displayName || state.choice.anchorId);
  const name = a.caps?.displayName || state.choice.anchorId || "Anchor connection";
  const tone = a.status === "ready" ? "good" : a.status === "checking" ? "info" : "warn";
  const label =
    a.status === "checking"
      ? "Checking"
      : a.status === "ready"
        ? "Verified"
        : a.status === "degraded"
          ? "Paused"
          : configured
            ? "Unavailable"
            : "Offline";

  return (
    <section className="anchor-status" aria-label="Anchor status">
      <div className="row between wrap">
        <div className="row gap-s">
          <Icon name="bank" size={16} />
          <strong>{name}</strong>
        </div>
        <StatusLabel tone={tone}>{label}</StatusLabel>
      </div>

      {a.status === "checking" && <Spinner label="Checking published anchor settings" />}

      {a.status === "ready" && (
        <p className="sub">
          Verified {a.caps?.homeDomain} for hosted {state.choice.assetCode} withdrawals.
        </p>
      )}

      {a.status === "degraded" && (
        <Notice tone="warn" title="Withdrawals paused">
          <ul className="plain-list">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </Notice>
      )}

      {a.status === "unreachable" && (
        <Notice
          tone="warn"
          title={a.error?.title ?? "Anchor unreachable"}
        >
          <p>Your wallet and funds are unaffected. Try again in a moment</p>
          {(a.error?.message || a.error?.hint) && (
            <More summary="Technical details">
              <p>{a.error?.message}</p>
              {a.error?.hint && <p className="sub">{a.error.hint}</p>}
            </More>
          )}
        </Notice>
      )}

      {(a.status === "degraded" || (a.status === "unreachable" && configured)) && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void flow.checkAnchor()}>
          <Icon name="refresh" size={14} />
          Check again
        </button>
      )}

      {a.caps && (
        <More summary="Verification details">
          <ul className="checks">
            {(
              [
                ["stellar.toml", a.caps.toml],
                ["Hosted withdrawals (SEP-24)", a.caps.sep24.evidence],
                ["Passkey sign-in (SEP-45)", a.caps.auth.sep45.evidence],
              ] as const
            ).map(([n, e]) => (
              <li key={n}>
                <span className={`st ${e.status === "confirmed" ? "ok" : e.status === "inconclusive" || e.status === "not_advertised" ? "mid" : "no"}`}>
                  {e.status === "confirmed" ? "Pass" : e.status === "inconclusive" ? "Untested" : e.status === "not_advertised" ? "N/A" : "Fail"}
                </span>
                <span>
                  <strong>{n}</strong> <span className="sub">{e.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </More>
      )}
    </section>
  );
}

export function PendingWallet({ state, flow }: P) {
  const w = state.wallet;
  return (
    <div className="stack">
      <div className="stack-s">
        <h2>Complete wallet setup</h2>
        <p className="sub">
          Your passkey exists, but deployment is not yet confirmed on Stellar Testnet. No new passkey is required.
        </p>
      </div>
      {w.contractId && (
        <div className="mono-box">
          <span className="mono" title={w.contractId}>{short(w.contractId, 10, 10)}</span>
          <CopyIconButton text={w.contractId} label="Copy wallet address" />
        </div>
      )}
      {w.reason && <p className="sub">{w.reason}</p>}
      {w.busy && <Spinner label={w.busy} />}
      {w.error && !w.busy && !["WALLET_DEPLOYMENT_PENDING", "WALLET_DEPLOYMENT_FAILED"].includes(w.error.code ?? "") && (
        <ErrorNotice error={w.error} />
      )}
      <button type="button" className="btn btn-primary btn-block btn-lg" disabled={!!w.busy} onClick={() => void flow.resumeWallet()}>
        {w.busy ? "Completing setup" : "Complete setup"}
      </button>
    </div>
  );
}

const STEPS = [
  { t: "Connect a passkey", d: "Your device secures the wallet. No seed phrase" },
  { t: "Enter an amount", d: "Pick an asset and enter an amount" },
  { t: "Review and approve", d: "Check destination, amount and memo" },
  { t: "Verify on the ledger", d: "Complete once the anchor confirms it" },
];

export function Landing({ state, flow }: P) {
  const w = state.wallet;
  const busy = !!w.busy;
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <h1>Withdraw from your passkey wallet.</h1>
          <p className="lead">
            Send test assets through a Stellar anchor to a bank or exchange. You approve every payment with your passkey.
          </p>
        </div>

        <div className="hero-frame">
          <div className="hero-card" id="start">
            {w.phase === "pending_deployment" ? (
              <PendingWallet state={state} flow={flow} />
            ) : (
              <div className="stack">
                <div className="stack-s">
                  <h2>Get started</h2>
                  <p className="sub">Use your fingerprint, face or device PIN. There is no seed phrase</p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-block btn-lg"
                  disabled={busy || state.anchor.status === "checking"}
                  onClick={() => void flow.createWallet()}
                >
                  <Icon name="plus" size={17} />
                  Create passkey wallet
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-block btn-lg"
                  disabled={busy}
                  onClick={() => void flow.connectWallet()}
                >
                  <Icon name="wallet" size={17} />
                  Connect existing wallet
                </button>
                {w.busy && <Spinner label={w.busy} />}
                {w.error && !busy && <ErrorNotice error={w.error} />}
                {state.anchor.status !== "ready" && <AnchorStatus state={state} flow={flow} />}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="band" aria-labelledby="how-h">
        <div className="band-in">
          <div className="band-head">
            <h2 id="how-h">How withdrawals work</h2>
            
          </div>
          <ol className="how">
            {STEPS.map((s, i) => (
              <li key={s.t}>
                <span className="step-no num">{i + 1}</span>
                <div>
                  <h3>{s.t}</h3>
                  <p>{s.d}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="band band-alt" aria-labelledby="relay-h">
        <div className="band-in relay-grid">
          <div className="stack">
            <h2 id="relay-h">Why a temporary relay is used</h2>
            <p>
              Anchors match payouts to an ordinary Stellar payment carrying a required memo. Because smart-contract wallets cannot attach that payment format directly, Gangway creates a single-use relay account in your browser.
            </p>
            <p>
              Your wallet funds the exact amount, the relay pays the anchor with its memo, and any remainder returns only to your wallet.
            </p>
          </div>
          <figure className="route" aria-label="Transfer route from passkey wallet through temporary relay to anchor">
            <div className="route-node">
              <span className="route-ic" aria-hidden="true"><Icon name="wallet" size={18} /></span>
              <div>
                <strong>Passkey wallet</strong>
                <span>Approves the transfer amount</span>
              </div>
            </div>
            <div className="route-link">
              <Icon name="arrowDown" size={14} />
              <span>Exact amount</span>
            </div>
            <div className="route-node route-node-mid">
              <span className="route-ic" aria-hidden="true"><Icon name="relay" size={18} /></span>
              <div>
                <strong>Temporary relay</strong>
                <span>Single-use key held in this browser</span>
              </div>
            </div>
            <div className="route-link">
              <Icon name="arrowDown" size={14} />
              <span>Payment with required memo</span>
            </div>
            <div className="route-node">
              <span className="route-ic" aria-hidden="true"><Icon name="bank" size={18} /></span>
              <div>
                <strong>Anchor</strong>
                <span>Matches the memo and completes payout</span>
              </div>
            </div>
          </figure>
        </div>
      </section>
    </>
  );
}
