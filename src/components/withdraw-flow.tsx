import { useState } from "react";
import type { FlowController, FlowState, WithdrawalView } from "../client/flow/controller";
import { STATE_COPY } from "../client/flow/errors";
import { evidenceSummary } from "../client/flow/evidence";
import { progressFor, showsReturn, type ProgressStep } from "../client/flow/progress";
import { screenFor } from "../client/flow/screens";
import { fmt, fmtGrouped, short } from "../client/format";
import { EvidenceTrail } from "./evidence";
import { Icon } from "./icons";
import { CopyButton, CopyIconButton, ErrorNotice, Notice, Spinner, TxLink } from "./primitives";

type P = { state: FlowState; flow: FlowController };
type WP = { w: WithdrawalView; flow: FlowController };

// ------------------------------------------------------------------------------------------------ progress rail
function StepMark({ s }: { s: ProgressStep["status"] }) {
  if (s === "done") return <span className="mark mark-done"><Icon name="check" size={13} /></span>;
  if (s === "failed") return <span className="mark mark-failed"><Icon name="alert" size={13} /></span>;
  if (s === "active") return <span className="mark mark-active" aria-hidden="true"><span /></span>;
  return <span className="mark mark-pending" aria-hidden="true" />;
}

function ProgressRail({ w, explorer, wallet }: { w: WithdrawalView; explorer: string; wallet?: string }) {
  const steps = progressFor(w.op);
  const ev = w.op.evidence;
  const extra = showsReturn(w.op.state, ev);
  const cur = steps.findIndex((s) => s.status === "active" || s.status === "failed");
  const idx = cur === -1 ? steps.length : cur + 1;
  const ins = w.op.instructions;
  const code = ins?.asset.code ?? "";
  const stopped = steps.some((s) => s.status === "failed");

  return (
    <>
      <div className="rail-mini" aria-label="Progress">
        <div className="rail-mini-bar" aria-hidden="true">
          {steps.map((s) => <i key={s.id} className={`seg seg-${s.status}`} />)}
        </div>
        <p className="num">
          <strong>{cur === -1 && w.op.state === "COMPLETE" ? "Complete" : `Step ${idx} of ${steps.length}`}</strong>
          {cur !== -1 && ` · ${steps[cur]!.title}`}
        </p>
      </div>

      <section className="panel rail" aria-label="Withdrawal progress">
        <header className="rail-head">
          <h2>{stopped ? "Withdrawal stopped" : w.op.state === "COMPLETE" ? "Withdrawal complete" : "Your withdrawal"}</h2>
          <p className="rail-amount num">
            {fmtGrouped(ins?.amount ?? w.amount)}
            {code && <> <span>{code}</span></>}
          </p>
        </header>

        <ol className="rail-list">
          {steps.map((s) => (
            <li key={s.id} className={`rail-step is-${s.status}`} aria-current={s.status === "active" ? "step" : undefined}>
              <StepMark s={s.status} />
              <div>
                <strong>{s.title}</strong>
                {s.detail && <span className="sub">{s.detail}</span>}
                {s.txHash && <TxLink explorer={explorer} hash={s.txHash} />}
              </div>
            </li>
          ))}
          {extra && (
            <li className={`rail-step is-${ev.sweepTxHash ? "done" : "active"}`}>
              <StepMark s={ev.sweepTxHash ? "done" : "active"} />
              <div>
                <strong>Return leftover funds</strong>
                <span className="sub">
                  {ev.sweepTxHash ? "Returned to your wallet, confirmed on-chain." : "Funds remain in the relay. Your decision."}
                </span>
                {ev.sweepTxHash && <TxLink explorer={explorer} hash={ev.sweepTxHash} />}
              </div>
            </li>
          )}
        </ol>

        <div className="rail-foot">
          <dl className="facts compact">
            <div><dt>Gangway</dt><dd>{STATE_COPY[w.op.state]?.label ?? w.op.state}</dd></div>
            <div><dt>Anchor</dt><dd>{w.op.anchorStatus ? w.op.anchorStatus.replaceAll("_", " ") : "Not reported yet"}</dd></div>
          </dl>
          {(ev.fundingTxHash || ev.paymentTxHash || ev.sweepTxHash) && (
            <CopyButton
              className="btn-secondary btn-sm btn-block"
              label="Copy evidence summary"
              text={evidenceSummary({ op: w.op, wallet, relay: w.relay, timeline: w.timeline, explorer })}
            />
          )}
        </div>
      </section>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ steps
function SaveCode({ w, flow }: WP) {
  const [ok, setOk] = useState(false);
  return (
    <section className="panel stack" aria-labelledby="code-h">
      <div className="stack-s">
        <h2 id="code-h">Save your recovery code</h2>
        <p className="sub">
          This code unlocks the temporary relay if your session is interrupted. <strong>Shown once only. Gangway cannot recover it for you.</strong>
        </p>
      </div>
      <div className="code-box" aria-label="Recovery code">
        <span className="mono">{w.recoveryCode}</span>
      </div>
      <div className="row gap-s wrap">
        <CopyButton text={w.recoveryCode!} label="Copy code" className="btn-secondary btn-sm" />
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void flow.downloadRecoveryFile()}>
          <Icon name="download" size={15} />
          Download encrypted file
        </button>
      </div>
      <label className={`check check-card ${ok ? "is-checked" : ""}`}>
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        <span>I&rsquo;ve saved this code somewhere safe, like a password manager.</span>
      </label>
      <button type="button" className="btn btn-primary btn-block btn-lg" disabled={!ok} onClick={() => flow.acknowledgeRecovery()}>
        Continue to the anchor
      </button>
      <p className="fine center">No funds have moved yet. The anchor opens in a new window.</p>
    </section>
  );
}

function AnchorStep({ w, flow }: WP) {
  return (
    <section className="panel stack" aria-labelledby="anc-h">
      <div className="stack-s">
        <h2 id="anc-h">Finish in the anchor&rsquo;s window</h2>
        <p className="sub">
          Complete any details the anchor requires and choose where your payout goes. Gangway watches for its payment instructions and brings you back here to review them.
        </p>
      </div>
      <Spinner label={`Waiting for the anchor${w.op.anchorStatus ? ` (${w.op.anchorStatus.replaceAll("_", " ")})` : ""}…`} />
      <div className="row gap-s wrap">
        <button type="button" className="btn btn-primary" onClick={() => flow.reopenAnchorWindow()}>
          <Icon name="external" size={16} />
          Open anchor window
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => void flow.refresh()}>
          Check now
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void flow.cancelBeforeFunding()}>
          Cancel withdrawal
        </button>
      </div>
      <p className="fine">Cancelling now moves no funds. Your recovery code stays valid until the withdrawal closes.</p>
    </section>
  );
}

