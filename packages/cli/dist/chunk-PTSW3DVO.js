import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  bundleLocalUserModuleWithInputs
} from "./chunk-2LOZGNNH.js";
import {
  LocalPackageGraphError,
  absolutizeWorkerdPackageImports,
  bundledWasmPackageModules,
  hasLiteralDynamicSavedPackageImports,
  listSavedPackageImports,
  rewriteBareKodyBuiltinImports
} from "./chunk-FE45LYH5.js";
import {
  loadPackageManifest,
  resolveExportModulePath
} from "./chunk-JZVYLD6I.js";

// src/mock-local-deps.ts
import { access, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
var localDepsRelativePath = ".kody/deps.json";
function parseKodyPackageSpecifier(specifier) {
  if (!specifier.startsWith("kody:@")) return null;
  const rest = specifier.slice("kody:".length);
  const nameEnd = rest.startsWith("@") ? (() => {
    const scopeSlash = rest.indexOf("/");
    if (scopeSlash === -1) return -1;
    return rest.indexOf("/", scopeSlash + 1);
  })() : rest.indexOf("/");
  if (nameEnd === -1) {
    return { packageName: rest, exportKey: "." };
  }
  const packageName = rest.slice(0, nameEnd);
  const exportPath = rest.slice(nameEnd + 1);
  return {
    packageName,
    exportKey: exportPath ? `./${exportPath}` : "."
  };
}
async function loadLocalDepMap(packageRoot) {
  const fromFile = await readDepsJson(join(packageRoot, localDepsRelativePath));
  const fromManifest = await readDepsFromPackageJson(packageRoot);
  return { ...fromManifest, ...fromFile };
}
async function readDepsJson(path) {
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string" && value.trim())
        out[normalizeDepKey(key)] = value.trim();
    }
    return out;
  } catch {
    return {};
  }
}
async function readDepsFromPackageJson(packageRoot) {
  try {
    const raw = JSON.parse(
      await readFile(join(packageRoot, "package.json"), "utf8")
    );
    const map = raw.kody?.localDeps;
    if (!map || typeof map !== "object") return {};
    const out = {};
    for (const [key, value] of Object.entries(map)) {
      if (typeof value === "string" && value.trim())
        out[normalizeDepKey(key)] = value.trim();
    }
    return out;
  } catch {
    return {};
  }
}
function normalizeDepKey(key) {
  const trimmed = key.trim();
  if (trimmed.startsWith("kody:")) return trimmed.slice("kody:".length);
  return trimmed;
}
function resolveDepRoot(packageRoot, depKey, map) {
  const normalized = normalizeDepKey(depKey);
  const rel = map[normalized] ?? map[`kody:${normalized}`];
  if (!rel) return void 0;
  return isAbsolute(rel) ? rel : resolve(packageRoot, rel);
}
async function loadMappedDepManifest(packageRoot, packageName, map) {
  const depRoot = resolveDepRoot(packageRoot, packageName, map);
  if (!depRoot) return void 0;
  try {
    await access(join(depRoot, "package.json"));
    return await loadPackageManifest(depRoot, { ignoreAppSelection: true });
  } catch {
    throw new LocalPackageGraphError(
      `Local dep ${JSON.stringify(packageName)} points at ${JSON.stringify(depRoot)} but no package.json was found.`,
      { code: "local_dep_missing" }
    );
  }
}
async function listMappedLocalDeps(input) {
  const packageRoot = input.selfManifest.root;
  const depMap = await loadLocalDepMap(packageRoot);
  if (Object.keys(depMap).length === 0) return [];
  const ordered = [];
  const visited = /* @__PURE__ */ new Set([input.selfManifest.name]);
  async function visit(root) {
    for (const specifier of await input.listImports(root)) {
      const parsed = parseKodyPackageSpecifier(specifier);
      if (!parsed || visited.has(parsed.packageName)) continue;
      visited.add(parsed.packageName);
      const manifest = await loadMappedDepManifest(
        packageRoot,
        parsed.packageName,
        depMap
      );
      if (!manifest) continue;
      await visit(manifest.root);
      ordered.push({ name: parsed.packageName, manifest });
    }
  }
  await visit(packageRoot);
  return ordered;
}
async function resolveLocalPackageModules(input) {
  const imports = await listSavedPackageImports(input.code);
  if (imports.length === 0) {
    return { modules: [], unresolved: [] };
  }
  if (await hasLiteralDynamicSavedPackageImports(input.code)) {
    throw new LocalPackageGraphError(
      `Local execute cannot bind literal dynamic import("kody:@\u2026") yet \u2014 use a static import.`,
      { code: "unsupported_dynamic_package_import" }
    );
  }
  const packageRoot = input.packageRoot ?? input.selfManifest?.root;
  const depMap = packageRoot ? await loadLocalDepMap(packageRoot) : {};
  const selfManifest = input.selfManifest;
  const modules = [];
  const unresolved = [];
  const seen = /* @__PURE__ */ new Set();
  async function resolveOne(specifier) {
    if (seen.has(specifier)) return;
    seen.add(specifier);
    const parsed = parseKodyPackageSpecifier(specifier);
    if (!parsed) {
      unresolved.push(specifier);
      return;
    }
    let manifest;
    if (selfManifest && parsed.packageName === selfManifest.name) {
      manifest = selfManifest;
    } else if (packageRoot) {
      manifest = await loadMappedDepManifest(
        packageRoot,
        parsed.packageName,
        depMap
      );
    }
    if (!manifest) {
      unresolved.push(specifier);
      return;
    }
    let modulePath;
    try {
      modulePath = resolveExportModulePath(manifest, parsed.exportKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new LocalPackageGraphError(
        `Could not resolve local ${specifier}: ${message}`,
        { code: "local_dep_export_missing" }
      );
    }
    input.onStatus?.(`Bundling local dep ${specifier} from ${modulePath}\u2026`);
    let bundled;
    try {
      bundled = await bundleLocalUserModuleWithInputs(modulePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const tip = /Could not resolve ["']kody:@/i.test(message) ? `Tip: Map the dependency in .kody/deps.json (or package.json#kody.localDeps), keep it in this package's exports, or log in so published package-graph can supply it.` : /Could not resolve|Cannot find module|ENOENT/i.test(message) ? `Tip: Fix the missing import inside the local dep, or run \`npm install\` in that package's directory, then retry.` : `Tip: Check the local dep source at ${modulePath}.`;
      throw new LocalPackageGraphError(
        `Could not bundle local dep ${specifier} from ${modulePath}. ${message}
${tip}`,
        { code: "local_dep_bundle_failed" }
      );
    }
    const rewritten = await rewriteBareKodyBuiltinImports(bundled.code);
    for (const nested of await listSavedPackageImports(rewritten)) {
      await resolveOne(nested);
    }
    modules.push({
      name: specifier,
      esModule: await absolutizeWorkerdPackageImports(rewritten)
    });
    modules.push(...bundledWasmPackageModules(specifier, bundled.wasmModules));
  }
  for (const specifier of imports) {
    await resolveOne(specifier);
  }
  return { modules, unresolved };
}
function mergePackageGraphs(local, published) {
  const byName = /* @__PURE__ */ new Map();
  for (const module of published.modules) byName.set(module.name, module);
  for (const module of local) byName.set(module.name, module);
  return {
    modules: [...byName.values()],
    imports: [
      .../* @__PURE__ */ new Set([
        ...published.imports,
        ...local.filter((module) => module.wasm === void 0).map((module) => module.name)
      ])
    ],
    packageBindings: { ...published.packageBindings },
    packageIdsByImport: { ...published.packageIdsByImport }
  };
}
async function tryLoadSelfManifest(cwd) {
  try {
    return await loadPackageManifest(cwd);
  } catch {
    return void 0;
  }
}

export {
  localDepsRelativePath,
  parseKodyPackageSpecifier,
  listMappedLocalDeps,
  resolveLocalPackageModules,
  mergePackageGraphs,
  tryLoadSelfManifest
};
