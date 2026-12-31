import type { FlowController, FlowState } from "../client/flow/controller";
import { fmtGrouped, short } from "../client/format";
import { AnchorStatus } from "./onboarding";
import { Coin, CopyIconButton, ErrorNotice, StatusLabel } from "./primitives";
import { Icon } from "./icons";

type P = { state: FlowState; flow: FlowController };

/** Shown when the wallet holds none of the selected asset. Funds are real Testnet transactions. */
export function FundingGuide({ state, flow }: P) {
  const code = state.choice.assetCode;
  const { busy, error } = state.funding ?? {};

  return (
    <div className="funding">
      <div className="stack-s">
        <h3>Add test {code} to this wallet</h3>
        <p className="sub">You need a balance before you can withdraw. This adds 10 test {code} and takes about a minute.</p>
      </div>
      <button type="button" className="btn btn-primary btn-block" disabled={!!busy} onClick={() => void flow.getTestFunds()}>
        {busy ?? `Get 10 test ${code}`}
      </button>
      {error && <p className="fine" role="alert">{error}</p>}
    </div>
  );
}

function BalanceRow({ code, sub, value, loading }: { code: string; sub: string; value?: string; loading: boolean }) {
  return (
    <li className="asset-row">
      <Coin code={code} />
      <div className="asset-main">
        <strong>{code}</strong>
        <span className="sub">{sub}</span>
      </div>
      <span className="asset-bal num" aria-live="polite">
        {value === undefined ? (loading ? <span className="skel" role="status" aria-label="Loading balance" /> : "Unavailable") : fmtGrouped(value)}
      </span>
    </li>
  );
}

export function WalletPanel({ state, flow }: P) {
  const { wallet, balances, network, cfg, anchors } = state;
  const addr = wallet.contractId!;
  const rows = anchors.flatMap((a) =>
    a.assets.map((x) => ({ key: `${x.code}:${x.issuer}`, code: x.code, issuer: x.issuer, anchor: a.homeDomain }))
  );
  const empty = balances.srt !== undefined && Number(balances.srt) === 0;
  const netTone = network.status === "online" ? "good" : network.status === "offline" ? "bad" : "info";
  const netText = network.status === "online" ? "Stellar Testnet" : network.status === "offline" ? "Testnet unreachable" : "Connecting";

  return (
    <div className="stack-l view-in">
      <section className="panel panel-elevated" aria-labelledby="bal-h">
        <div className="row between">
          <h2 id="bal-h">Balances</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void flow.refreshBalances()} disabled={balances.loading}>
            <Icon name="refresh" size={15} />
            {balances.loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <ul className="assets">
          {rows.map((r) => (
            <BalanceRow key={r.key} code={r.code} sub={`via ${r.anchor}`} value={balances.byAsset?.[r.key]} loading={balances.loading} />
          ))}
          <BalanceRow code="XLM" sub="Testnet lumens" value={balances.xlm} loading={balances.loading} />
        </ul>
        {balances.error && <ErrorNotice error={balances.error} onRetry={() => void flow.refreshBalances()} retryLabel="Retry" />}
        {balances.at && <p className="fine num">Updated {new Date(balances.at).toLocaleTimeString()}</p>}
      </section>

      {empty && (
        <section className="panel">
          <FundingGuide state={state} flow={flow} />
        </section>
      )}

      <section className="panel" aria-labelledby="wal-h">
        <h2 id="wal-h">Wallet</h2>
        <dl className="facts">
          <div className="fact-stack">
            <dt>Address</dt>
            <dd>
              <div className="ticket-value-row">
                <span className="mono wrap-any">{addr}</span>
                <CopyIconButton text={addr} label="Copy wallet address" />
              </div>
            </dd>
          </div>
          <div>
            <dt>Network</dt>
            <dd>
              <StatusLabel tone={netTone}>{netText}</StatusLabel>
              {network.ledger !== undefined && <span className="sub num ledger">Ledger {network.ledger.toLocaleString("en-US")}</span>}
            </dd>
          </div>
          <div>
            <dt>Explorer</dt>
            <dd>
              <a href={`${cfg!.explorerBase}/contract/${addr}`} target="_blank" rel="noopener noreferrer">
                {short(addr, 8, 8)} on Stellar Expert
              </a>
            </dd>
          </div>
        </dl>
        <div className="row gap-s wrap">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void flow.disconnect()}>
            <Icon name="logout" size={15} />
            Disconnect
          </button>
        </div>
      </section>

      <section className="panel" aria-labelledby="wal-anc-h">
        <h2 id="wal-anc-h">Anchor</h2>
        <AnchorStatus state={state} flow={flow} />
      </section>
    </div>
  );
}
