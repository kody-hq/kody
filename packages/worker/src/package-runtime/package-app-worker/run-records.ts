import { type SettledBridge } from "./bridge.ts";
import { platform } from "./config.ts";
import { type CapturedLog } from "./console-capture.ts";
import { packageBindingToken } from "./package-bindings.ts";
import { timingNow, traceAppPhase, type AppTiming } from "./tracing.ts";

export type RunBridge = Pick<
  SettledBridge,
  "packageRuntimeRunStart" | "packageRuntimeRunFinish"
>;

/** Preview run records carry the build's binding capability. */
export function bindPreviewRunBridge(runtimeBridge: SettledBridge): RunBridge {
  return {
    packageRuntimeRunStart: (run) =>
      runtimeBridge.packageRuntimeRunStart(run, packageBindingToken),
    packageRuntimeRunFinish: (run) =>
      runtimeBridge.packageRuntimeRunFinish(run, packageBindingToken),
  };
}

type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

export async function startRuntimeRun(
  runtimeBridge: RunBridge,
  input: Record<string, unknown>,
) {
  try {
    return await runtimeBridge.packageRuntimeRunStart(input);
  } catch (error) {
    console.warn("package-app-run-record-start-failed", error);
    return null;
  }
}

export type RunFinish = {
  status: "success" | "error";
  error?: { name: string; message: string };
  metadata?: Record<string, unknown>;
};

export function finishRuntimeRun(
  runtimeBridge: RunBridge,
  executionCtx: WaitUntilContext,
  input: RunFinish & { run: Promise<unknown>; logs: Array<CapturedLog> },
) {
  // Begin is a WorkerEntrypoint RPC even though beginRunRecord itself is
  // synchronous. Await it only inside waitUntil, chained before finish, so
  // the HTTP/realtime response is not blocked on minting the handle.
  executionCtx.waitUntil(
    (async () => {
      const run = await input.run;
      await runtimeBridge.packageRuntimeRunFinish({
        ...input,
        run,
      });
    })(),
  );
}

export async function readRuntimeRunId(runtimeRun: Promise<unknown>) {
  try {
    const run = (await runtimeRun) as { id?: unknown } | null;
    return run && typeof run.id === "string" ? run.id : null;
  } catch (error) {
    console.warn("package-app-run-record-read-failed", error);
    return null;
  }
}

export function trackVisitWork<Context extends WaitUntilContext>(
  runtimeBridge: SettledBridge,
  executionCtx: Context,
  ticket: string | null,
  timing: AppTiming | null = null,
) {
  const signal = async (state: "started" | "settled") =>
    runtimeBridge.packageRuntimeVisitWork(packageBindingToken, ticket, state);
  let started: Promise<boolean> | undefined;
  let closed = false;
  const pending = new Set<Promise<unknown>>();
  const waitUntil = (work: unknown) => {
    const promise = Promise.resolve(work);
    if (!ticket || closed) {
      void promise.catch(() => {});
      throw new Error("Package app waitUntil requires an active visit.");
    }
    if (!started) {
      const startedAt = timing ? timingNow() : 0;
      started = traceAppPhase("kody.app.visit_start_rpc", () =>
        signal("started"),
      ).then(
        () => {
          if (timing) timing.visitStartRpc = timingNow() - startedAt;
          return true;
        },
        (error: unknown) => {
          if (timing) timing.visitStartRpc = timingNow() - startedAt;
          console.warn("package-app-visit-work-start-failed", error);
          return false;
        },
      );
    }
    pending.add(promise);
    const remove = () => pending.delete(promise);
    promise.then(remove, remove);
    executionCtx.waitUntil(
      started.then((live) => (live ? promise : undefined)),
    );
  };
  const ctx = new Proxy(executionCtx, {
    get(target, key) {
      if (key === "waitUntil") return waitUntil;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let finished = false;
  const finish = () => {
    if (finished) return started;
    finished = true;
    if (!started) {
      closed = true;
      return;
    }
    const live = started;
    executionCtx.waitUntil(
      (async () => {
        const isLive = await live;
        if (isLive) {
          while (pending.size) await Promise.allSettled(pending);
        }
        closed = true;
        if (isLive) await signal("settled");
      })().catch((error: unknown) =>
        console.warn("package-app-visit-work-cleanup-failed", error),
      ),
    );
    return started;
  };
  const markResponseWait = () => {
    if (!timing || !started) return;
    const waitStartedAt = timingNow();
    return () => {
      timing.visitStartResponseWait = timingNow() - waitStartedAt;
    };
  };
  return {
    ctx,
    waitUntil,
    finish,
    markResponseWait,
    async withResponse(response: Response) {
      const markWaited = markResponseWait();
      if (
        !ticket ||
        !response.body ||
        response.webSocket ||
        response.status === 101
      ) {
        await finish();
        markWaited?.();
        return response;
      }
      // Register before the host can mark the response complete.
      await started;
      markWaited?.();
      const reader = response.body.getReader();
      return new Response(
        new ReadableStream({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                await finish();
                controller.close();
              } else {
                controller.enqueue(value);
              }
            } catch (error) {
              await finish();
              throw error;
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              await finish();
            }
          },
        }),
        response,
      );
    },
  };
}

