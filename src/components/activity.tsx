import { useState } from "react";
import type { FlowController, FlowState } from "../client/flow/controller";
import type { OperationRecord } from "../client/storage/operation-store";
import { describeError, STATE_COPY } from "../client/flow/errors";
import { TERMINAL, type WithdrawalState } from "../domain/state-machine/withdrawal-state";
import { Coin, Notice, StatusLabel, TxLink } from "./primitives";
import { eventLabel } from "./evidence";
import { Icon } from "./icons";

type P = { state: FlowState; flow: FlowController; onStart: () => void };

function Row({ o, state, flow }: { o: OperationRecord; state: FlowState; flow: FlowController }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);

  const copy = STATE_COPY[o.state];
  const done = TERMINAL.has(o.state as WithdrawalState);
  const active = state.withdrawal?.op?.operationId === o.id;
  const txs = o.timeline.filter((t) => t.txHash);
  const tone = copy?.tone ?? "info";
  const statusTone = tone === "good" ? "good" : tone === "bad" ? "bad" : tone === "action" ? "warn" : "info";

  const unlock = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await flow.openOperation(o.id, code);
    } catch (e) {
      setErr(describeError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="act-row">
      <button
        type="button"
        className="act-head"
        aria-expanded={open}
        onClick={() => { setOpen(!open); setErr(undefined); setCode(""); }}
      >
        <Coin code={o.assetCode} size={34} />
        <span className="act-main">
          <strong>{o.assetCode} withdrawal</strong>
          <span className="sub num">{new Date(o.timeline[0]?.at ?? o.updatedAt).toLocaleString()}</span>
        </span>
        <span className="act-right">
          <StatusLabel tone={statusTone}>{copy?.label ?? o.state}</StatusLabel>
        </span>
        <Icon name="chevron" size={16} className="act-chev" />
      </button>

      {open && (
        <div className="act-body stack">
          {txs.length > 0 ? (
            <ul className="trail">
              {txs.map((t, i) => (
                <li key={i}>
                  <div>{eventLabel(t.event)}</div>
                  <div className="sub"><TxLink explorer={state.cfg!.explorerBase} hash={t.txHash!} /></div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sub">No transactions were recorded for this withdrawal.</p>
          )}

          {!done && !active && (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void unlock();
              }}
            >
              <p className="sub">
                This withdrawal was interrupted on this device. Enter its recovery code to see where it stands and finish it or return any funds.
              </p>
              <label className="field">
                Recovery code
                <input
                  className="input mono"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Enter the code you saved when this started"
                />
              </label>
              {err && <Notice tone="bad" title="Couldn’t open it">{err}</Notice>}
              <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
                {busy ? "Unlocking…" : "Unlock and continue"}
              </button>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

export function ActivityTab({ state, flow, onStart }: P) {
  const mine = state.operations.filter((o) => o.wallet === state.wallet.contractId);
  const pending = mine.filter((o) => !TERMINAL.has(o.state as WithdrawalState));

  return (
    <section className="panel panel-elevated view-in stack" aria-labelledby="act-h">
      <div className="row between">
        <div className="stack-xs">
          <h2 id="act-h">Activity</h2>
          <p className="sub">Withdrawals saved on this device.</p>
        </div>
        {mine.length > 0 && <span className="sub num">{mine.length} {mine.length === 1 ? "record" : "records"}</span>}
      </div>
      {pending.length > 0 && (
        <Notice tone="warn" title={`${pending.length} unfinished ${pending.length === 1 ? "withdrawal" : "withdrawals"}`}>
          Enter the recovery code below to resume or return remaining funds.
        </Notice>
      )}
      {mine.length === 0 ? (
        <div className="empty">
          <h3>No withdrawals recorded</h3>
          <p className="sub">Withdrawal progress and ledger receipts will appear here once started.</p>
          <button type="button" className="btn btn-primary" onClick={onStart}>Start withdrawal</button>
        </div>
      ) : (
        <ul className="act-list">
          {mine.map((o) => <Row key={o.id} o={o} state={state} flow={flow} />)}
        </ul>
      )}
    </section>
  );
}
