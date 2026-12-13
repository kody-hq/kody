/**
 * The package-app sandbox wrapper: the entry module of every package app's
 * Dynamic Worker. `tools/build-worker-bundler-modules.ts` bundles it to one
 * module string; the host prepends the per-app config and appends the shared
 * sandbox fragments (see `./contract.ts`, `./fragments.ts`).
 *
 * Import order is load order. `./tracing.ts` reads the real clock before
 * `./clock.ts` may shift it, and `./fetch-guard.ts` installs the wrapper's
 * `fetch` before the appended intrinsic snapshot is taken.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  dispatchDiagnostics,
  markCpuSample,
  moduleEvalStartedAt,
  timeAppPhase,
  timingNow,
  traceAppPhase,
  type AppTiming,
  type DispatchDiagnostics,
} from "./tracing.ts";
import "./clock.ts";
import "./fetch-guard.ts";
import {
  settledBridge,
  type PackageAppWorkerEnv,
  type SettledBridge,
} from "./bridge.ts";
import { config, platform } from "./config.ts";
import { createConsoleLogCapture } from "./console-capture.ts";
import { packageAppRuntimeBindingName } from "./contract.ts";
import {
  enrichUnboundPackagesInvokeError,
  serializeRuntimeError,
} from "./errors.ts";
import {
  buildFacetClassExportName,
  buildFacetName,
  createFacetStorageId,
} from "./facets.ts";
import { runtimeStorage, runUserCode } from "./package-bindings.ts";
import {
  bindPreviewRunBridge,
  collectQueryParamNames,
  finishRuntimeRun,
  isSyntheticPackageAppRequest,
  readRuntimeRunId,
  serveThroughCallerDisconnect,
  startRuntimeRun,
  tagPackageAppRuntimeRun,
  trackVisitWork,
  withoutAuthorRuntimeErrorHeader,
  type RunFinish,
} from "./run-records.ts";
import {
  createInternalDurableObjectState,
  createPackageAppEnv,
  createRuntime,
  type UserExport,
} from "./runtime.ts";
import { scrubPackageAppSetCookies } from "./set-cookie.ts";
import {
  identityOnlyVisitor,
  packageAppWaitUntil,
  readIdentityOnlyVisitor,
  readVisitTicket,
  ticketNamesVisitor,
  visitStorage,
} from "./visit.ts";

export { packageAppWaitUntil as __kodyPackageAppWaitUntil };

type UserModule = Record<string, unknown>;
type Handler = (...args: Array<unknown>) => unknown;
type RealtimeTarget = { onRealtimeEvent?: unknown };

let isolateServedFetch = false;

// A variable, so the wrapper bundle leaves this import for the sandbox.
const mainModuleSpecifier = `./${config.mainModule}`;
function importUserModule(): Promise<UserModule> {
  return import(mainModuleSpecifier);
}

/** Preview run records are signed with the build's binding capability. */
function runBridgeFor(runtimeBridge: SettledBridge) {
  return config.preview ? bindPreviewRunBridge(runtimeBridge) : runtimeBridge;
}

// Entrypoints that statically reference kody.mcp preload the server names;
// everything else lists them on the first kody.mcp touch.
async function mcpServerNamesFor(runtimeBridge: SettledBridge) {
  return config.preloadMcpServerNames
    ? ((await runtimeBridge
        .listMcpServerNames()
        .catch(() => [])) as Array<unknown>)
    : () => runtimeBridge.listMcpServerNames().catch(() => []);
}

function resolveRealtimeHandler(userModule: UserModule, facetName: unknown) {
  const facetExportName = buildFacetClassExportName(facetName);
  if (typeof userModule[facetExportName] === "function") {
    return {
      kind: "class",
      exported: userModule[facetExportName] as UserExport,
    } as const;
  }
  if (typeof userModule.handleRealtimeEvent === "function") {
    return {
      kind: "function",
      exported: userModule.handleRealtimeEvent as Handler,
    } as const;
  }
  const candidate: unknown = userModule.default ?? userModule;
  if (
    candidate &&
    typeof (candidate as RealtimeTarget).onRealtimeEvent === "function"
  ) {
    return {
      kind: "bound-method",
      exported: candidate as { onRealtimeEvent: Handler },
    } as const;
  }
  if (
    typeof candidate === "function" &&
    typeof (candidate as { prototype?: RealtimeTarget | null }).prototype
      ?.onRealtimeEvent === "function"
  ) {
    return {
      kind: "class",
      exported: candidate as UserExport,
    } as const;
  }
  return null;
}