// When the caller disconnects, the runtime cancels this invocation and only
// waitUntil work keeps running. Holding the handler in waitUntil lets it
// finish and record its outcome. A handler still running after the grace is
// reported instead of leaving the run without an outcome.
export function serveThroughCallerDisconnect<T>(
  executionCtx: WaitUntilContext,
  request: Request,
  input: {
    graceMs: number;
    handle: () => Promise<T>;
    onDisconnect: (elapsedMs: number) => void;
    onGraceExpired: () => void;
  },
) {
  const startedAt = Date.now();
  const handled = input.handle();
  let settled = false;
  const done = handled.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  executionCtx.waitUntil(done);
  const onDisconnect = () => {
    if (settled) return;
    input.onDisconnect(Date.now() - startedAt);
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise((resolve) => {
      graceTimer = setTimeout(resolve, input.graceMs);
    });
    executionCtx.waitUntil(
      Promise.race([done, grace]).then(() => {
        clearTimeout(graceTimer);
        if (!settled) input.onGraceExpired();
      }),
    );
  };
  const signal = request.signal;
  if (signal?.aborted) {
    onDisconnect();
  } else {
    signal?.addEventListener("abort", onDisconnect, { once: true });
  }
  return handled;
}

export function collectQueryParamNames(url: URL) {
  return [...new Set(url.searchParams.keys())];
}

export function isSyntheticPackageAppRequest(request: Request) {
  return (
    request.headers.get(platform.syntheticHeaderName) ===
    platform.syntheticHeaderValue
  );
}

export function withoutAuthorRuntimeErrorHeader(response: Response) {
  if (!response?.headers?.has(platform.runtimeErrorHeader)) {
    return response;
  }
  try {
    const headers = new Headers(response.headers);
    headers.delete(platform.runtimeErrorHeader);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    // Body may be locked/disturbed; still drop the internal marker so serve
    // does not treat an authored 5xx as a runtime throw.
    const fallbackHeaders = new Headers(response.headers);
    fallbackHeaders.delete(platform.runtimeErrorHeader);
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: fallbackHeaders,
    });
  }
}

export function tagPackageAppRuntimeRun(
  response: Response,
  runtimeRunId: string | null,
) {
  if (!runtimeRunId || !response || response.status < 500) return response;
  try {
    const headers = new Headers(response.headers);
    headers.delete(platform.runtimeErrorHeader);
    headers.set(platform.runtimeRunIdHeader, runtimeRunId);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    const fallbackHeaders = new Headers(response.headers);
    fallbackHeaders.delete(platform.runtimeErrorHeader);
    fallbackHeaders.set(platform.runtimeRunIdHeader, runtimeRunId);
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: fallbackHeaders,
    });
  }
}
