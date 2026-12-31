import { redact } from "../security/redaction";

type Level = "debug" | "info" | "warn" | "error";
export type LogSink = (line: string) => void;
let sink: LogSink = (l) => process.stdout.write(l + "\n");
export function setLogSink(s: LogSink): void { sink = s; }

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  sink(JSON.stringify({ t: new Date().toISOString(), level, event, ...(redact(fields) as object) }));
}
export const logger = {
  debug: (e: string, f?: Record<string, unknown>) => log("debug", e, f),
  info: (e: string, f?: Record<string, unknown>) => log("info", e, f),
  warn: (e: string, f?: Record<string, unknown>) => log("warn", e, f),
  error: (e: string, f?: Record<string, unknown>) => log("error", e, f),
};
