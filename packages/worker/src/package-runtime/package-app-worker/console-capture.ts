import { AsyncLocalStorage } from "node:async_hooks";
import { config } from "./config.ts";

type LogLevel = "debug" | "info" | "log" | "warn" | "error";
type Capture = (level: LogLevel, args: Array<unknown>) => void;
export type CapturedLog = { level: LogLevel; message: string };

const logLevels = ["debug", "info", "log", "warn", "error"] as const;

// Objects and errors read as JSON or name: message instead of [object Object].
function formatConsoleLogArg(value: unknown) {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    return (value.name || "Error") + ": " + value.message;
  }
  if (value !== null && typeof value === "object") {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

// Previews keep one console for the isolate and route each call to the
// request that made it, so concurrent preview runs do not share logs.
const previewLogScope = config.preview
  ? new AsyncLocalStorage<Capture>()
  : null;
if (previewLogScope) {
  const previewConsole = globalThis.console;
  globalThis.console = Object.create(previewConsole) as Console;
  for (const level of logLevels) {
    globalThis.console[level] = (...args: Array<unknown>) => {
      const capture = previewLogScope.getStore();
      if (capture) capture(level, args);
      else previewConsole[level](...args);
    };
  }
}

export function createConsoleLogCapture() {
  const logs: Array<CapturedLog> = [];
  const previousConsole = globalThis.console;
  const push: Capture = (level, args) => {
    if (config.preview && logs.length >= 16) return;
    const message = args.map(formatConsoleLogArg).join(" ");
    logs.push({
      level,
      message: config.preview ? message.slice(0, 512) : message,
    });
  };
  const captureLevel =
    (level: LogLevel) =>
    (...args: Array<unknown>) => {
      push(level, args);
      previousConsole[level](...args);
    };
  const captureConsole: Console = {
    ...previousConsole,
    debug: captureLevel("debug"),
    info: captureLevel("info"),
    log: captureLevel("log"),
    warn: captureLevel("warn"),
    error: captureLevel("error"),
  };
  return {
    logs,
    // Records into this run's log only (redacted with the run record), even
    // while another request owns the global console; never forwarded to
    // Worker console output.
    recordError(...args: Array<unknown>) {
      push("error", args);
    },
    install() {
      if (!config.preview) globalThis.console = captureConsole;
    },
    restore() {
      if (!config.preview) globalThis.console = previousConsole;
    },
    /** Scopes a preview run's console output to this capture. */
    run<T>(fn: () => T): T {
      return previewLogScope ? previewLogScope.run(push, fn) : fn();
    },
  };
}
