/** Shortens an address or hash for display: GABCD…WXYZ. */
export const short = (s: string, a = 6, b = 6): string => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);

/** Keeps the exact value but drops meaningless trailing zeros, with at least two decimals (25.0000000 -> 25.00). */
export function fmt(s: string | undefined): string {
  if (s === undefined) return "…";
  const [w = "0", f = ""] = s.split(".");
  const t = f.replace(/0+$/, "");
  return t.length < 2 ? `${w}.${(t + "00").slice(0, 2)}` : `${w}.${t}`;
}

/** Thousands separators on the whole part only; the decimals stay exact. */
export function fmtGrouped(s: string | undefined): string {
  const v = fmt(s); if (v === "…") return v;
  const [w = "0", f = ""] = v.split(".");
  return `${w.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
}
