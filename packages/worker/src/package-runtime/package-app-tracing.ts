import * as workers from "cloudflare:workers";

const tracing = (workers as Partial<typeof workers>).tracing;

export function tracePackageAppPhase<T>(
  name: string,
  run: (span?: Span) => T,
): T {
  return tracing?.enterSpan ? tracing.enterSpan(name, run) : run();
}

export function tracePackageAppRequestPhase<T>(
  name: string,
  requestId: string | null | undefined,
  run: (span?: Span) => T,
): T {
  return tracePackageAppPhase(name, (span) => {
    if (span?.isTraced && requestId)
      span.setAttribute("kody.request_id", requestId);
    return run(span);
  });
}