/** The review ticket: every value the payment will use, in full. This is what user approval binds to. */
function Review({ w, flow }: WP) {
  const [ok, setOk] = useState(false);
  const ins = w.op.instructions;
  if (!ins) {
    return (
      <section className="panel">
        <Spinner label="Waiting for the anchor's payment instructions…" />
      </section>
    );
  }
  return (
    <section className="stack-l view-in" aria-labelledby="rev-h">
      <div className="ticket-shell">
        <div className="ticket">
          <div className="ticket-top">
            <div className="ticket-head-row">
              <h2 id="rev-h" className="ticket-kicker">Payment instructions</h2>
              <span className="ticket-net">Stellar Testnet</span>
            </div>
            <div className="ticket-amount num">
              {fmtGrouped(ins.amount)}{" "}
              <span>{ins.asset.code}</span>
            </div>
          </div>
          <div className="ticket-tear" aria-hidden="true" />
          <dl className="ticket-rows">
            <div>
              <dt>Destination</dt>
              <dd>
                <div className="ticket-value-row">
                  <span className="mono wrap-any">{ins.anchorAccount}</span>
                  <CopyIconButton text={ins.anchorAccount} label="Copy anchor destination" />
                </div>
              </dd>
            </div>
            <div className="memo-row">
              <dt>Memo ({ins.memoType}, required)</dt>
              <dd>
                <div className="memo-wrap">
                  <span className="memo">{ins.memo}</span>
                  <CopyIconButton text={ins.memo} label="Copy anchor memo" />
                </div>
              </dd>
            </div>
            <div>
              <dt>Asset</dt>
              <dd>
                <div>
                  <strong>{ins.asset.code}</strong> <span className="sub">issued by</span>
                </div>
                <div className="ticket-value-row">
                  <span className="mono wrap-any">{ins.asset.issuer}</span>
                  <CopyIconButton text={ins.asset.issuer} label="Copy asset issuer" />
                </div>
              </dd>
            </div>
            <div className="ticket-meta-grid">
              <div>
                <dt>Sent from</dt>
                <dd>
                  <span>Temporary relay <span className="mono" title={w.relay}>{short(w.relay, 6, 6)}</span></span>
                </dd>
              </div>
              {ins.deadline && (
                <div>
                  <dt>Pay before</dt>
                  <dd className="num">{new Date(ins.deadline).toLocaleString()}</dd>
                </div>
              )}
            </div>
          </dl>
        </div>
      </div>

      {ins.amountDiffersFromRequest && (
        <Notice tone="warn" title="The anchor changed the amount">
          You asked for {fmt(w.amount)} {ins.asset.code}; the anchor is asking for {fmt(ins.amount)}. Only continue if that&rsquo;s what you expect.
        </Notice>
      )}

      <section className="panel panel-consent stack">
        <p className="sub">
          Your passkey approves moving {fmt(ins.amount)} {ins.asset.code} to the temporary relay. The relay then pays the anchor with the memo above, and Gangway verifies both transactions on Stellar.
        </p>
        <label className={`check check-card ${ok ? "is-checked" : ""}`}>
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
          <span>I verified the destination, memo, and amount.</span>
        </label>
        <div className="stack-s">
          <button type="button" className="btn btn-primary btn-block btn-lg" disabled={!ok || !!w.busy} onClick={() => void flow.authorizeAndPay()}>
            <Icon name="key" size={17} />
            Approve and pay
          </button>
          <button type="button" className="btn btn-ghost btn-block" disabled={!!w.busy} onClick={() => void flow.cancelBeforeFunding()}>
            Cancel withdrawal
          </button>
        </div>
      </section>
    </section>
  );
}

