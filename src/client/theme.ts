import { useEffect, useState } from "react";
import type { ThemeMode } from "../components/shell";

const KEY = "gangway.theme";
const isMode = (v: unknown): v is ThemeMode => v === "light" || v === "dark" || v === "system";

/** Appearance preference. "system" follows the OS; the choice is remembered in this browser. */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>("system");
  useEffect(() => {
    try { const saved = localStorage.getItem(KEY); if (isMode(saved)) setTheme(saved); } catch { /* storage unavailable */ }
  }, []);
  const change = (mode: ThemeMode) => {
    setTheme(mode);
    if (mode === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", mode);
    try { localStorage.setItem(KEY, mode); } catch { /* storage unavailable */ }
  };
  return [theme, change] as const;
}
