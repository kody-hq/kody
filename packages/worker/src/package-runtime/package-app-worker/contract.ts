/**
 * What the host and the package-app sandbox wrapper agree on. The wrapper
 * (`./entry.ts` and its siblings) is prebuilt to one module string by
 * `tools/build-worker-bundler-modules.ts`; the host prepends this config as
 * data, so nothing per-app is spliced into the wrapper's code. Keep this file
 * dependency-free: the sandbox bundle inlines it.
 */

export const packageAppEntrypointName = "PackageAppWorker";
export const packageAppRuntimeBindingName = "KODY_RUNTIME";
/** Module-private name the host binds the config to in the entry module. */
export const packageAppWorkerConfigName = "__kodyPackageAppConfig";

/** Platform constants the wrapper reads. The same for every app. */
export type PackageAppWorkerPlatform = {
  /** Relative specifier of the virtual `kody:runtime` module. */
  runtimeModuleSpecifier: string;
  warmCpuSampleRate: number;
  cpuSampleChannel: string;
  requestIdHeader: string;
  visitTicketHeaderName: string;
  anonymousVisitTicketPrefix: string;
  visitorHeaderName: string;
  secretAuthorityHeaderName: string;
  reportedCallerHeader: string;
  gatewayRunLogWarningHeaderNames: ReadonlyArray<string>;
  syntheticHeaderName: string;
  syntheticHeaderValue: string;
  runtimeErrorHeader: string;
  runtimeRunIdHeader: string;
  dispatchTimingHeader: string;
  callerDisconnectGraceMs: number;
  callerDisconnectGraceExpiredLog: string;
  callerDisconnectGraceExpiredMessage: string;
  clientDisconnectedErrorName: string;
  cookieNameDroppedLabel: string;
  packagesUnboundNextStep: string;
  packagesUnboundHelperSuffix: string;
};

export type PackageAppWorkerConfig = {
  /** The app's bundled entry module, relative to the wrapper. */
  mainModule: string;
  preview: boolean;
  prodPreview: boolean;
  previewDispatch: boolean;
  rewriteNullPackagesInvoke: boolean;
  preloadMcpServerNames: boolean;
  /** Package ids that get a trusted per-package binding (the run grant set). */
  packageBindingIds: ReadonlyArray<string>;
  /** Per-build bridge capability; lives only in the entry module's scope. */
  packageBindingToken: string;
  /**
   * Owning org slug. The shared worker reads `X-Kody-Visitor` per request
   * for identity-only `metaGetCurrentUser` when there is no visit ticket.
   * A ticket means the visitor acts as themselves and the bridge answers.
   */
  identityOnlyOrgSlug: string | null;
  /**
   * Package-app apex hostnames (canonical + legacy), normalized. Used to
   * strip Set-Cookie Domain attributes that would cover the shared apex or
   * another tenant.
   * Remove when: production `PACKAGE_APP_LEGACY_HOSTS` is empty and legacy `/packages` mount and `/_kody/auth` hits stay at zero.
   */
  packageAppApexHostnames: ReadonlyArray<string>;
  packageAppCookiePrefix: string;
  /** `kody dev --clock` offset; zero leaves `Date` alone. */
  clockOffsetMs: number;
  /**
   * Local `kody dev` stack only: a thrown handler error rides the internal
   * 500 as `{ name, message, stack }` JSON so serve can hand it to the dev
   * proxy. Hosted Kody keeps an empty body.
   */
  exposeDevErrors: boolean;
  platform: PackageAppWorkerPlatform;
};
