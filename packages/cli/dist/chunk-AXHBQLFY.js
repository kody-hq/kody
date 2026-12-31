import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// ../shared/src/package-app-id.ts
var packageAppDefaultId = "default";
var packageAppIdMaxLength = 32;
var packageAppIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var packageAppDefinitionFieldNames = /* @__PURE__ */ new Set([
  "type",
  "prewarm",
  "entry",
  "client",
  "assets",
  "cookies",
  "capabilities",
  "files",
  "visitorNeeds",
  "realtime",
  "desktop",
  "runtime",
  "title",
  "description"
]);
var reservedPackageAppIds = /* @__PURE__ */ new Set(["xn"]);
function getPackageAppIdError(appId) {
  if (packageAppDefinitionFieldNames.has(appId)) {
    return `"${appId}" is an app field name and cannot be an app id.`;
  }
  if (reservedPackageAppIds.has(appId)) {
    return `"${appId}" is reserved and cannot be an app id.`;
  }
  if (appId.length > packageAppIdMaxLength || !packageAppIdPattern.test(appId)) {
    return `App id "${appId}" must be lowercase letters, numbers, and single hyphens (at most ${packageAppIdMaxLength} characters), for example "admin".`;
  }
  return null;
}
function isPackageAppId(value) {
  return typeof value === "string" && getPackageAppIdError(value) === null;
}
function isAppRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function listAuthoredPackageAppDefinitions(authored) {
  if (!isAppRecord(authored)) return [];
  const keys = Object.keys(authored);
  const isSingle = keys.length === 0 || keys.some((key) => packageAppDefinitionFieldNames.has(key));
  const entries = isSingle ? [[packageAppDefaultId, authored]] : Object.entries(authored);
  return entries.flatMap(
    ([appId, definition]) => isAppRecord(definition) ? [{ appId, definition }] : []
  );
}

export {
  packageAppDefaultId,
  isPackageAppId,
  listAuthoredPackageAppDefinitions
};
