import { useState } from "react";
import type { FlowController, FlowState } from "../client/flow/controller";
import { describeError } from "../client/flow/errors";
import { fmt, fmtGrouped } from "../client/format";
import { toStroopsStrict } from "../domain/amounts";
import { Icon } from "./icons";
import { Coin, Notice, Sheet, StatusLabel } from "./primitives";
import { FundingGuide } from "./wallet-panel";

type P = { state: FlowState; flow: FlowController };

function AssetSheet({ state, flow, onClose }: P & { onClose: () => void }) {
  const options = state.anchors.flatMap((a) =>
    a.assets.map((x) => ({ anchorId: a.id, host: a.homeDomain, code: x.code, issuer: x.issuer }))
  );
  return (
    <Sheet title="Select asset and anchor" onClose={onClose}>
      {options.length === 0 ? (
        <p className="sub">No anchors are configured for this session.</p>
      ) : (
        <ul className="pick" role="listbox" aria-label="Anchors and assets">
          {options.map((o) => {
            const sel = o.anchorId === state.choice.anchorId && o.code === state.choice.assetCode;
            const bal = state.balances.byAsset?.[`${o.code}:${o.issuer}`];
            return (
              <li key={`${o.anchorId}:${o.code}:${o.issuer}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={sel}
                  className={`pick-row ${sel ? "is-sel" : ""}`}
                  onClick={() => { void flow.selectChoice(o.anchorId, o.code); onClose(); }}
                >
                  <Coin code={o.code} />
                  <span className="pick-main">
                    <strong>{o.code}</strong>
                    <span className="sub">{o.host}</span>
                  </span>
                  <span className="pick-bal num">{bal === undefined ? "Unavailable" : fmtGrouped(bal)}</span>
                  {sel && <Icon name="check" size={18} className="pick-check" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}

export function WithdrawForm({ state, flow }: P) {
  const { balances, anchor, choice } = state;
  const [amount, setAmount] = useState("");
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();

  const code = choice.assetCode;
  const asset = anchor.caps?.assets.find((x) => x.code === code);
  const lim = asset?.limits;
  const host = state.anchors.find((a) => a.id === choice.anchorId)?.homeDomain ?? choice.anchorId;
  const name = anchor.caps?.displayName ?? host;

  const wellFormed = /^\d+(\.\d{1,7})?$/.test(amount);
  const stroops = wellFormed ? toStroopsStrict(amount) : 0n;
  const valid = wellFormed && stroops > 0n;
  const over = valid && balances.srt !== undefined && stroops > toStroopsStrict(balances.srt);
  const tooLow = valid && lim?.min !== undefined && Number(amount) < lim.min;
  const tooHigh = valid && lim?.max !== undefined && Number(amount) > lim.max;
  const ready = anchor.status === "ready";
  const empty = balances.srt !== undefined && toStroopsStrict(balances.srt) === 0n;

  const problem = over
    ? `Exceeds your ${fmt(balances.srt)} ${code} balance.`
    : tooLow
      ? `Minimum withdrawal is ${lim?.min} ${code}.`
      : tooHigh
        ? `Maximum withdrawal is ${lim?.max} ${code}.`
        : amount && !valid
          ? "Enter an amount with up to 7 decimal places."
          : undefined;

  const can = ready && valid && !problem && !busy;

  const max = () => {
    if (balances.srt) setAmount(balances.srt.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") || "0");
  };

  return (
    <div className="stack-l view-in">
      <section className="widget" aria-labelledby="wd-h">
        <div className="widget-head">
          <div className="stack-xs">
            <h2 id="wd-h">Withdraw</h2>
            <p className="sub">Choose an asset and amount to begin.</p>
          </div>
          <StatusLabel tone={ready ? "good" : anchor.status === "checking" ? "info" : "warn"}>
            {ready ? "Anchor verified" : anchor.status === "checking" ? "Checking" : "Unavailable"}
          </StatusLabel>
        </div>

        <div className={`amount-field ${problem ? "has-problem" : ""}`}>
          <div className="amount-top">
            <label htmlFor="amt">Amount</label>
            <span className="sub">
              Balance{" "}
              <span className="num">
                {balances.srt === undefined ? (balances.loading ? "Loading" : "Unavailable") : fmtGrouped(balances.srt)}
              </span>{" "}
              {code}
            </span>
          </div>
          <div className="amount-main">
            <input
              id="amt"
              className="amount-input num"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={amount}
              aria-invalid={!!problem}
              aria-describedby="amt-note"
              onChange={(e) => {
                const v = e.target.value.replace(",", ".").trim();
                if (/^\d*\.?\d{0,7}$/.test(v)) {
                  setAmount(v);
                  setErr(undefined);
                }
              }}
            />
            <button type="button" className="asset-btn" onClick={() => setSheet(true)} aria-haspopup="dialog" aria-label={`Select asset, currently ${code || "none"}`}>
              {code && <Coin code={code} size={24} />}
              <span>{code || "Asset"}</span>
              <Icon name="chevron" size={15} />
            </button>
          </div>
          <div className="amount-bot" id="amt-note" aria-live="polite">
            <span className={problem ? "bad" : "sub num"}>
              {problem ??
                (lim && (lim.min !== undefined || lim.max !== undefined)
                  ? lim.min !== undefined && lim.max !== undefined ? `Limits ${lim.min} to ${lim.max} ${code}` : lim.min !== undefined ? `Minimum ${lim.min} ${code}` : lim.max !== undefined ? `Maximum ${lim.max} ${code}` : ""
                  : "Limits published by anchor")}
            </span>
            <button type="button" className="max-btn" onClick={max} disabled={!balances.srt || empty}>
              Max
            </button>
          </div>
        </div>

        <dl className="quote">
          <div>
            <dt>Anchor</dt>
            <dd>
              <button type="button" className="link-btn" onClick={() => setSheet(true)} disabled={!state.anchors.length}>
                {name || "None configured"}
              </button>
            </dd>
          </div>
          <div>
            <dt>Payout</dt>
            <dd>Bank or exchange, via the anchor</dd>
          </div>
        </dl>

        {!ready && (
          <Notice tone="warn" title="Withdrawals unavailable">
            {anchor.status === "checking"
              ? "Verifying anchor settings."
              : anchor.status === "unreachable"
                ? "Cannot reach the anchor right now. Details are in the Wallet tab."
                : anchor.reasons[0]}
          </Notice>
        )}
        {err && <Notice tone="bad">{err}</Notice>}

        <div className="stack-s">
          <button
            type="button"
            className="btn btn-primary btn-block btn-lg"
            disabled={!can}
            onClick={async () => {
              setBusy(true);
              try {
                await flow.startWithdrawal(amount);
              } catch (e) {
                setErr(describeError(e).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Icon name="key" size={17} />
            {busy ? "Starting" : "Continue with passkey"}
          </button>
          <p className="fine center">Funds move only after you approve the exact payment instructions.</p>
        </div>
      </section>

      {empty && (
        <section className="panel">
          <FundingGuide state={state} flow={flow} />
        </section>
      )}
      {sheet && <AssetSheet state={state} flow={flow} onClose={() => setSheet(false)} />}
    </div>
  );
}
