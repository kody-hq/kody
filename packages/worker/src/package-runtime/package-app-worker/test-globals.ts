/**
 * Node tests import the sandbox wrapper modules directly. In a Dynamic Worker
 * the host binds the config and appends the shared sandbox fragments in the
 * entry module's scope; here they are globals. Import this file before any
 * wrapper module.
 */
import { createGatewayResponseUnwrapSource } from "#mcp/sandbox-rpc-outcome.ts";
import { createCredentialClientRuntimeSource } from "#worker/mcp/execute-modules/credential-client-source.ts";
import { nullPackagesInvokeRewriteMessages } from "../unbound-runtime-helpers.ts";
import {
  packageAppWorkerConfigName,
  type PackageAppWorkerConfig,
} from "./contract.ts";

export const testPackageAppWorkerConfig: PackageAppWorkerConfig = {
  mainModule: "dist/app.js",
  preview: false,
  prodPreview: false,
  previewDispatch: false,
  rewriteNullPackagesInvoke: true,
  preloadMcpServerNames: false,
  packageBindingIds: [],
  packageBindingToken: "binding-token",
  identityOnlyOrgSlug: null,
  packageAppApexHostnames: ["kody.run", "legacy.example"],
  packageAppCookiePrefix: "",
  clockOffsetMs: 86_400_000,
  exposeDevErrors: false,
  platform: {
    runtimeModuleSpecifier: "./.__kody_virtual__/runtime.js",
    warmCpuSampleRate: 0,
    cpuSampleChannel: "kody.test.cpu-sample",
    requestIdHeader: "x-kody-test-request-id",
    visitTicketHeaderName: "x-kody-test-visit-ticket",
    anonymousVisitTicketPrefix: "anon:",
    visitorHeaderName: "x-kody-test-visitor",
    secretAuthorityHeaderName: "x-kody-test-secret-authority",
    reportedCallerHeader: "x-kody-test-reported-caller",
    gatewayRunLogWarningHeaderNames: [],
    syntheticHeaderName: "x-kody-test-synthetic",
    syntheticHeaderValue: "1",
    runtimeErrorHeader: "x-kody-test-runtime-error",
    runtimeRunIdHeader: "x-kody-test-runtime-run-id",
    dispatchTimingHeader: "x-kody-test-dispatch-timing",
    callerDisconnectGraceMs: 1000,
    callerDisconnectGraceExpiredLog: "grace-expired",
    callerDisconnectGraceExpiredMessage: "grace expired",
    clientDisconnectedErrorName: "ClientDisconnected",
    cookieNameDroppedLabel: "package-app-set-cookie-name-dropped",
    ...nullPackagesInvokeRewriteMessages,
  },
};

const fragments = new Function(
  `${createGatewayResponseUnwrapSource()}
${createCredentialClientRuntimeSource()}
return { __kodyUnwrapGatewayResponse, __kodyCreateCredentialRuntime };`,
)() as Record<string, unknown>;

Object.assign(globalThis, fragments, {
  [packageAppWorkerConfigName]: testPackageAppWorkerConfig,
});