type RealtimePayload = {
  __kodyVisitTicket?: unknown;
  facet?: unknown;
  topic?: unknown;
  sessionId?: unknown;
  visitor?: Parameters<typeof identityOnlyVisitor>[0];
} & Record<string, unknown>;

class PackageAppWorker extends WorkerEntrypoint<PackageAppWorkerEnv> {
  override async fetch(request: Request) {
    const startedAt = timingNow();
    traceAppPhase("kody.app.wrapper_entry", (span) => {
      if (span?.isTraced) {
        const requestId = request.headers.get(platform.requestIdHeader);
        if (requestId) span.setAttribute("kody.request_id", requestId);
      }
    });
    const cold = !isolateServedFetch;
    isolateServedFetch = true;
    markCpuSample(request, cold);
    const timing: AppTiming = {
      userModule: null,
      handler: null,
      wrapperToUserFetch: null,
    };
    const diagnostics: DispatchDiagnostics = {};
    const response = await traceAppPhase("kody.app.request", (span) => {
      if (span?.isTraced) {
        span.setAttribute("kody.app.cold", cold);
        const requestId = request.headers.get(platform.requestIdHeader);
        if (requestId) span.setAttribute("kody.request_id", requestId);
      }
      return dispatchDiagnostics.run(diagnostics, () =>
        this.#serveAppRequest(request, timing, startedAt),
      );
    });
    if (!response || response.webSocket || response.status === 101) {
      return response;
    }
    try {
      const tagged = new Response(response.body, response);
      tagged.headers.set(
        platform.dispatchTimingHeader,
        (cold ? "1," : "0,") +
          startedAt +
          "," +
          (timing.userModule ?? "") +
          "," +
          (timing.handler ?? "") +
          ";" +
          (cold && moduleEvalStartedAt > 0 && startedAt >= moduleEvalStartedAt
            ? startedAt - moduleEvalStartedAt
            : "") +
          "," +
          (diagnostics.storageRpc ?? "") +
          "," +
          (diagnostics.storage?.bridgeToDoMs ?? "") +
          "," +
          (diagnostics.storage?.doReadMs ?? "") +
          "," +
          (diagnostics.limiterRpc ?? "") +
          "," +
          (diagnostics.limiterLease ?? "") +
          ";" +
          (timing.wrapperToUserFetch ?? "") +
          ";" +
          [
            timing.runtimeImport,
            timing.visitStartRpc,
            timing.visitStartResponseWait,
          ].join(","),
      );
      return tagged;
    } catch {
      return response;
    }
  }