function SweepConfirm({ w, flow, wallet }: WP & { wallet?: string }) {
  const amt = w.sweepPreview!.amount;
  const code = w.op.instructions?.asset.code ?? "";
  return (
    <div className="ticket-shell">
      <div className="ticket ticket-small" role="group" aria-label="Confirm return of funds">
        <div className="ticket-top">
          <span className="ticket-kicker">Return to your wallet</span>
          <div className="ticket-amount num">
            {fmtGrouped(amt)}{" "}
            <span>{code}</span>
          </div>
        </div>
        <div className="ticket-tear" aria-hidden="true" />
        <dl className="ticket-rows">
          <div>
            <dt>From</dt>
            <dd>Temporary relay <span className="mono" title={w.relay}>{short(w.relay, 6, 6)}</span></dd>
          </div>
          <div>
            <dt>To</dt>
            <dd>
              <span className="mono wrap-any">{wallet ?? "Your wallet"}</span>
              <span className="sub">The exact smart wallet this withdrawal started from.</span>
            </dd>
          </div>
        </dl>
        <div className="ticket-foot stack">
          <p className="sub">Separate from the payment. The relay signs it and can only return this asset to your wallet.</p>
          <div className="row gap-s wrap">
            <button type="button" className="btn btn-primary" disabled={!!w.busy} onClick={() => void flow.confirmSweep()}>
              Return {fmt(amt)} {code} to my wallet
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => flow.cancelSweepPreview()}>
              Not now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Paying({ w, flow, wallet }: WP & { wallet?: string }) {
  const failed = w.op.state === "PAYMENT_FAILED";
  return (
    <section className="panel stack" aria-labelledby="pay-h">
      <div className="stack-s">
        <h2 id="pay-h">{failed ? "The payment didn’t go through" : "Funds are with the relay. Finishing the payment"}</h2>
        <p className="sub">
          {failed
            ? "The anchor hasn’t been paid. You can retry the exact same payment, or return the funds to your wallet."
            : "Your wallet sent the amount to the relay, but the anchor hasn’t been paid yet. Retrying is safe: the same payment is never sent twice."}
        </p>
      </div>
      <div className="row gap-s wrap">
        <button type="button" className="btn btn-primary" disabled={!!w.busy} onClick={() => void flow.authorizeAndPay()}>
          Retry the payment
        </button>
        <button type="button" className="btn btn-secondary" disabled={!!w.busy} onClick={() => void flow.previewSweep()}>
          Return funds to my wallet instead
        </button>
      </div>
      {w.sweepPreview && <SweepConfirm w={w} flow={flow} wallet={wallet} />}
    </section>
  );
}

function Processing({ w, flow, explorer }: WP & { explorer: string }) {
  const h = w.op.evidence.paymentTxHash;
  return (
    <section className="panel stack" aria-labelledby="proc-h">
      <h2 id="proc-h">Payment confirmed. Waiting for the anchor</h2>
      <Notice tone="info" title="An on-chain payment isn’t a completed withdrawal">
        The anchor still has to process the payment and pay out. Gangway marks this complete only when the anchor does.
      </Notice>
      <dl className="facts">
        <div><dt>Payment</dt><dd>{h ? <TxLink explorer={explorer} hash={h} /> : "Verified"}</dd></div>
        <div><dt>Anchor status</dt><dd>{w.op.anchorStatus ? w.op.anchorStatus.replaceAll("_", " ") : "Checking…"}</dd></div>
      </dl>
      <div className="row between wrap gap-s">
        <Spinner label="Checking the anchor every few seconds" />
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void flow.refresh()}>Check now</button>
      </div>
    </section>
  );
}

