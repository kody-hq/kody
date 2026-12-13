import { platform } from "./config.ts";
import { unwrapGatewayResponse } from "./fragments.ts";
import { currentVisitTicket } from "./visit.ts";

// From `captureReportedCallerSource`, appended to the entry module by the
// host. It reads a fixed stack depth, so the patched fetch calls it directly.
declare function __kodyCaptureReportedCaller(): string | null;

const evaluateFetchPatchedSymbol = Symbol.for("kody.evaluateFetchPatched");
const globalFlags = globalThis as unknown as Record<
  symbol,
  boolean | undefined
>;

if (!globalFlags[evaluateFetchPatchedSymbol]) {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(
      init?.headers ??
        (input && typeof input === "object" && "headers" in input
          ? input.headers
          : undefined),
    );
    // Identity never rides on a header (GHSA-5fv3); strip any forgery.
    headers.delete(platform.secretAuthorityHeaderName);
    headers.delete(platform.visitTicketHeaderName);
    headers.delete(platform.reportedCallerHeader);
    const reportedCaller = __kodyCaptureReportedCaller();
    if (reportedCaller)
      headers.set(platform.reportedCallerHeader, reportedCaller);
    const visitTicket = currentVisitTicket();
    if (visitTicket) headers.set(platform.visitTicketHeaderName, visitTicket);
    // Leave x-kody-credential-client alone: globalOutbound KodyFetchGateway
    // matches it against the run binding on its props and places the
    // credential. Stripping it would send an unauthenticated upstream
    // request; throwing would block legitimate credential().fetch.
    return nativeFetch(input, { ...init, headers })
      .then(unwrapGatewayResponse)
      .then((response) => {
        for (const name of platform.gatewayRunLogWarningHeaderNames) {
          const warning = response.headers.get(name);
          if (warning) console.warn(warning);
        }
        return response;
      });
  }) as typeof fetch;
  globalFlags[evaluateFetchPatchedSymbol] = true;
}
