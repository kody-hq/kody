import * as workers from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { channel as diagnosticsChannel } from "node:diagnostics_channel";
import { platform } from "./config.ts";

// Captured before the `kody dev --clock` shim moves `Date`.
export const timingNow = Date.now.bind(Date);
export const moduleEvalStartedAt = timingNow();

export type StorageTiming = { bridgeToDoMs?: number; doReadMs?: number };

/** Per-request bridge timings the dispatch timing header reports. */
export type DispatchDiagnostics = {
  storageRpc?: number | null;
  storage?: StorageTiming;
  limiterRpc?: number | null;
  limiterLease?: string;
};

export type AppTiming = {
  userModule: number | null;
  handler: number | null;
  wrapperToUserFetch: number | null;
  runtimeImport?: number;
  visitStartRpc?: number;
  visitStartResponseWait?: number;
};

export const dispatchDiagnostics = new AsyncLocalStorage<DispatchDiagnostics>();

type AppSpan = {
  isTraced?: boolean;
  setAttribute(name: string, value: string | boolean): void;
};
type EnterSpan = <T>(name: string, run: (span?: AppSpan) => T) => T;

const tracing = (workers as { tracing?: { enterSpan?: EnterSpan } }).tracing;
const enterAppSpan = tracing?.enterSpan?.bind(tracing);

export function traceAppPhase<T>(name: string, run: (span?: AppSpan) => T): T {
  return enterAppSpan ? enterAppSpan(name, run) : run();
}

export function timeAppPhase<Key extends string, T>(
  name: string,
  timing: { [K in Key]?: number | null },
  key: Key,
  run: () => T | Promise<T>,
): Promise<T> {
  return traceAppPhase(name, async () => {
    const startedAt = timingNow();
    try {
      return await run();
    } finally {
      timing[key] = timingNow() - startedAt;
    }
  });
}

// CPU sampling for Activity: the first fetch on this isolate (cold) and a
// `warmCpuSampleRate` share of later ones publish a marker; the host tail
// stores only invocations that carry it. Never billed.
const cpuSampleChannel = diagnosticsChannel(platform.cpuSampleChannel);

export function markCpuSample(request: Request, cold: boolean) {
  if (!cold && Math.random() >= platform.warmCpuSampleRate) return;
  try {
    const requestId = request.headers.get(platform.requestIdHeader);
    if (requestId) cpuSampleChannel.publish({ cold, requestId });
  } catch {}
}
