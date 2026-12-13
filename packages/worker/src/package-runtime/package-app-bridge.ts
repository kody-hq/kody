import { normalizeChangedIntrinsicNames } from "#worker/package-runtime/intrinsic-change-detector-source.ts";
import { WorkerEntrypoint, exports as workerExports } from "cloudflare:workers";
import { timingSafeEqualString } from "@kody-internal/shared/timing-safe.ts";
import {
  outboundFetchTimeoutMs,
  runKodyGatewayFetch,
} from "#mcp/fetch-gateway.ts";
import { recordPreviewRun } from "#worker/package-previews/repo.ts";
import {
  beginRunRecord,
  finishRunRecord,
} from "#worker/run-records/service.ts";
import type {
  RunRecordHandle,
  RunRecordLogInput,
  RunTerminalStatus,
} from "#worker/run-records/types.ts";
import {
  settlePackageAppVisitWork,
  withPackageAppVisitTicket,
} from "./package-app-visit-ticket.ts";
import { withDeadline } from "@kody-internal/shared/with-deadline.ts";
import { type PackageAppBridgeCore } from "./package-app-bridge-core.ts";
import { type PackageAppCapabilitiesBridge } from "./package-app-bridge-capabilities.ts";
import { type PackageAppStorageBridge } from "./package-app-bridge-storage.ts";
import { type PackageAppCredentialsBridge } from "./package-app-bridge-credentials.ts";
import { type PackageAppRealtimeBridge } from "./package-app-bridge-realtime.ts";
import { type PackageAppWorkflowsBridge } from "./package-app-bridge-workflows.ts";
import { PackageAppEventsBridge } from "./package-app-bridge-events.ts";
import {
  packageAppBridgeMethodTable,
  type PackageAppBridgeArea,
  type PackageAppSandboxBridgeMethod,
} from "./package-app-bridge-methods.ts";
import {
  buildKodyDevMockSecret,
  packageAppLimiterTiming,
  packageAppStorageTiming,
  redactRunRecordError,
  redactRunRecordLogs,
  type PackageAppRuntimeBridgeProps,
  type PackageAppStorageTiming,
} from "./package-app-bridge-shared.ts";

/** Keep the Worker RPC surface separate from the in-process implementation. */
export class PackageAppRuntimeBridgeRpc extends WorkerEntrypoint<
  Env,
  PackageAppRuntimeBridgeProps
> {
  #bridge = new PackageAppRuntimeBridge(this.ctx, this.env);

  settle(method: string, args: Array<unknown>, measure?: boolean | "limiter") {
    return this.#bridge.settle(method, args, measure);
  }

  fetch(request: Request) {
    return this.#bridge.fetchPreviewMock(request);
  }
}

/**
 * Each allowlisted method must be declared by the class of the capability
 * area the table files it under.
 */
const bridgeMethodTable: {
  readonly [Area in PackageAppBridgeArea]: ReadonlyArray<
    {
      capabilities: Exclude<
        keyof PackageAppCapabilitiesBridge,
        keyof PackageAppBridgeCore
      >;
      storage: Exclude<
        keyof PackageAppStorageBridge,
        keyof PackageAppCapabilitiesBridge
      >;
      credentials: Exclude<
        keyof PackageAppCredentialsBridge,
        keyof PackageAppStorageBridge
      >;
      realtime: Exclude<
        keyof PackageAppRealtimeBridge,
        keyof PackageAppCredentialsBridge
      >;
      workflows: Exclude<
        keyof PackageAppWorkflowsBridge,
        keyof PackageAppRealtimeBridge
      >;
      events: Exclude<
        keyof PackageAppEventsBridge,
        keyof PackageAppWorkflowsBridge
      >;
      runtime: Exclude<
        keyof PackageAppRuntimeBridge,
        keyof PackageAppEventsBridge
      >;
    }[Area]
  >;
} = packageAppBridgeMethodTable;
const bridgeMethodNames = new Set<string>(
  Object.values(bridgeMethodTable).flat(),
);

function isSandboxBridgeMethod(
  name: unknown,
): name is PackageAppSandboxBridgeMethod {
  return typeof name === "string" && bridgeMethodNames.has(name);
}

/**
 * The in-process bridge a package-app sandbox reaches through `settle`. Each
 * capability area lives in its own `package-app-bridge-*.ts` layer over the
 * shared authority core; this layer adds run records, the trusted
 * per-package bindings, and the allowlisted `settle` dispatch.
 */