  async #serveAppRequest(
    request: Request,
    timing: AppTiming,
    startedAt: number,
  ): Promise<Response> {
    const runtimeBridge = settledBridge(this.env[packageAppRuntimeBindingName]);
    const runBridge = runBridgeFor(runtimeBridge);
    const requestUrl = new URL(request.url);
    // Read before any package code runs. Ticket and visitor stay in ALS
    // for this request only; they never enter module scope.
    const visitTicket = readVisitTicket(request);
    const identityOnly = ticketNamesVisitor(visitTicket)
      ? null
      : readIdentityOnlyVisitor(request);
    const runtimeRun = startRuntimeRun(runBridge, {
      surface: "app_fetch",
      name: requestUrl.pathname,
      visitTicket,
      metadata: {
        method: request.method,
        queryParamNames: collectQueryParamNames(requestUrl),
        ...(isSyntheticPackageAppRequest(request) ? { synthetic: true } : {}),
      },
    });
    const consoleCapture = createConsoleLogCapture();
    const runtime = createRuntime(
      runtimeBridge,
      this.env.__kodyPackageContext ?? null,
      this.env.__kodyPackageApps ?? null,
      await mcpServerNamesFor(runtimeBridge),
      identityOnly,
    );
    let runFinished = false;
    const finishRun = (finish: RunFinish) => {
      if (runFinished) return;
      runFinished = true;
      finishRuntimeRun(runBridge, this.ctx, {
        run: runtimeRun,
        ...finish,
        logs: consoleCapture.logs,
      });
    };
    return await serveThroughCallerDisconnect(this.ctx, request, {
      graceMs: platform.callerDisconnectGraceMs,
      onDisconnect: (elapsedMs) => {
        console.warn(
          "package-app-caller-disconnected " +
            JSON.stringify({
              elapsedMs,
              graceMs: platform.callerDisconnectGraceMs,
            }),
        );
      },
      onGraceExpired: () => {
        console.error(platform.callerDisconnectGraceExpiredLog);
        finishRun({
          status: "error",
          error: {
            name: platform.clientDisconnectedErrorName,
            message: platform.callerDisconnectGraceExpiredMessage,
          },
        });
      },
      handle: async () => {
        let visitWork:
          ReturnType<typeof trackVisitWork<typeof this.ctx>> | undefined;
        try {
          const work = trackVisitWork(
            runtimeBridge,
            this.ctx,
            visitTicket,
            timing,
          );
          visitWork = work;
          consoleCapture.install();
          const serve = () =>
            visitStorage.run(
              { ticket: visitTicket, waitUntil: work.waitUntil },
              async () =>
                await runtimeStorage.run(
                  runtime,
                  async () =>
                    await runUserCode(
                      this.env,
                      async () => {
                        const userModule = await timeAppPhase(
                          "kody.app.user_module",
                          timing,
                          "userModule",
                          importUserModule,
                        );
                        const runtimeEnv = createPackageAppEnv(
                          this.env,
                          userModule,
                          runtimeBridge,
                        );
                        const candidate = (userModule.default ?? userModule) as
                          Handler | { fetch?: unknown } | null;
                        const fetchHandler =
                          typeof candidate === "function"
                            ? candidate
                            : candidate && typeof candidate.fetch === "function"
                              ? (candidate.fetch.bind(candidate) as Handler)
                              : null;
                        if (!fetchHandler) {
                          throw new Error(
                            "Package apps must default export a fetch handler or an object with fetch().",
                          );
                        }
                        return (await timeAppPhase(
                          "kody.app.handler",
                          timing,
                          "handler",
                          () => {
                            timing.wrapperToUserFetch = Math.max(
                              0,
                              timingNow() - startedAt,
                            );
                            return fetchHandler(request, runtimeEnv, work.ctx);
                          },
                        )) as Response;
                      },
                      identityOnly,
                      timing,
                    ),
                ),
            );
          const response = await (config.preview
            ? consoleCapture.run(serve)
            : serve());
          // Authors (or proxied upstreams) must not set the internal throw
          // marker; only the catch path below may attach it.
          let outgoing = withoutAuthorRuntimeErrorHeader(response);
          // Strip Set-Cookie Domain that would cover the package-app apex or
          // another tenant. Warn into consoleCapture so Activity shows it.
          const scrubbedCookies = scrubPackageAppSetCookies(
            outgoing,
            requestUrl.hostname,
          );
          outgoing = scrubbedCookies.response;
          if (scrubbedCookies.stripped.length > 0) {
            // Activity capture stringifies args; keep details as one JSON string.
            console.warn(
              "package-app-set-cookie-domain-stripped " +
                JSON.stringify({
                  hostname: requestUrl.hostname,
                  pathname: requestUrl.pathname,
                  stripped: scrubbedCookies.stripped,
                }),
            );
          }
          if (scrubbedCookies.dropped.length > 0) {
            console.warn(
              `${platform.cookieNameDroppedLabel} ` +
                JSON.stringify({
                  hostname: requestUrl.hostname,
                  pathname: requestUrl.pathname,
                  dropped: scrubbedCookies.dropped,
                }),
            );
          }
          if (outgoing && outgoing.status >= 500) {
            const runtimeRunId = await readRuntimeRunId(runtimeRun);
            console.error("package-app-runtime-http-error", {
              runtimeRunId,
              httpStatus: outgoing.status,
            });
            outgoing = tagPackageAppRuntimeRun(outgoing, runtimeRunId);
          }
          finishRun({
            status:
              config.preview && response.status >= 500 ? "error" : "success",
            metadata: {
              httpStatus: response.status,
            },
          });
          if (request.method === "HEAD") {
            const markWaited = work.markResponseWait();
            await work.finish();
            markWaited?.();
            return outgoing;
          }
          return await work.withResponse(outgoing);
        } catch (error) {
          const markWaited = visitWork?.markResponseWait();
          await visitWork?.finish();
          markWaited?.();
          const enrichedError = enrichUnboundPackagesInvokeError(error);
          const runtimeRunId = await readRuntimeRunId(runtimeRun);
          const serializedError = serializeRuntimeError(enrichedError);
          consoleCapture.recordError(
            "package-app-runtime-threw",
            serializedError.name + ": " + serializedError.message,
            JSON.stringify({ runtimeRunId }),
          );
          finishRun({
            status: "error",
            error: serializedError,
          });
          // Dynamic Worker fetch does not preserve custom Error properties.
          // Return a tagged 500 so the serve path can log runtimeRunId and
          // render the package-entrypoint error page.
          const headers = new Headers({
            [platform.runtimeErrorHeader]: "1",
          });
          if (runtimeRunId) {
            headers.set(platform.runtimeRunIdHeader, runtimeRunId);
          }
          if (config.exposeDevErrors) {
            const stack = (enrichedError as { stack?: unknown } | null)?.stack;
            headers.set("content-type", "application/json");
            return new Response(
              JSON.stringify({
                ...serializedError,
                stack: enrichedError && typeof stack === "string" ? stack : "",
              }),
              { status: 500, headers },
            );
          }
          return new Response(null, { status: 500, headers });
        } finally {
          consoleCapture.restore();
        }
      },
    });
  }

  async handleRealtimeEvent(payload: RealtimePayload | null | undefined) {
    const runtimeBridge = settledBridge(this.env[packageAppRuntimeBindingName]);
    const runBridge = runBridgeFor(runtimeBridge);
    const visitTicket =
      payload && typeof payload.__kodyVisitTicket === "string"
        ? payload.__kodyVisitTicket
        : null;
    const { __kodyVisitTicket: _visitTicket, ...userPayload } = payload ?? {};
    const identityOnly = config.preview
      ? identityOnlyVisitor(userPayload.visitor)
      : null;
    const runtimeRun = startRuntimeRun(runBridge, {
      surface: "app_realtime",
      name: buildFacetName(payload?.facet),
      visitTicket,
      sessionId: payload?.sessionId,
      metadata: {
        facet: payload?.facet,
        topic: payload?.topic,
      },
    });
    const consoleCapture = createConsoleLogCapture();
    const runtime = createRuntime(
      runtimeBridge,
      this.env.__kodyPackageContext ?? null,
      this.env.__kodyPackageApps ?? null,
      await mcpServerNamesFor(runtimeBridge),
      identityOnly,
    );
    let visitWork:
      ReturnType<typeof trackVisitWork<typeof this.ctx>> | undefined;
    try {
      const work = trackVisitWork(runtimeBridge, this.ctx, visitTicket);
      visitWork = work;
      consoleCapture.install();
      const dispatch = () =>
        visitStorage.run(
          { ticket: visitTicket, waitUntil: work.waitUntil },
          async () =>
            await runtimeStorage.run(
              runtime,
              async () =>
                await runUserCode(
                  this.env,
                  async () => {
                    const userModule = await importUserModule();
                    const runtimeEnv = createPackageAppEnv(
                      this.env,
                      userModule,
                      runtimeBridge,
                    );
                    const resolved = resolveRealtimeHandler(
                      userModule,
                      userPayload?.facet,
                    );
                    if (!resolved) {
                      return { actions: [] };
                    }
                    if (resolved.kind === "function") {
                      return await resolved.exported(
                        userPayload,
                        runtimeEnv,
                        work.ctx,
                      );
                    }
                    if (resolved.kind === "bound-method") {
                      return await resolved.exported.onRealtimeEvent(
                        userPayload,
                        runtimeEnv,
                        work.ctx,
                      );
                    }
                    const state = createInternalDurableObjectState(
                      runtimeBridge,
                      createFacetStorageId(
                        this.env.__kodyPackageContext ?? null,
                        userPayload?.facet,
                      ),
                    );
                    const instance = Object.create(
                      resolved.exported.prototype as object,
                    ) as { ctx: unknown; env: unknown } & RealtimeTarget;
                    instance.ctx = state;
                    instance.env = runtimeEnv;
                    if (typeof instance.onRealtimeEvent !== "function") {
                      throw new Error(
                        `Package app facet "${buildFacetName(userPayload?.facet)}" must implement onRealtimeEvent().`,
                      );
                    }
                    return await instance.onRealtimeEvent(
                      userPayload,
                      runtimeEnv,
                      work.ctx,
                    );
                  },
                  identityOnly,
                ),
            ),
        );
      const result = await (config.preview
        ? consoleCapture.run(dispatch)
        : dispatch());
      finishRuntimeRun(runBridge, this.ctx, {
        run: runtimeRun,
        status: "success",
        logs: consoleCapture.logs,
      });
      return result;
    } catch (error) {
      const enrichedError = enrichUnboundPackagesInvokeError(error);
      const serializedError = serializeRuntimeError(enrichedError);
      consoleCapture.recordError(
        "package-app-runtime-threw",
        serializedError.name + ": " + serializedError.message,
      );
      finishRuntimeRun(runBridge, this.ctx, {
        run: runtimeRun,
        status: "error",
        error: serializedError,
        logs: consoleCapture.logs,
      });
      throw enrichedError;
    } finally {
      await visitWork?.finish();
      consoleCapture.restore();
    }
  }
}

