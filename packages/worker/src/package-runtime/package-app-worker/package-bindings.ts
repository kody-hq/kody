import { AsyncLocalStorage } from "node:async_hooks";
import {
  captureRuntimeBridge,
  type PackageAppWorkerEnv,
  type SettledBridge,
} from "./bridge.ts";
import { config, platform } from "./config.ts";
import { changedIntrinsics, unwrapGatewayResponse } from "./fragments.ts";
import {
  MapCaptured,
  mapSetCaptured,
  objectFreezeCaptured,
  reflectApplyCaptured,
  RequestCaptured,
} from "./intrinsics.ts";
import { createKodyProxy, type KodyProxyBridge } from "./kody-proxy.ts";
import { timingNow, traceAppPhase, type AppTiming } from "./tracing.ts";
import {
  currentVisitTicket,
  identityOnlyAnswer,
  ticketNamesVisitor,
  type IdentityOnlyVisitor,
} from "./visit.ts";

const runtimeStorageSymbol = Symbol.for("kody.runtimeStorage");
// Resolve the AsyncLocalStorage instance synchronously at module load,
// then publish it under the well-known symbol exactly once. The runtime
// virtual module reads the same symbol, so wrapper and user code are
// guaranteed to share the same ALS instance even when several requests
// race during cold start.
export const runtimeStorage = (() => {
  const globalAny = globalThis as unknown as Record<
    symbol,
    AsyncLocalStorage<unknown> | undefined
  >;
  const existing = globalAny[runtimeStorageSymbol];
  if (existing) return existing;
  const created = new AsyncLocalStorage<unknown>();
  globalAny[runtimeStorageSymbol] = created;
  return created;
})();

type RunWithPackageBindings = <T>(
  bindings: Map<string, unknown>,
  callback: () => Promise<T>,
) => Promise<T>;

// Do not statically import the virtual runtime module at entry load. It
// freezes optional exports (credential, …) from __kodyInitialRuntime at first
// evaluation — before any runtimeStorage.run — so credential stayed undefined
// forever after createRuntime bound it (#3886). Instead preload runtime
// inside ALS.run (before the user module) so optional exports see the bound
// store.
const runtimeModuleSpecifier = platform.runtimeModuleSpecifier;
let runWithPackageBindingsFn: RunWithPackageBindings | null = null;
function ensureRuntimeLoaded(timing: AppTiming | null) {
  if (typeof runWithPackageBindingsFn === "function") return;
  return traceAppPhase("kody.app.runtime_module", async () => {
    const startedAt = timing ? timingNow() : 0;
    try {
      const runtimeModule = (await import(runtimeModuleSpecifier)) as {
        __kodyRunWithPackageBindings: RunWithPackageBindings;
      };
      runWithPackageBindingsFn = runtimeModule.__kodyRunWithPackageBindings;
    } finally {
      if (timing) timing.runtimeImport = timingNow() - startedAt;
    }
  });
}

// Trusted per-package bindings (GHSA-5fv3). Package identity is never a
// header, argument, or ambient value package code can set: each binding
// calls the runtime bridge with a per-build capability that lives only in
// the entry module's private scope, and the host binds the package id it was
// given here to the bridge / gateway call. The bindings are handed only to
// the runtime module's private scope. Intrinsics are captured at module
// load, before any package code has run in this isolate.
export const packageBindingToken = config.packageBindingToken;
const packageBindingIds = objectFreezeCaptured([...config.packageBindingIds]);

type CapabilityCallInput =
  { name?: unknown; args?: unknown } | null | undefined;

function createAppPackageBindings(
  bridge: SettledBridge,
  identity: IdentityOnlyVisitor | null,
) {
  const map = new MapCaptured<string, unknown>();
  for (let index = 0; index < packageBindingIds.length; index += 1) {
    const packageId = packageBindingIds[index];
    const token = packageBindingToken;
    const boundCapability = async (callInput: CapabilityCallInput) => {
      const visitTicket = currentVisitTicket();
      const identityAnswer = ticketNamesVisitor(visitTicket)
        ? null
        : identityOnlyAnswer(identity, callInput?.name);
      if (identityAnswer) return identityAnswer;
      return await bridge.packageBoundCall({
        token,
        packageId,
        op: "capability",
        name: callInput?.name,
        args: callInput?.args ?? {},
        visitTicket,
      });
    };
    let mcp: unknown = null;
    const binding = objectFreezeCaptured({
      // Package-locked MCP servers check the caller's package, so this
      // package's kody.mcp goes through its own binding too.
      kodyMcp: () => {
        if (mcp == null) {
          mcp = createKodyProxy(
            // Only `.mcp` is read, which calls `callCapability` alone.
            { callCapability: boundCapability } as KodyProxyBridge,
            () => bridge.listMcpServerNames().catch(() => []),
          ).mcp;
        }
        return mcp;
      },
      fetch: async (requestInput: RequestInfo | URL, init?: RequestInit) =>
        await unwrapGatewayResponse(
          (await bridge.packageBoundFetch(
            token,
            packageId,
            new RequestCaptured(requestInput, init),
            currentVisitTicket(),
            changedIntrinsics(),
          )) as Response,
        ),
      kodyCall: async (name: unknown, args: unknown) =>
        await boundCapability({ name, args }),
      // credential() for this package only (GHSA-5fv3).
      credentialCall: async (name: unknown, args: unknown) =>
        await bridge.packageBoundCall({
          token,
          packageId,
          op: "credentialClient",
          name,
          args: args ?? {},
          visitTicket: currentVisitTicket(),
        }),
      // packageStorage() for this package only (GHSA-5fv3).
      packageStorageCall: async (method: unknown, args: unknown) =>
        await bridge.packageBoundCall({
          token,
          packageId,
          op: "packageStorage",
          name: method,
          args: args ?? {},
          visitTicket: currentVisitTicket(),
        }),
      // events.dispatch as this package only.
      packageEventDispatch: async (input: unknown) =>
        await bridge.packageBoundCall({
          token,
          packageId,
          op: "packageEvent",
          args: input ?? {},
          visitTicket: currentVisitTicket(),
        }),
      packageSecretGet: async (alias: unknown) => {
        const result = (await bridge.packageBoundCall({
          token,
          packageId,
          op: "packageSecretGet",
          alias,
          visitTicket: currentVisitTicket(),
        })) as { value?: unknown } | null;
        return typeof result?.value === "string" ? result.value : "";
      },
      packageSecretHas: async (alias: unknown) => {
        const result = (await bridge.packageBoundCall({
          token,
          packageId,
          op: "packageSecretHas",
          alias,
          visitTicket: currentVisitTicket(),
        })) as { has?: unknown } | null;
        return result?.has === true;
      },
    });
    reflectApplyCaptured(mapSetCaptured, map, [packageId, binding]);
  }
  return map;
}

export async function runUserCode<T>(
  env: PackageAppWorkerEnv,
  callback: () => Promise<T>,
  identity: IdentityOnlyVisitor | null = null,
  timing: AppTiming | null = null,
) {
  await ensureRuntimeLoaded(timing);
  const bindings = createAppPackageBindings(
    captureRuntimeBridge(env),
    identity,
  );
  if (typeof runWithPackageBindingsFn !== "function") {
    return await callback();
  }
  return await runWithPackageBindingsFn(bindings, callback);
}
