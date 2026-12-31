"use client";
import { useEffect, useState } from "react";
import { GangwayApi } from "../../client/api/gangway-api";
import { readPublicConfig } from "../../client/config";
import { Logo } from "../../components/primitives";

type Row = { name: string; status: "ok" | "fail" | "wait"; detail: string };

/** Developer diagnostics. Deliberately separate from the product: reads live config and live service health, nothing else. */
export default function Diagnostics() {
  const [rows, setRows] = useState<Row[]>([{ name: "Running checks", status: "wait", detail: "…" }]);
  useEffect(() => {
    void (async () => {
      const out: Row[] = []; const api = new GangwayApi(process.env.NEXT_PUBLIC_API_BASE ?? "");
      let cfg: ReturnType<typeof readPublicConfig> | undefined;
      try { cfg = readPublicConfig(); out.push({ name: "Public configuration", status: "ok", detail: `network ${cfg.networkPassphrase}` }); } catch (e) { out.push({ name: "Public configuration", status: "fail", detail: (e as Error).message }); }
      try { const h = await api.health(); out.push({ name: "Gangway API", status: "ok", detail: `${h.status}, ${h.network}, anchors: ${h.anchors.join(", ")}` }); } catch (e) { out.push({ name: "Gangway API", status: "fail", detail: (e as Error).message }); }
      if (cfg) {
        out.push({ name: "Smart-account WASM", status: "ok", detail: cfg.accountWasmHash });
        out.push({ name: "WebAuthn verifier", status: "ok", detail: cfg.webauthnVerifier });
        out.push({ name: "Native asset contract", status: "ok", detail: cfg.nativeSac });
        try { const c = await api.anchorInfo(cfg.anchorId, true); out.push({ name: `Anchor ${cfg.anchorId}`, status: c.sep24.supported === "yes" ? "ok" : "fail", detail: `SEP-24: ${c.sep24.supported}. SEP-45: ${c.auth.sep45.supported}. ${c.sep24.evidence.detail}` }); }
        catch (e) { out.push({ name: `Anchor ${cfg.anchorId}`, status: "fail", detail: (e as Error).message }); }
      }
      setRows(out);
    })();
  }, []);
  return (
    <main className="app" style={{ maxWidth: 760 }}>
      <div className="row between"><Logo /><a href="/">Back to Gangway</a></div>
      <section className="panel">
        <h1 style={{ fontSize: "1.8rem" }}>Diagnostics</h1>
        <p className="sub">For developers. Config shown here is read from the running app. On-chain proof comes from <code>npm run contracts:verify</code>.</p>
        <ul className="checks">{rows.map((r) => (<li key={r.name}><span className={`st ${r.status === "ok" ? "ok" : r.status === "wait" ? "mid" : "no"}`}>{r.status === "ok" ? "OK" : r.status === "wait" ? "…" : "FAIL"}</span><span><strong>{r.name}</strong> <span className="sub wrap-any">{r.detail}</span></span></li>))}</ul>
      </section>
    </main>
  );
}
