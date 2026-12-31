import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// ../shared/src/publish-assets.ts
var assetBuildScript = "kody:build-assets";
var maxRepoSourceFileBytes = 10 * 1024 * 1024;
var maxGeneratedAssetFileBytes = 95 * 1024 * 1024;
var maxGeneratedAssetBytes = 512 * 1024 * 1024;
var maxGeneratedAssets = 2e3;
function assetBuildDirectory(text) {
  const manifest = JSON.parse(text);
  if (!Object.hasOwn(manifest?.scripts ?? {}, assetBuildScript)) return null;
  const assets = manifest.kody?.app?.assets;
  const raw = typeof assets === "string" ? assets : assets?.directory;
  const directory = typeof raw === "string" ? raw.replace(/^\.\//, "").replace(/\/$/, "") : "";
  if (typeof manifest.scripts[assetBuildScript] !== "string" || !manifest.scripts[assetBuildScript].trim() || !directory.split("/").every(
    (part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) && part !== "node_modules"
  )) {
    throw new Error(
      "kody:build-assets needs a build script and a dedicated kody.app.assets directory."
    );
  }
  return directory;
}
function isGeneratedAssetPath(path) {
  return !path.includes("\\") && !new RegExp("\\p{Cc}", "u").test(path) && path.split("/").every(
    (part) => part.length > 0 && part !== "node_modules" && (!part.startsWith(".") || part === ".well-known")
  );
}

export {
  assetBuildScript,
  maxGeneratedAssetFileBytes,
  maxGeneratedAssetBytes,
  maxGeneratedAssets,
  assetBuildDirectory,
  isGeneratedAssetPath
};
