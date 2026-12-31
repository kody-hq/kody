import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  createWasmModulesBundlePlugin
} from "./chunk-FE45LYH5.js";

// ../shared/src/execute-module.ts
var executeModuleEntryFile = "entry.ts";
var executeModuleLoader = "ts";
var executeModuleTarget = "es2022";

// ../../node_modules/.pnpm/resolve.exports@2.0.3/node_modules/resolve.exports/dist/index.mjs
function e(e2, n2, r2) {
  throw new Error(r2 ? `No known conditions for "${n2}" specifier in "${e2}" package` : `Missing "${n2}" specifier in "${e2}" package`);
}
function n(n2, i, o2, f) {
  let s, u, l = r(n2, o2), c = (function(e2) {
    let n3 = /* @__PURE__ */ new Set(["default", ...e2.conditions || []]);
    return e2.unsafe || n3.add(e2.require ? "require" : "import"), e2.unsafe || n3.add(e2.browser ? "browser" : "node"), n3;
  })(f || {}), a = i[l];
  if (void 0 === a) {
    let e2, n3, r2, t2;
    for (t2 in i) n3 && t2.length < n3.length || ("/" === t2[t2.length - 1] && l.startsWith(t2) ? (u = l.substring(t2.length), n3 = t2) : t2.length > 1 && (r2 = t2.indexOf("*", 1), ~r2 && (e2 = RegExp("^" + t2.substring(0, r2) + "(.*)" + t2.substring(1 + r2) + "$").exec(l), e2 && e2[1] && (u = e2[1], n3 = t2))));
    a = i[n3];
  }
  return a || e(n2, l), s = t(a, c), s || e(n2, l, 1), u && (function(e2, n3) {
    let r2, t2 = 0, i2 = e2.length, o3 = /[*]/g, f2 = /[/]$/;
    for (; t2 < i2; t2++) e2[t2] = o3.test(r2 = e2[t2]) ? r2.replace(o3, n3) : f2.test(r2) ? r2 + n3 : r2;
  })(s, u), s;
}
function r(e2, n2, r2) {
  if (e2 === n2 || "." === n2) return ".";
  let t2 = e2 + "/", i = t2.length, o2 = n2.slice(0, i) === t2, f = o2 ? n2.slice(i) : n2;
  return "#" === f[0] ? f : o2 || !r2 ? "./" === f.slice(0, 2) ? f : "./" + f : f;
}
function t(e2, n2, r2) {
  if (e2) {
    if ("string" == typeof e2) return r2 && r2.add(e2), [e2];
    let i, o2;
    if (Array.isArray(e2)) {
      for (o2 = r2 || /* @__PURE__ */ new Set(), i = 0; i < e2.length; i++) t(e2[i], n2, o2);
      if (!r2 && o2.size) return [...o2];
    } else for (i in e2) if (n2.has(i)) return t(e2[i], n2, r2);
  }
}
function o(e2, r2, t2) {
  let i, o2 = e2.exports;
  if (o2) {
    if ("string" == typeof o2) o2 = { ".": o2 };
    else for (i in o2) {
      "." !== i[0] && (o2 = { ".": o2 });
      break;
    }
    return n(e2.name, o2, r2 || ".", t2);
  }
}