type PreviewInvocation = {
  visitTicket?: string | null;
  path: unknown;
  params: unknown;
  runId: unknown;
  surface: unknown;
};

/** Preview builds that dispatch exports directly also answer `invokePreview`. */
class PreviewDispatchPackageAppWorker extends PackageAppWorker {
  async invokePreview(input: PreviewInvocation) {
    const runtimeBridge = settledBridge(this.env[packageAppRuntimeBindingName]);
    const runBridge = bindPreviewRunBridge(runtimeBridge);
    const capture = createConsoleLogCapture();
    const runtime = createRuntime(
      runtimeBridge,
      this.env.__kodyPackageContext ?? null,
      this.env.__kodyPackageApps ?? null,
      await mcpServerNamesFor(runtimeBridge),
    );
    let result: string | undefined;
    let visitWork:
      ReturnType<typeof trackVisitWork<typeof this.ctx>> | undefined;
    try {
      const ticket = input.visitTicket ?? null;
      const work = trackVisitWork(runtimeBridge, this.ctx, ticket);
      visitWork = work;
      result = await capture.run(() =>
        visitStorage.run({ ticket, waitUntil: work.waitUntil }, () =>
          runtimeStorage.run(runtime, () =>
            runUserCode(this.env, async () => {
              const module = (await importUserModule()) as {
                __kodyPreviewDispatch: (
                  path: unknown,
                  params: unknown,
                ) => unknown;
              };
              const value = await module.__kodyPreviewDispatch(
                input.path,
                input.params,
              );
              const json = JSON.stringify(value ?? null);
              if (!json || new TextEncoder().encode(json).length > 102400)
                throw new Error(
                  "Preview result must be JSON under the size limit.",
                );
              return json;
            }),
          ),
        ),
      );
    } catch (error) {
      const serialized = serializeRuntimeError(error);
      capture.recordError(serialized.name + ": " + serialized.message);
    } finally {
      void visitWork?.finish();
    }
    const status = result === undefined ? "error" : "success";
    await runBridge.packageRuntimeRunFinish({
      run: { id: input.runId, surface: input.surface },
      status,
      logs: capture.logs,
    });
    return { status, ...(result !== undefined && { result }) };
  }
}

const PackageAppWorkerEntrypoint: typeof PackageAppWorker =
  config.previewDispatch ? PreviewDispatchPackageAppWorker : PackageAppWorker;

export { PackageAppWorkerEntrypoint as PackageAppWorker };
