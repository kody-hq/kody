import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// ../shared/src/package-app-assets-declaration.ts
function normalizePackageAppAssetsPath(path) {
  const normalized = path.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (normalized.includes("\\") || normalized.includes("\0") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  return normalized;
}
function isExternalAssetDirectory(directory) {
  return normalizePackageAppAssetsPath(directory) === directory && !new RegExp("\\p{Cc}", "u").test(directory) && !directory.split("/").some((part) => part === "node_modules" || part === ".git");
}
function readPackageAppAssetsDirectoryValue(assets) {
  if (typeof assets === "string") return assets;
  if (assets && typeof assets === "object" && "directory" in assets) {
    if (typeof assets.directory === "string") return assets.directory;
  }
  return void 0;
}

export {
  normalizePackageAppAssetsPath,
  isExternalAssetDirectory,
  readPackageAppAssetsDirectoryValue
};