// ../shared/src/node-modules-resolution.ts
var nodeModulesExportConditions = ["browser", "node"];
var nodeModulesResolveExtensions = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".mjs",
  ".json"
];
var legacyEntryFields = ["module", "main"];
function nodeModulesImportKind(esbuildKind) {
  return esbuildKind === "require-call" || esbuildKind === "require-resolve" ? "require" : "import";
}
function parseBarePackageSpecifier(specifier) {
  if (specifier.length === 0 || specifier.startsWith(".") || specifier.startsWith("/") || specifier.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) {
    return null;
  }
  const segments = specifier.split("/");
  const scoped = segments[0].startsWith("@");
  if (scoped && (segments.length < 2 || segments[1] === "")) return null;
  const nameSegmentCount = scoped ? 2 : 1;
  const packageName = segments.slice(0, nameSegmentCount).join("/");
  if (packageName.endsWith("/") || segments.slice(0, nameSegmentCount).includes("")) {
    return null;
  }
  const rest = segments.slice(nameSegmentCount).join("/");
  return { packageName, subpath: rest ? `./${rest}` : "." };
}
function listNodeModulesPackageDirectories(importerDirectory, packageName) {
  const absolute = importerDirectory.startsWith("/");
  const segments = importerDirectory.split("/").filter(Boolean);
  const lowest = /^[A-Za-z]:$/.test(segments[0] ?? "") ? 1 : 0;
  const directories = [];
  for (let depth = segments.length; depth >= lowest; depth -= 1) {
    if (depth > 0 && segments[depth - 1] === "node_modules") continue;
    const base = segments.slice(0, depth).join("/");
    const prefix = absolute ? `/${base}` : base;
    directories.push(
      prefix === "" || prefix === "/" ? `${prefix}node_modules/${packageName}` : `${prefix}/node_modules/${packageName}`
    );
  }
  return directories;
}
function resolveNodeModulesImport(input) {
  const parsed = parseBarePackageSpecifier(input.specifier);
  if (!parsed) return { kind: "not-found" };
  for (const packageDirectory of listNodeModulesPackageDirectories(
    input.importerDirectory,
    parsed.packageName
  )) {
    const manifestSource = input.fs.readFile(`${packageDirectory}/package.json`);
    const manifest = manifestSource == null ? null : parseManifest(manifestSource);
    if (manifest?.exports != null) {
      return resolveViaExports({
        ...input,
        manifest,
        packageDirectory,
        packageName: parsed.packageName,
        subpath: parsed.subpath
      });
    }
    const resolved = parsed.subpath === "." ? resolveLegacyEntry(input.fs, packageDirectory, manifest) : resolveFileOrDirectory(
      input.fs,
      `${packageDirectory}/${parsed.subpath.slice(2)}`
    );
    if (resolved) return { kind: "resolved", path: resolved };
  }
  return { kind: "not-found" };
}
function parseManifest(source) {
  try {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function resolveViaExports(input) {
  let targets;
  try {
    targets = o(
      { ...input.manifest, name: input.packageName },
      input.subpath,
      {
        conditions: [input.kind, ...nodeModulesExportConditions],
        unsafe: true
      }
    );
  } catch (error) {
    return {
      kind: "error",
      message: `Could not resolve "${input.specifier}" from "${input.packageDirectory}": ${error instanceof Error ? error.message : String(error)}`
    };
  }
  for (const target of targets ?? []) {
    const path = normalizeJoin(input.packageDirectory, target);
    if (path && input.fs.fileExists(path)) return { kind: "resolved", path };
  }
  return {
    kind: "error",
    message: `Could not resolve "${input.specifier}": "${input.packageDirectory}/package.json" exports ${JSON.stringify(
      input.subpath
    )} to a file that does not exist.`
  };
}
function resolveLegacyEntry(fs, packageDirectory, manifest) {
  for (const field of legacyEntryFields) {
    const entry = manifest?.[field];
    if (typeof entry !== "string" || entry.trim() === "") continue;
    const path = normalizeJoin(packageDirectory, entry);
    const resolved = path ? resolveFileOrDirectory(fs, path) : null;
    if (resolved) return resolved;
  }
  return resolveFileOrDirectory(fs, `${packageDirectory}/index`);
}
function resolveFileOrDirectory(fs, path) {
  const trimmed = path.replace(/\/+$/, "");
  if (fs.fileExists(trimmed) && path === trimmed) return trimmed;
  for (const extension of nodeModulesResolveExtensions) {
    if (fs.fileExists(`${trimmed}${extension}`)) return `${trimmed}${extension}`;
  }
  for (const extension of nodeModulesResolveExtensions) {
    const index = `${trimmed}/index${extension}`;
    if (fs.fileExists(index)) return index;
  }
  return null;
}
function normalizeJoin(directory, relativePath) {
  const absolute = directory.startsWith("/");
  const segments = directory.split("/").filter(Boolean);
  const floor = segments.length;
  for (const segment of relativePath.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length <= floor) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  const joined = segments.join("/");
  return absolute ? `/${joined}` : joined;
}

// src/local-bundle.ts
import * as esbuild from "esbuild";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
var BundleError = class extends Error {
  diagnostics;
  constructor(message, diagnostics) {
    super(message);
    this.name = "BundleError";
    this.diagnostics = diagnostics;
  }
};
var nodeBuiltinModuleNames = [
  "_http_agent",
  "_http_client",
  "_http_common",
  "_http_incoming",
  "_http_outgoing",
  "_http_server",
  "_stream_duplex",
  "_stream_passthrough",
  "_stream_readable",
  "_stream_transform",
  "_stream_wrap",
  "_stream_writable",
  "_tls_common",
  "_tls_wrap",
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "sys",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib"
];
function bundleInputs(metafile, workingDir) {
  return Object.keys(metafile?.inputs ?? {}).filter((path) => {
    if (path.includes(":") && !/^[A-Za-z]:[\\/]/.test(path)) return false;
    return !isNodeModulesPath(path);
  }).map((path) => resolve(workingDir, path));
}
function isNodeModulesPath(path) {
  return path.split(/[/\\]/).includes("node_modules");
}
function localBundleOptions(entry, wasmModules, wasmInputs) {
  return {
    absWorkingDir: process.cwd(),
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: executeModuleTarget,
    logLevel: "silent",
    packages: "bundle",
    external: [
      "kody:*",
      "node:*",
      ...nodeBuiltinModuleNames.flatMap((name) => [name, `${name}/*`])
    ],
    plugins: [
      createLocalWasmModulesPlugin(wasmModules, wasmInputs),
      nodeModulesResolutionPlugin
    ]
  };
}
function createLocalWasmModulesPlugin(collected, readPaths) {
  return createWasmModulesBundlePlugin({
    collected,
    readBytes: async ({ path, resolveDir }) => {
      if (!path.startsWith(".") && !path.startsWith("/")) return void 0;
      const absolutePath = resolve(resolveDir ?? process.cwd(), path);
      try {
        const bytes = new Uint8Array(await readFile(absolutePath));
        readPaths?.add(absolutePath);
        return bytes;
      } catch {
        return void 0;
      }
    }
  });
}
var nodeModulesFileSystem = {
  readFile(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  fileExists(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }
};
var nodeBuiltinModuleNameSet = new Set(nodeBuiltinModuleNames);
var nodeModulesResolutionPlugin = {
  name: "kody-node-modules-resolution",
  setup(build2) {
    build2.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === "entry-point" || args.namespace !== "file") return;
      const parsed = parseBarePackageSpecifier(args.path);
      if (!parsed || nodeBuiltinModuleNameSet.has(parsed.packageName)) return;
      const resolution = resolveNodeModulesImport({
        specifier: args.path,
        importerDirectory: args.resolveDir.replaceAll("\\", "/"),
        kind: nodeModulesImportKind(args.kind),
        fs: nodeModulesFileSystem
      });
      if (resolution.kind === "resolved") {
        return { path: realpathSync(resolution.path) };
      }
      if (resolution.kind === "error") {
        return { errors: [{ text: resolution.message }] };
      }
      return void 0;
    });
  }
};
async function bundleLocalUserModuleWithInputs(modulePath, settings) {
  const entry = resolve(modulePath);
  const wasmModules = /* @__PURE__ */ new Map();
  const wasmInputs = /* @__PURE__ */ new Set();
  const options = {
    ...localBundleOptions(entry, wasmModules, wasmInputs),
    preserveSymlinks: settings?.preserveSymlinks ?? false,
    metafile: true
  };
  let result;
  try {
    result = await esbuild.build(options);
  } catch (error) {
    throw createBundleError(modulePath, error);
  }
  const output = result.outputFiles?.[0];
  if (output === void 0) {
    throw new BundleError(
      `Could not bundle ${modulePath}: esbuild produced no output.`,
      []
    );
  }
  if (result.errors.length > 0) {
    throw createBundleError(modulePath, { errors: result.errors });
  }
  return {
    code: output.text,
    inputs: [
      ...bundleInputs(result.metafile, options.absWorkingDir),
      ...[...wasmInputs].filter((path) => !isNodeModulesPath(path))
    ],
    wasmModules: [...wasmModules.values()]
  };
}
async function stripLocalUserModuleTypes(code) {
  try {
    const result = await esbuild.transform(code, {
      loader: executeModuleLoader,
      format: "esm",
      target: executeModuleTarget,
      sourcefile: executeModuleEntryFile,
      logLevel: "silent",
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } }
    });
    return { code: result.code };
  } catch (error) {
    const details = bundleDiagnostics(error, {
      workingDir: process.cwd(),
      displayRoot: process.cwd()
    }).map(formatBundleDiagnostic).join("\n");
    return {
      syntaxError: `Local execute could not load the module: SyntaxError
${details || (error instanceof Error ? error.message : String(error))}`
    };
  }
}
function createBundleError(modulePath, error, paths = {
  workingDir: process.cwd(),
  displayRoot: process.cwd()
}) {
  const diagnostics = bundleDiagnostics(error, paths);
  const details = diagnostics.map(formatBundleDiagnostic).join("\n");
  const header = `Could not bundle ${modulePath}.`;
  const body = details.length > 0 ? `${header}
${details}` : header;
  const messages = diagnostics.map((item) => item.message).join("\n");
  if (/Could not resolve ["']kody:@/i.test(messages)) {
    return new BundleError(
      `${body}
fix: Map the dependency in .kody/deps.json (or package.json#kody.localDeps), keep it in this package's exports, or log in so published package-graph can supply it.`,
      diagnostics
    );
  }
  if (/Could not resolve|Cannot find module|ENOENT/i.test(body)) {
    return new BundleError(
      `${body}
fix: Run \`npm install\` in the package directory (and any local deps), then retry.`,
      diagnostics
    );
  }
  return new BundleError(body, diagnostics);
}
function formatBundleDiagnostic(item) {
  const where = item.file !== null ? `${item.file}${item.line !== null ? `:${item.line}` : ""}${item.col !== null ? `:${item.col}` : ""}: ` : "";
  return `${where}${item.message}${item.frame ? `
${item.frame}` : ""}`;
}
function bundleDiagnostics(error, paths) {
  if (isEsbuildFailure(error)) {
    return error.errors.filter((item) => item.text.trim().length > 0).map((item) => toDiagnostic(item, paths));
  }
  return [
    {
      file: null,
      line: null,
      col: null,
      message: error instanceof Error ? error.message : String(error),
      frame: null
    }
  ];
}
function toDiagnostic(item, paths) {
  const location = item.location;
  if (!location) {
    return {
      file: null,
      line: null,
      col: null,
      message: item.text.trim(),
      frame: null
    };
  }
  const absolute = resolve(paths.workingDir, location.file);
  const fromRoot = relative(paths.displayRoot, absolute);
  const file = fromRoot && !fromRoot.startsWith("..") ? fromRoot : absolute;
  return {
    file,
    line: location.line,
    col: location.column + 1,
    message: item.text.trim(),
    frame: codeFrame(location)
  };
}
function codeFrame(location) {
  if (!location.lineText) return null;
  const gutter = String(location.line);
  const pad = " ".repeat(gutter.length);
  const caretWidth = Math.max(
    1,
    Math.min(location.length || 1, location.lineText.length)
  );
  return `  ${gutter} | ${location.lineText}
  ${pad} | ${" ".repeat(location.column)}${"^".repeat(caretWidth)}`;
}
function isEsbuildFailure(error) {
  return typeof error === "object" && error !== null && "errors" in error && Array.isArray(error.errors);
}

export {
  BundleError,
  bundleInputs,
  localBundleOptions,
  bundleLocalUserModuleWithInputs,
  stripLocalUserModuleTypes,
  createBundleError,
  formatBundleDiagnostic
};
