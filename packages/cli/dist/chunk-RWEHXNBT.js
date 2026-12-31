import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  isPackageAppId
} from "./chunk-AXHBQLFY.js";

// ../shared/src/package-app-host-label.ts
var packageAppHostLabelSeparator = "--";
var packageAppHostLabelMaxLength = 63;
var packageAppHostLabelReservedLeaves = /* @__PURE__ */ new Set(["xn"]);
function isPackageAppHostLabelReservedPackageLeaf(leaf) {
  return packageAppHostLabelReservedLeaves.has(leaf.trim().toLowerCase());
}
function buildPackageAppHostLabel(input) {
  const appId = input.appId?.trim().toLowerCase();
  const base = `${input.leaf.trim().toLowerCase()}${packageAppHostLabelSeparator}${input.handle.trim().toLowerCase()}`;
  return appId ? `${appId}${packageAppHostLabelSeparator}${base}` : base;
}

// ../shared/src/public-urls.ts
function buildUsernamePathPrefix(username) {
  return `/@${encodeURIComponent(username.trim())}`;
}
function buildRestPathSuffix(restPath) {
  const trimmed = restPath?.trim();
  return trimmed ? `/${trimmed.replace(/^\/+/, "")}` : "";
}
var packageAppMountAppSeparator = "@";
function buildPackageAppMountSegment(input) {
  const kodyId = input.kodyId.trim();
  const appId = input.appId?.trim().toLowerCase();
  return appId ? `${kodyId}${packageAppMountAppSeparator}${appId}` : kodyId;
}
function buildPackageAppPath(input) {
  return `${buildUsernamePathPrefix(input.username)}/packages/${encodeURIComponent(
    buildPackageAppMountSegment(input)
  )}${buildRestPathSuffix(input.restPath)}`;
}
var packageAppOpenPathSegment = "open";
var packageAppHostEntryQueryParam = "__kody_app_host";
function buildPackageAppOpenPath(input) {
  const afterOpen = buildRestPathSuffix(input.restPath);
  return `${buildPackageAppPath({
    username: input.username,
    kodyId: input.kodyId,
    appId: input.appId
  })}/${packageAppOpenPathSegment}${afterOpen}`;
}
var dnsSafeUsernamePattern = /^(?![a-z0-9-]*--)[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;
var dnsSafeUsernamePatternSource = dnsSafeUsernamePattern.source.slice(
  1,
  -1
);
function isDnsSafeUsername(username) {
  return dnsSafeUsernamePattern.test(username.trim());
}
function buildPackageAppSubdomainOrigin(input) {
  const username = input.username.trim().toLowerCase();
  if (!username) {
    throw new Error("Username is required to build a package-app subdomain.");
  }
  const url = new URL(input.packageAppOrigin);
  url.hostname = `${username}.${url.hostname}`;
  return url.origin;
}
var packageAppHostLabelLeafPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function parsePackageAppHostLabel(label) {
  if (label.length > packageAppHostLabelMaxLength) return null;
  const parts = label.split(packageAppHostLabelSeparator);
  if (parts.length !== 2 && parts.length !== 3) return null;
  const handle = parts.at(-1) ?? "";
  const leaf = parts.at(-2) ?? "";
  const appId = parts.length === 3 ? parts[0] ?? "" : null;
  if (!packageAppHostLabelLeafPattern.test(leaf)) return null;
  if (appId === null) {
    if (isPackageAppHostLabelReservedPackageLeaf(leaf)) return null;
  } else if (!isPackageAppId(appId)) return null;
  if (!dnsSafeUsernamePattern.test(handle)) return null;
  return { leaf, handle, appId };
}
function isProfilePackage(input) {
  const username = input.username.trim().toLowerCase();
  return username !== "" && input.kodyId === username;
}
function buildPackageAppRootOrigin(input) {
  if (input.appId || !isProfilePackage(input))
    return buildPackageAppHostOrigin(input);
  if (!isDnsSafeUsername(input.username.toLowerCase())) return null;
  return buildPackageAppSubdomainOrigin(input);
}
function buildPackageAppHostOrigin(input) {
  const label = buildPackageAppHostLabel({
    appId: input.appId,
    leaf: input.kodyId,
    handle: input.username
  });
  if (!parsePackageAppHostLabel(label)) return null;
  const url = new URL(input.packageAppOrigin);
  url.hostname = `${label}.${url.hostname}`;
  return url.origin;
}

export {
  packageAppHostEntryQueryParam,
  buildPackageAppOpenPath,
  dnsSafeUsernamePattern,
  isDnsSafeUsername,
  buildPackageAppSubdomainOrigin,
  buildPackageAppRootOrigin
};
