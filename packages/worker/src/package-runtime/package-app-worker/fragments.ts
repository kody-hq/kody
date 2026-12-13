/**
 * Sandbox source the host appends to the entry module as text because other
 * sandboxes (execute, `kody dev`) embed the same builders:
 * `createGatewayResponseUnwrapSource`, `createIntrinsicChangeDetectorSource`
 * and `createCredentialClientRuntimeSource`. They are plain function
 * declarations in the entry module's scope; these wrappers are their types.
 * `captureReportedCallerSource` is declared where it is called because it
 * reads a fixed stack depth.
 */

declare function __kodyUnwrapGatewayResponse(
  response: Response,
): Promise<Response>;
declare function __kodyChangedIntrinsics(): Array<string>;
declare function __kodyCreateCredentialRuntime(
  call: (name: string, args?: unknown) => unknown,
): CredentialRuntime;

export type CredentialRuntime = {
  credential: unknown;
  credentials: unknown;
};

export function unwrapGatewayResponse(response: Response) {
  return __kodyUnwrapGatewayResponse(response);
}

export function changedIntrinsics() {
  return __kodyChangedIntrinsics();
}

export function createCredentialClientRuntime(
  call: (name: string, args?: unknown) => unknown,
) {
  return __kodyCreateCredentialRuntime(call);
}