function Sweep({ w, flow, explorer, wallet }: WP & { explorer: string; wallet?: string }) {
  const h = w.op.evidence.paymentTxHash;
  return (
    <section className="panel stack" aria-labelledby="sw-h">
      <div className="stack-s">
        <h2 id="sw-h">Some funds are left in the relay</h2>
        <p className="sub">
          The anchor has been paid{h && <> (<TxLink explorer={explorer} hash={h} />)</>}, and a balance remains in the temporary relay. It&rsquo;s yours, and nothing moves until you confirm.
        </p>
      </div>
      {!w.sweepPreview ? (
        <button type="button" className="btn btn-primary" disabled={!!w.busy} onClick={() => void flow.previewSweep()}>
          Review the return
        </button>
      ) : (
        <SweepConfirm w={w} flow={flow} wallet={wallet} />
      )}
      <p className="fine">Leaving it is safe. You can return it later from Activity with your recovery code.</p>
    </section>
  );
}

function Rescue({ w, flow, wallet }: WP & { wallet?: string }) {
  return (
    <section className="panel stack" aria-labelledby="resc-h">
      <div className="stack-s">
        <h2 id="resc-h">Return funds to your wallet</h2>
        <p className="sub">{w.diagnosis?.detail ?? "Funds may be sitting in the temporary relay. You can return them to your wallet."}</p>
      </div>
      {w.diagnosis?.actions?.length ? (
        <ul className="plain-list">{w.diagnosis.actions.map((a) => <li key={a}>{a}</li>)}</ul>
      ) : null}
      {!w.sweepPreview ? (
        <button type="button" className="btn btn-primary" disabled={!!w.busy} onClick={() => void flow.previewSweep()}>
          Review the return
        </button>
      ) : (
        <SweepConfirm w={w} flow={flow} wallet={wallet} />
      )}
    </section>
  );
}

function Complete({ w, flow, explorer }: WP & { explorer: string }) {
  const e = w.op.evidence;
  const ins = w.op.instructions;
  return (
    <section className="panel stack receipt" aria-labelledby="done-h">
      <span className="receipt-check"><Icon name="check" size={26} /></span>
      <div className="stack-s">
        <h2 id="done-h">Withdrawal complete</h2>
        {ins && <p className="receipt-amount num">{fmtGrouped(ins.amount)}{" "}<span>{ins.asset.code}</span></p>}
        <p className="sub">
          The anchor reports this withdrawal as completed. Gangway verified the payment on the ledger and confirmed the relay is empty.
        </p>
      </div>
      <dl className="facts">
        {e.fundingTxHash && <div><dt>Wallet to relay</dt><dd><TxLink explorer={explorer} hash={e.fundingTxHash} /></dd></div>}
        {e.paymentTxHash && <div><dt>Relay to anchor</dt><dd><TxLink explorer={explorer} hash={e.paymentTxHash} /></dd></div>}
        {e.sweepTxHash && <div><dt>Leftover returned</dt><dd><TxLink explorer={explorer} hash={e.sweepTxHash} /></dd></div>}
      </dl>
      <button type="button" className="btn btn-primary btn-block btn-lg" onClick={() => flow.closeWithdrawal()}>
        Back to my wallet
      </button>
    </section>
  );
}

