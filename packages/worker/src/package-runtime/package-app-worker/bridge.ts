import {
  packageAppSandboxBridgeMethods,
  type PackageAppSandboxBridgeMethod,
} from "../package-app-bridge-methods.ts";
import { packageAppRuntimeBindingName } from "./contract.ts";
import {
  arrayIncludesCaptured,
  objectFreezeCaptured,
  ProxyCaptured,
  reflectApplyCaptured,
} from "./intrinsics.ts";
import {
  dispatchDiagnostics,
  timeAppPhase,
  type StorageTiming,
} from "./tracing.ts";

type SettleOutcome =
  | {
      ok: true;
      value: unknown;
      storageTiming?: StorageTiming;
      limiterLease?: string;
    }
  | { ok: false; error: unknown };

/** The host's `PackageAppRuntimeBridgeRpc` stub, as bound on `env`. */
export type RawRuntimeBridge = {
  settle(
    method: string,
    args: Array<unknown>,
    measure?: boolean | "limiter",
  ): Promise<SettleOutcome>;
};

/** The allowlisted bridge methods; a refusal rejects in the sandbox. */
export type SettledBridge = {
  readonly [Method in PackageAppSandboxBridgeMethod]: (
    ...args: Array<unknown>
  ) => Promise<unknown>;
};

export type PackageAppWorkerEnv = {
  [packageAppRuntimeBindingName]: RawRuntimeBridge;
  __kodyPackageContext?: PackageContext | null;
  __kodyPackageApps?: unknown;
};

export type PackageContext = { packageId?: string } & Record<string, unknown>;

type BridgeCallInput = { op?: unknown; name?: unknown } | null | undefined;

const settledBridgeMethods = objectFreezeCaptured([
  ...packageAppSandboxBridgeMethods,
]);

// Bridge calls go through settle() so a refusal comes back as a value and is
// rethrown here instead of crossing RPC as a workerd uncaught exception.
export function settledBridge(raw: RawRuntimeBridge): SettledBridge {
  if (raw == null) return raw;
  const settle = raw.settle;
  return new ProxyCaptured({} as SettledBridge, {
    get(_target, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      if (
        !reflectApplyCaptured(arrayIncludesCaptured, settledBridgeMethods, [
          name,
        ])
      ) {
        return undefined;
      }
      return async (...args: Array<unknown>) => {
        const timing = dispatchDiagnostics.getStore();
        const first = args[0] as BridgeCallInput;
        const storageGet =
          name === "packageStorageGet" ||
          (name === "packageBoundCall" &&
            first?.op === "packageStorage" &&
            first?.name === "packageStorageGet");
        const limiterCall =
          name === "appRateLimit" ||
          (((name === "packageBoundCall" && first?.op === "capability") ||
            name === "callCapability") &&
            first?.name === "appRateLimit");
        const timed =
          timing && storageGet && timing.storageRpc === undefined
            ? "storageRpc"
            : timing && limiterCall && timing.limiterRpc === undefined
              ? "limiterRpc"
              : null;
        const call = (): Promise<SettleOutcome> =>
          reflectApplyCaptured(
            settle,
            raw,
            timed === "storageRpc"
              ? [name, args, true]
              : timed === "limiterRpc"
                ? [name, args, "limiter"]
                : [name, args],
          );
        let outcome: SettleOutcome;
        if (timing && timed) {
          timing[timed] = null;
          outcome = await timeAppPhase(
            timed === "storageRpc"
              ? "kody.app.storage.first_get"
              : "kody.app.limiter.first_call",
            timing,
            timed,
            call,
          );
          if (timed === "storageRpc") {
            timing.storage = outcome?.ok ? outcome.storageTiming : undefined;
          }
          if (timed === "limiterRpc") {
            timing.limiterLease = outcome?.ok
              ? outcome.limiterLease
              : undefined;
          }
        } else {
          outcome = await call();
        }
        if (outcome?.ok === true) return outcome.value;
        throw outcome?.error;
      };
    },
  });
}

let capturedRuntimeBridge: SettledBridge | null = null;

export function captureRuntimeBridge(env: PackageAppWorkerEnv) {
  // First capture happens on the first request, before the user module is
  // imported, so later package code cannot swap the binding it calls.
  if (capturedRuntimeBridge == null) {
    capturedRuntimeBridge = settledBridge(env[packageAppRuntimeBindingName]);
  }
  return capturedRuntimeBridge;
}