export class PackageAppRuntimeBridge extends PackageAppEventsBridge {
  /**
   * Sandbox entry for the allowlisted bridge methods. A rejection comes back
   * as a value the sandbox rethrows, so expected denials do not cross RPC as
   * workerd uncaught exceptions (#4534). Same authority as calling the
   * method directly.
   */
  async settle(
    method: string,
    args: Array<unknown>,
    measure?: boolean | "limiter",
  ): Promise<
    | {
        ok: true;
        value: unknown;
        storageTiming?: PackageAppStorageTiming;
        limiterLease?: "hit" | "miss";
      }
    | { ok: false; error: unknown }
  > {
    if (!isSandboxBridgeMethod(method)) {
      return {
        ok: false,
        error: new Error(`Unknown package app bridge method "${method}".`),
      };
    }
    try {
      const preview = this.ctx.props.preview;
      if (preview) {
        await this.assertPreviewActive(preview);
        args = Array.isArray(args) ? args : [];
        if (
          method === "packageRuntimeRunStart" ||
          method === "packageRuntimeRunFinish"
        ) {
          if (
            typeof args[1] !== "string" ||
            !(await timingSafeEqualString(
              args[1],
              this.ctx.props.packageBindingToken,
            ))
          )
            throw new Error("Package binding capability is invalid.");
          const run = args[0] as {
            surface?: string;
            run?: { id: string; surface: string };
            status?: RunTerminalStatus;
            logs?: Array<{ level: string; message: string }>;
          };
          if (method === "packageRuntimeRunStart") {
            return {
              ok: true,
              value: { id: crypto.randomUUID(), surface: run.surface },
            };
          }
          if (run.run && run.status) {
            await recordPreviewRun({
              db: this.env.APP_DB,
              id: preview.id,
              artifactDigest: preview.artifactDigest,
              runId: run.run.id,
              surface: run.run.surface,
              status: run.status,
              logs: (run.logs ?? []).slice(0, 16).map(({ level, message }) => ({
                level,
                message: this.secretRedactor
                  .redactLogMessage(message)
                  .slice(0, 512),
              })),
            });
          }
          return { ok: true, value: { ok: true } };
        }
        if (this.ctx.props.anonymousPreviewShare)
          throw new Error(
            "This operation is unavailable on anonymous preview shares.",
          );
        if (preview.target === "prod") {
          if (
            method === "workflowCreate" ||
            method === "packageEventDispatch" ||
            (method === "packageBoundCall" &&
              (args[0] as { op?: unknown } | undefined)?.op === "packageEvent")
          )
            throw new Error(
              "Production automation is unavailable in previews.",
            );
        } else {
          if (method === "packageSecretGet") {
            const input = args[0] as { alias?: unknown } | undefined;
            return {
              ok: true,
              value: {
                value: buildKodyDevMockSecret(String(input?.alias ?? "")),
              },
            };
          }
          if (method === "packageSecretHas")
            return { ok: true, value: { has: true } };
          if (
            !(
              method.startsWith("storage") ||
              method.startsWith("packageStorage") ||
              method.startsWith("realtime") ||
              method === "packageRuntimeVisitWork" ||
              method === "authenticatedFetch" ||
              method === "packageBoundFetch"
            ) &&
            method !== "packageBoundCall"
          ) {
            throw new Error("This operation is unavailable in mock previews.");
          }
          if (method === "packageBoundCall") {
            const input = args[0] as
              | {
                  op?: unknown;
                  alias?: unknown;
                  token?: unknown;
                  packageId?: unknown;
                }
              | undefined;
            if (input?.op !== "packageStorage") {
              await this.assertPackageBindingCapability(
                input?.token,
                input?.packageId,
              );
              if (input?.op === "packageSecretGet") {
                return {
                  ok: true,
                  value: {
                    value: buildKodyDevMockSecret(String(input.alias ?? "")),
                  },
                };
              }
              if (input?.op === "packageSecretHas")
                return { ok: true, value: { has: true } };
              throw new Error(
                "This operation is unavailable in mock previews.",
              );
            }
          }
        }
      }
      const call = this[method] as (...input: Array<unknown>) => unknown;
      const invoke = () => call.apply(this, Array.isArray(args) ? args : []);
      if (
        measure === true &&
        (method === "packageStorageGet" || method === "packageBoundCall")
      ) {
        const measurement: { timing?: PackageAppStorageTiming } = {};
        const value = await packageAppStorageTiming.run(measurement, invoke);
        return { ok: true, value, storageTiming: measurement.timing };
      }
      if (
        measure === "limiter" &&
        (method === "appRateLimit" ||
          method === "callCapability" ||
          method === "packageBoundCall")
      ) {
        const measurement: { lease?: "hit" | "miss" } = {};
        const value = await packageAppLimiterTiming.run(measurement, invoke);
        return { ok: true, value, limiterLease: measurement.lease };
      }
      return {
        ok: true,
        value: await invoke(),
      };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async packageRuntimeRunStart(input: {
    surface: "app_fetch" | "app_realtime";
    name?: string | null;
    sessionId?: string | null;
    metadata?: Record<string, unknown> | null;
    visitTicket?: string | null;
  }): Promise<RunRecordHandle | null> {
    const callerContext = await this.createCallerContext(
      null,
      input.visitTicket,
    );
    return beginRunRecord({
      env: this.env,
      userId: this.ctx.props.userId,
      request: callerContext.request,
      context: {
        packageId: this.ctx.props.packageId,
        kodyId: this.ctx.props.kodyId,
        sourceId: this.ctx.props.sourceId,
        publishedCommit: this.ctx.props.publishedCommit,
        surface: input.surface,
        name: input.name,
        sessionId: input.sessionId,
        metadata: input.metadata,
      },
      waitUntil: (promise) => {
        this.ctx.waitUntil(promise);
      },
    });
  }

  async packageRuntimeRunFinish(input: {
    run: RunRecordHandle | null;
    status: RunTerminalStatus;
    error?: unknown;
    logs?: Array<RunRecordLogInput>;
    metadata?: Record<string, unknown>;
  }) {
    const logs = redactRunRecordLogs(input.logs, this.secretRedactor);
    const error = redactRunRecordError(input.error, this.secretRedactor);
    const handle =
      input.run && input.metadata
        ? {
            ...input.run,
            context: {
              ...input.run.context,
              metadata: {
                ...input.run.context.metadata,
                ...input.metadata,
              },
            },
          }
        : input.run;
    const finishPromise = finishRunRecord({
      env: this.env,
      handle,
      status: input.status,
      error,
      logs,
    }).catch((finishError: unknown) => {
      console.warn("package-app-run-record-finish-failed", finishError);
    });
    this.ctx.waitUntil(finishPromise);
    return { ok: true };
  }

  async packageRuntimeVisitWork(
    token: string,
    ticket: string,
    state: "started" | "settled",
  ) {
    if (
      typeof token !== "string" ||
      !(await timingSafeEqualString(token, this.ctx.props.packageBindingToken))
    ) {
      throw new Error("Package binding capability is invalid.");
    }
    if (state !== "started" && state !== "settled") return;
    const visit = await this.requireVisit(ticket, {
      startWork: state === "started",
    });
    if (visit && state === "settled") {
      const update = settlePackageAppVisitWork(this.env.APP_DB, visit.nonce, {
        lazy: "lazy" in visit && visit.lazy,
        exp: visit.exp,
      });
      this.ctx.waitUntil(update);
      await update;
    }
    return { ok: true };
  }

  /**
   * Trusted per-package binding entry (GHSA-5fv3). The app wrapper calls it
   * with the per-build capability it alone holds; the package id it names
   * must be in the run grant set. Package code reaching `env.KODY_RUNTIME`
   * cannot present the capability, so it can only act as the run package.
   */
  async packageBoundCall(input: {
    token: string;
    packageId: string;
    op:
      | "capability"
      | "packageSecretGet"
      | "packageSecretHas"
      | "packageStorage"
      | "packageEvent"
      | "credentialClient";
    name?: string;
    args?: unknown;
    alias?: string;
    visitTicket?: string | null;
  }) {
    const packageId = await this.assertPackageBindingCapability(
      input?.token,
      input?.packageId,
    );
    const visitTicket = input.visitTicket;
    switch (input.op) {
      case "capability":
        return await this.callCapabilityAs(
          packageId,
          {
            name: String(input.name ?? ""),
            args: input.args,
          },
          visitTicket,
        );
      case "packageSecretGet":
        return await this.packageSecretGetAs(
          packageId,
          String(input.alias ?? ""),
          visitTicket,
        );
      case "packageSecretHas":
        return await this.packageSecretHasAs(
          packageId,
          String(input.alias ?? ""),
          visitTicket,
        );
      case "packageStorage":
        return await this.packageStorageCallAs(
          packageId,
          String(input.name ?? ""),
          input.args,
          visitTicket,
        );
      case "packageEvent":
        return await this.packageEventDispatchAs(
          packageId,
          input.args,
          visitTicket,
        );
      case "credentialClient":
        return await this.credentialClientCallAs(
          packageId,
          {
            name: String(input.name ?? ""),
            args: input.args,
          },
          visitTicket,
        );
      default:
        throw new Error("Unknown package binding operation.");
    }
  }

  async packageBoundFetch(
    token: string,
    packageId: string,
    request: Request,
    visitTicket?: string | null,
    changedIntrinsics?: unknown,
  ) {
    const boundPackageId = await this.assertPackageBindingCapability(
      token,
      packageId,
    );
    if (this.ctx.props.preview && !this.ctx.props.preview.target)
      return await this.fetchPreviewMock(request);
    const gatewayProps = this.ctx.props.gatewayProps;
    if (!gatewayProps || !workerExports?.KodyFetchGateway) {
      if (this.ctx.props.preview?.target === "prod")
        throw new Error("Prod preview fetch gateway is unavailable.");
      return await withDeadline(
        { label: "package_app.bound_fetch", timeoutMs: outboundFetchTimeoutMs },
        (signal) =>
          fetch(request, { signal: AbortSignal.any([request.signal, signal]) }),
      );
    }
    const visit = await this.requireVisit(visitTicket);
    const forwarded =
      typeof visitTicket === "string"
        ? withPackageAppVisitTicket(request, visitTicket)
        : request;
    return await runKodyGatewayFetch({
      env: this.env,
      props: {
        ...gatewayProps,
        boundPackageId,
        request: visit
          ? ((await this.createCallerContext(null, visitTicket)).request ??
            null)
          : null,
        credentialClientBinding: this.credentialBindingFor(visit),
        changedIntrinsics: normalizeChangedIntrinsicNames(changedIntrinsics),
      },
      request: forwarded,
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      changedIntrinsics: normalizeChangedIntrinsicNames(changedIntrinsics),
    });
  }
}