function Stopped({ w, flow, wallet }: WP & { wallet?: string }) {
  const copy = STATE_COPY[w.op.state];
  const rescued = w.op.state === "RESCUED";
  const maybeFunds = !["CANCELLED_BEFORE_FUNDING", "UNSUPPORTED", "RESCUED"].includes(w.op.state);
  return (
    <section className="panel stack" aria-labelledby="stop-h">
      <div className="stack-s">
        <h2 id="stop-h">{copy?.label ?? "This withdrawal has stopped"}</h2>
        <p className="sub">{rescued ? "Your funds are back in your wallet." : w.op.message}</p>
      </div>
      {maybeFunds && <p className="sub">If any funds reached the relay, you can check its balance and return them to your wallet.</p>}
      {w.sweepPreview ? (
        <SweepConfirm w={w} flow={flow} wallet={wallet} />
      ) : (
        maybeFunds && (
          <button type="button" className="btn btn-secondary" onClick={() => void flow.previewSweep()}>
            Check the relay and return funds
          </button>
        )
      )}
      <button type="button" className="btn btn-primary btn-block" onClick={() => flow.closeWithdrawal()}>
        Back to my wallet
      </button>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the whole flow
export function WithdrawalFlow({ state, flow }: P) {
  const w = state.withdrawal!;
  const cfg = state.cfg!;
  const screen = screenFor(w);
  const wallet = state.wallet.contractId;
  const terminal = screen === "complete" || screen === "stopped";

  return (
    <div className="flow">
      <div className="flow-rail">
        {w.op && <ProgressRail w={w} explorer={cfg.explorerBase} wallet={wallet} />}
      </div>
      <div className="flow-main stack-l">
        {w.busy && <section className="panel"><Spinner label={w.busy} /></section>}
        {screen === "starting" && !w.busy && !w.error && <section className="panel"><Spinner label="Starting…" /></section>}
        {screen === "save_code" && <SaveCode w={w} flow={flow} />}
        {screen === "anchor" && <AnchorStep w={w} flow={flow} />}
        {screen === "review" && <Review w={w} flow={flow} />}
        {screen === "paying" && <Paying w={w} flow={flow} wallet={wallet} />}
        {screen === "processing" && <Processing w={w} flow={flow} explorer={cfg.explorerBase} />}
        {screen === "sweep" && <Sweep w={w} flow={flow} explorer={cfg.explorerBase} wallet={wallet} />}
        {screen === "rescue" && <Rescue w={w} flow={flow} wallet={wallet} />}
        {screen === "missing" && (
          <Notice tone="bad" title="The relay key can’t be recovered">
            Gangway&rsquo;s servers never held the relay&rsquo;s key, so they can&rsquo;t recover it. If you downloaded a recovery file, you can use it with <code>npm run testnet:recover</code> where Gangway is installed.
          </Notice>
        )}
        {screen === "complete" && <Complete w={w} flow={flow} explorer={cfg.explorerBase} />}
        {screen === "stopped" && <Stopped w={w} flow={flow} wallet={wallet} />}
        {w.needsReauth && !w.busy && !terminal && (
          <Notice tone="info" title="Sign in again to check the anchor">
            <p>Your anchor session lives only in this tab&rsquo;s memory. Approve with your passkey to keep checking status.</p>
            <p className="notice-action">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void flow.reauthenticate()}>
                Sign in with passkey
              </button>
            </p>
          </Notice>
        )}
        {w.error && !w.busy && (
          <ErrorNotice error={w.error} onRetry={() => void (screen === "review" || screen === "paying" ? flow.authorizeAndPay() : flow.refresh())} />
        )}
        <EvidenceTrail timeline={w.timeline} explorer={cfg.explorerBase} />
      </div>
    </div>
  );
}
