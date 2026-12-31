"use client";
import { useFlow } from "../client/flow/use-flow";
import { ProductView } from "../components/product";
import { useTheme } from "../client/theme";

export default function Home() {
  const { state, flow } = useFlow();
  const [theme, setTheme] = useTheme();
  return <ProductView state={state} flow={flow} theme={theme} onThemeChange={setTheme} />;
}
