import { type PackageAppWorkerConfig } from "./contract.ts";

// Bound by the host at the top of the entry module, before this code.
declare const __kodyPackageAppConfig: PackageAppWorkerConfig;

export const config = __kodyPackageAppConfig;
export const platform = config.platform;
