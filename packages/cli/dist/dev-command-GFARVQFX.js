import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  publishOutsideCloudAdvice
} from "./chunk-44Y4OIGC.js";
import {
  inferFileContentType
} from "./chunk-HDGBFIIR.js";
import {
  assertDevHostAllowed,
  defaultDevHost,
  devHostExposureWarning,
  parseDevHost,
  planDevListen
} from "./chunk-BE5P73XA.js";
import {
  devEventServerError,
  devPackageAppOrigin,
  findPackageFetchBodyWarnings,
  formatDevEvent,
  formatFetchBodySecretResolutionWarning,
  localUsernameFor,
  parseWorkerdStdoutLine,
  runtimeErrorFix
} from "./chunk-EVL7Q5CQ.js";
import "./chunk-RWEHXNBT.js";
import {
  ensureMockTarget
} from "./chunk-MV6KH2AJ.js";
import {
  callLocalDevOperation,
  defaultDevPort,
  devCallUnavailable,
  listenDevServer,
  parseDevPort,
  reserveDevPort,
  resolveLocalKodySession
} from "./chunk-Q37KTU7R.js";
import "./chunk-FWZKAGYG.js";
import {
  devCallPath,
  devOutboxPath,
  devStatusPath,
  devWorkDirPrefix,
  findRunningDevServer,
  removeDevRegistration,
  startProcessReaper,
  sweepStaleDevDirs,
  writeDevRegistration
} from "./chunk-DWNQLNSV.js";
import {
  buildDevProxyUpstreamHeaders,
  buildLocalPackageContext,
  buildTrustedDevForwardUrl,
  buildTrustedDevPublicUrl,
  createPackageAppEntrySource,
  createPackageLocalRuntimeModuleSource,
  resolveAllowedDevHost,
  resolveLocalPackageBinding,
  runLocalPackageModule,
  trustedDevHostFromHostedUrl
} from "./chunk-UO5JXLTE.js";
import {
  kodyDevErrorHeader
} from "./chunk-WM4K5HYT.js";
import "./chunk-PTSW3DVO.js";
import {
  assertLocalPackageScopedSecretWriteAllowed,
  forwardLocalGatewayFetchStream,
  installMockFetchShimModules,
  startLocalRuntimeBridge
} from "./chunk-VJKZOS57.js";
import {
  BundleError,
  bundleInputs,
  bundleLocalUserModuleWithInputs,
  createBundleError,
  formatBundleDiagnostic,
  localBundleOptions
} from "./chunk-2LOZGNNH.js";
import {
  bundledWasmPackageModules,
  clientWasmAssetName,
  createRuntimeFlatAliasSource,
  createWasmUrlBundlePlugin,
  createWorkerdConfig,
  init,
  localExecuteGatewayFetchShimModuleName,
  localWorkerModuleNames,
  parse,
  resolveLocalPackageGraph,
  runSecretEnvVar,
  writePackageModuleFiles
} from "./chunk-FE45LYH5.js";
import {
  resolveMockFetchGateway,
  tryHandleMockGatewayFetchCall
} from "./chunk-Z3HJEKAM.js";
import {
  packageMocksRelativePath
} from "./chunk-JK6F7QDF.js";
import "./chunk-RNNGFGYN.js";
import "./chunk-4YZLIOJI.js";
import {
  cleanWorkerdStderrLine,
  startWorkerd
} from "./chunk-UTBWQMBD.js";
import {
  collectPackageCheckFiles,
  formatUnpublishedBundleInputMessage,
  listPackageCheckPaths,
  unpublishedBundleInputPaths
} from "./chunk-LQLEFN7F.js";
import "./chunk-JCF2MU6I.js";
import {
  loadPackageManifest,
  resolveExportModulePath,
  resolvePackagePath
} from "./chunk-JZVYLD6I.js";
import "./chunk-AXHBQLFY.js";
import "./chunk-7PQPGAFX.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";
import {
  formatToolResult
} from "./chunk-VFN2A2JR.js";
import {
  redact
} from "./chunk-YMQTU32J.js";
import "./chunk-AVZBNYZ7.js";
import {
  assertTokenSafeApiUrl,
  callCapabilityProxy
} from "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import {
  ensureWorkerdBinary
} from "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import {
  apiTokenEnvVar
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/dev-command.ts
import { access, mkdir as mkdir2, readFile as readFile2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { dirname as dirname3, join as join6, resolve as resolve7 } from "node:path";

// src/credentialed-fetch-scan.ts
var esModuleLexerReady = init();
async function detectCredentialedFetchInSource(code, where = "source") {
  await esModuleLexerReady;
  const signals = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (kind) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    signals.push({ kind, where });
  };
  const codeWithoutComments = stripCommentsForScan(code);
  if (/\bcreateAuthenticatedFetch\b/.test(codeWithoutComments)) {
    push("createAuthenticatedFetch");
  }
  if (/\bauthenticatedFetch\b/.test(codeWithoutComments)) {
    push("authenticatedFetch");
  }
  try {
    const [imports] = parse(code);
    for (const im of imports) {
      if (im.type === "dynamic") {
        continue;
      }
      if (im.typeOnly === true) continue;
      if (im.specifier !== "kody:runtime") continue;
      const record = im;
      const statementStart = record.importStart ?? record.ss;
      const statementEnd = record.importEnd ?? record.se;
      if (typeof statementStart !== "number" || typeof statementEnd !== "number") {
        continue;
      }
      const statement = code.slice(statementStart, statementEnd);
      if (/\bcredentials?\b/.test(statement)) {
        push("credential_runtime");
      }
    }
  } catch {
  }
  return signals;
}
function stripCommentsForScan(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1");
}
function formatCredentialedFetchKinds(signals) {
  const kinds = [...new Set(signals.map((s) => s.kind))];
  return kinds.map((kind) => {
    switch (kind) {
      case "createAuthenticatedFetch":
        return "createAuthenticatedFetch";
      case "authenticatedFetch":
        return "authenticatedFetch";
      case "credential_runtime":
        return "credential()/credentials()";
      default: {
        const _exhaustive = kind;
        return _exhaustive;
      }
    }
  }).join(", ");
}
function mocksSuggestionDetail(input) {
  if (input.signals.length === 0) return null;
  const kinds = formatCredentialedFetchKinds(input.signals);
  if (input.hasMocksFile) {
    return `present (credentialed fetch detected: ${kinds})`;
  }
  return `suggested \u2014 package uses credentialed fetch (${kinds}); add .kody/mocks.ts so --target mock can MSW-match outbound requests (unmocked credentialed hops fail closed)`;
}

// src/package-app-dev.ts
import { randomBytes } from "node:crypto";
import { lstatSync, rmSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest
} from "node:http";
import { tmpdir } from "node:os";
import { join as join5, relative as relative4, resolve as resolve6, sep as sep3 } from "node:path";

// src/dev/dev-assets.ts
import * as esbuild2 from "esbuild";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join as join2, resolve as resolve2, sep } from "node:path";

// src/dev/dev-bundler.ts
import * as esbuild from "esbuild";
import { join, resolve } from "node:path";
function createDevBundler(input) {
  const entry = resolve(input.entryPath);
  const wasmModules = /* @__PURE__ */ new Map();
  const base = localBundleOptions(entry, wasmModules);
  const options = {
    ...base,
    sourcemap: "external",
    sourcesContent: false,
    metafile: true,
    // Never written (write: false); only anchors source map paths at the root.
    outfile: join(input.root, "__kody_dev_bundle.js")
  };
  const paths = { workingDir: base.absWorkingDir, displayRoot: input.root };
  let disposed = false;
  let context3 = null;
  return {
    build: async () => {
      let result;
      try {
        if (disposed) throw new Error("kody dev bundler was already disposed.");
        context3 ??= esbuild.context(options);
        wasmModules.clear();
        result = await (await context3).rebuild();
      } catch (error) {
        throw createBundleError(input.entryPath, error, paths);
      }
      return {
        ...readBundle(result, base.absWorkingDir, input.entryPath),
        wasmModules: [...wasmModules.values()]
      };
    },
    dispose: async () => {
      disposed = true;
      const current = context3;
      context3 = null;
      await (await current?.catch(() => null))?.dispose();
    }
  };
}
function readBundle(result, workingDir, entryPath) {
  const outputs = result.outputFiles ?? [];
  const js = outputs.find((file) => file.path.endsWith(".js"));
  const map = outputs.find((file) => file.path.endsWith(".js.map"));
  if (!js) {
    throw new BundleError(
      `Could not bundle ${entryPath}: esbuild produced no output.`,
      []
    );
  }
  return {
    code: js.text.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, "\n"),
    sourceMap: map?.text ?? null,
    inputs: bundleInputs(result.metafile, workingDir)
  };
}

// src/dev/dev-assets.ts
var devAssetsPathPrefix = "/_assets/";
var devVersionAssetName = "__version.json";
var clientModuleHashLength = 16;
function createDevClientBundler(input) {
  const externals = input.externals ?? [];
  const workingDir = process.cwd();
  const wasmModules = /* @__PURE__ */ new Map();
  const wasmInputs = /* @__PURE__ */ new Set();
  let disposed = false;
  let context3 = null;
  const createContext = () => esbuild2.context({
    absWorkingDir: workingDir,
    entryPoints: [resolve2(input.entryPath)],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    sourcemap: "inline",
    logLevel: "silent",
    outfile: join2(input.root, "_assets", "client.js"),
    plugins: [
      ...externals.length > 0 ? [clientExternalsPlugin(externals)] : [],
      createWasmUrlBundlePlugin({
        collected: wasmModules,
        readBytes: async ({ path, resolveDir }) => {
          if (!path.startsWith(".") && !path.startsWith("/")) return void 0;
          const absolutePath = resolve2(resolveDir ?? workingDir, path);
          try {
            const bytes = new Uint8Array(await readFile(absolutePath));
            wasmInputs.add(absolutePath);
            return bytes;
          } catch {
            return void 0;
          }
        }
      })
    ]
  });
  return {
    build: async () => {
      try {
        if (disposed) throw new Error("kody dev bundler was already disposed.");
        context3 ??= createContext();
        wasmModules.clear();
        wasmInputs.clear();
        const result = await (await context3).rebuild();
        const code = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text ?? "";
        const hash = createHash("sha256").update(code).digest("base64url").slice(0, clientModuleHashLength);
        return {
          name: `client.${hash}.js`,
          code,
          inputs: [...bundleInputs(result.metafile, workingDir), ...wasmInputs],
          wasmModules: [...wasmModules.values()]
        };
      } catch (error) {
        throw createBundleError(input.entryPath, error, {
          workingDir,
          displayRoot: input.root
        });
      }
    },
    dispose: async () => {
      disposed = true;
      const current = context3;
      context3 = null;
      await (await current?.catch(() => null))?.dispose();
    }
  };
}
function clientExternalsPlugin(externals) {
  return {
    name: "kody-dev-client-externals",
    setup(build) {
      build.onResolve(
        { filter: /^[^./]/ },
        (args) => externals.some(
          (external) => args.path === external || args.path.startsWith(`${external}/`)
        ) ? { path: args.path, external: true } : void 0
      );
    }
  };
}
var clientModuleNamePattern = new RegExp(
  `^client\\.[A-Za-z0-9_-]{${clientModuleHashLength}}\\.js$`
);
function isPackageContextAssetPath(relativePath) {
  return relativePath === devVersionAssetName || clientModuleNamePattern.test(relativePath);
}
function parseDevAssetPath(pathname) {
  if (!pathname.startsWith(devAssetsPathPrefix)) return null;
  const encoded = pathname.slice(devAssetsPathPrefix.length);
  if (!encoded) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}
function resolveDevAssetFile(assetsDir, relativePath) {
  if (relativePath.includes("\0") || relativePath.startsWith("/")) return null;
  const root = resolve2(assetsDir);
  const file = resolve2(root, relativePath);
  return file.startsWith(`${root}${sep}`) ? file : null;
}
async function serveDevAsset(input) {
  const { req, res } = input;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD", "cache-control": "no-store" });
    res.end("Method not allowed\n");
    return;
  }
  if (input.relativePath === devVersionAssetName) {
    send(
      req,
      res,
      "application/json; charset=utf-8",
      JSON.stringify({
        clientModuleUrl: input.clientModuleUrl,
        assetBasePath: `${input.appBasePath}/_assets`,
        publishedCommit: null
      })
    );
    return;
  }
  if (input.client && input.relativePath === input.client.name) {
    send(req, res, "text/javascript; charset=utf-8", input.client.code);
    return;
  }
  const wasm = input.client?.wasmModules.find(
    (module) => clientWasmAssetName(module.sha256) === input.relativePath
  );
  if (wasm) {
    send(req, res, "application/wasm", Buffer.from(wasm.bytes));
    return;
  }
  const file = input.assetsDir ? resolveDevAssetFile(input.assetsDir, input.relativePath) : null;
  const body = file ? await readAssetFile(file) : null;
  if (!file || !body) {
    res.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store"
    });
    res.end("Not found\n");
    return;
  }
  const contentType = inferFileContentType(file);
  send(
    req,
    res,
    contentType,
    body,
    contentType.startsWith("text/javascript") ? { "service-worker-allowed": `${input.appBasePath}/` } : {}
  );
}
async function readAssetFile(file) {
  try {
    if (!(await stat(file)).isFile()) return null;
    return await readFile(file);
  } catch {
    return null;
  }
}
function send(req, res, contentType, body, extraHeaders = {}) {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": String(bytes.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders
  });
  res.end(req.method === "HEAD" ? void 0 : bytes);
}

// ../../node_modules/.pnpm/chokidar@4.0.3/node_modules/chokidar/esm/index.js
import { stat as statcb } from "fs";
import { stat as stat4, readdir as readdir2 } from "fs/promises";
import { EventEmitter } from "events";
import * as sysPath2 from "path";

// ../../node_modules/.pnpm/readdirp@4.1.2/node_modules/readdirp/esm/index.js
import { stat as stat2, lstat, readdir, realpath } from "node:fs/promises";
import { Readable } from "node:stream";
import { resolve as presolve, relative as prelative, join as pjoin, sep as psep } from "node:path";
var EntryTypes = {
  FILE_TYPE: "files",
  DIR_TYPE: "directories",
  FILE_DIR_TYPE: "files_directories",
  EVERYTHING_TYPE: "all"
};
var defaultOptions = {
  root: ".",
  fileFilter: (_entryInfo) => true,
  directoryFilter: (_entryInfo) => true,
  type: EntryTypes.FILE_TYPE,
  lstat: false,
  depth: 2147483648,
  alwaysStat: false,
  highWaterMark: 4096
};
Object.freeze(defaultOptions);
var RECURSIVE_ERROR_CODE = "READDIRP_RECURSIVE_ERROR";
var NORMAL_FLOW_ERRORS = /* @__PURE__ */ new Set(["ENOENT", "EPERM", "EACCES", "ELOOP", RECURSIVE_ERROR_CODE]);
var ALL_TYPES = [
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
];
var DIR_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE
]);
var FILE_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
]);
var isNormalFlowError = (error) => NORMAL_FLOW_ERRORS.has(error.code);
var wantBigintFsStats = process.platform === "win32";
var emptyFn = (_entryInfo) => true;
var normalizeFilter = (filter) => {
  if (filter === void 0)
    return emptyFn;
  if (typeof filter === "function")
    return filter;
  if (typeof filter === "string") {
    const fl = filter.trim();
    return (entry) => entry.basename === fl;
  }
  if (Array.isArray(filter)) {
    const trItems = filter.map((item) => item.trim());
    return (entry) => trItems.some((f) => entry.basename === f);
  }
  return emptyFn;
};
var ReaddirpStream = class extends Readable {
  constructor(options = {}) {
    super({
      objectMode: true,
      autoDestroy: true,
      highWaterMark: options.highWaterMark
    });
    const opts = { ...defaultOptions, ...options };
    const { root, type } = opts;
    this._fileFilter = normalizeFilter(opts.fileFilter);
    this._directoryFilter = normalizeFilter(opts.directoryFilter);
    const statMethod = opts.lstat ? lstat : stat2;
    if (wantBigintFsStats) {
      this._stat = (path) => statMethod(path, { bigint: true });
    } else {
      this._stat = statMethod;
    }
    this._maxDepth = opts.depth ?? defaultOptions.depth;
    this._wantsDir = type ? DIR_TYPES.has(type) : false;
    this._wantsFile = type ? FILE_TYPES.has(type) : false;
    this._wantsEverything = type === EntryTypes.EVERYTHING_TYPE;
    this._root = presolve(root);
    this._isDirent = !opts.alwaysStat;
    this._statsProp = this._isDirent ? "dirent" : "stats";
    this._rdOptions = { encoding: "utf8", withFileTypes: this._isDirent };
    this.parents = [this._exploreDir(root, 1)];
    this.reading = false;
    this.parent = void 0;
  }
  async _read(batch) {
    if (this.reading)
      return;
    this.reading = true;
    try {
      while (!this.destroyed && batch > 0) {
        const par = this.parent;
        const fil = par && par.files;
        if (fil && fil.length > 0) {
          const { path, depth } = par;
          const slice = fil.splice(0, batch).map((dirent) => this._formatEntry(dirent, path));
          const awaited = await Promise.all(slice);
          for (const entry of awaited) {
            if (!entry)
              continue;
            if (this.destroyed)
              return;
            const entryType = await this._getEntryType(entry);
            if (entryType === "directory" && this._directoryFilter(entry)) {
              if (depth <= this._maxDepth) {
                this.parents.push(this._exploreDir(entry.fullPath, depth + 1));
              }
              if (this._wantsDir) {
                this.push(entry);
                batch--;
              }
            } else if ((entryType === "file" || this._includeAsFile(entry)) && this._fileFilter(entry)) {
              if (this._wantsFile) {
                this.push(entry);
                batch--;
              }
            }
          }
        } else {
          const parent = this.parents.pop();
          if (!parent) {
            this.push(null);
            break;
          }
          this.parent = await parent;
          if (this.destroyed)
            return;
        }
      }
    } catch (error) {
      this.destroy(error);
    } finally {
      this.reading = false;
    }
  }
  async _exploreDir(path, depth) {
    let files;
    try {
      files = await readdir(path, this._rdOptions);
    } catch (error) {
      this._onError(error);
    }
    return { files, depth, path };
  }
  async _formatEntry(dirent, path) {
    let entry;
    const basename3 = this._isDirent ? dirent.name : dirent;
    try {
      const fullPath = presolve(pjoin(path, basename3));
      entry = { path: prelative(this._root, fullPath), fullPath, basename: basename3 };
      entry[this._statsProp] = this._isDirent ? dirent : await this._stat(fullPath);
    } catch (err) {
      this._onError(err);
      return;
    }
    return entry;
  }
  _onError(err) {
    if (isNormalFlowError(err) && !this.destroyed) {
      this.emit("warn", err);
    } else {
      this.destroy(err);
    }
  }
  async _getEntryType(entry) {
    if (!entry && this._statsProp in entry) {
      return "";
    }
    const stats = entry[this._statsProp];
    if (stats.isFile())
      return "file";
    if (stats.isDirectory())
      return "directory";
    if (stats && stats.isSymbolicLink()) {
      const full = entry.fullPath;
      try {
        const entryRealPath = await realpath(full);
        const entryRealPathStats = await lstat(entryRealPath);
        if (entryRealPathStats.isFile()) {
          return "file";
        }
        if (entryRealPathStats.isDirectory()) {
          const len = entryRealPath.length;
          if (full.startsWith(entryRealPath) && full.substr(len, 1) === psep) {
            const recursiveError = new Error(`Circular symlink detected: "${full}" points to "${entryRealPath}"`);
            recursiveError.code = RECURSIVE_ERROR_CODE;
            return this._onError(recursiveError);
          }
          return "directory";
        }
      } catch (error) {
        this._onError(error);
        return "";
      }
    }
  }
  _includeAsFile(entry) {
    const stats = entry && entry[this._statsProp];
    return stats && this._wantsEverything && !stats.isDirectory();
  }
};
function readdirp(root, options = {}) {
  let type = options.entryType || options.type;
  if (type === "both")
    type = EntryTypes.FILE_DIR_TYPE;
  if (type)
    options.type = type;
  if (!root) {
    throw new Error("readdirp: root argument is required. Usage: readdirp(root, options)");
  } else if (typeof root !== "string") {
    throw new TypeError("readdirp: root argument must be a string. Usage: readdirp(root, options)");
  } else if (type && !ALL_TYPES.includes(type)) {
    throw new Error(`readdirp: Invalid type passed. Use one of ${ALL_TYPES.join(", ")}`);
  }
  options.root = root;
  return new ReaddirpStream(options);
}

// ../../node_modules/.pnpm/chokidar@4.0.3/node_modules/chokidar/esm/handler.js
import { watchFile, unwatchFile, watch as fs_watch } from "fs";
import { open, stat as stat3, lstat as lstat2, realpath as fsrealpath } from "fs/promises";
import * as sysPath from "path";
import { type as osType } from "os";
var STR_DATA = "data";
var STR_END = "end";
var STR_CLOSE = "close";
var EMPTY_FN = () => {
};
var pl = process.platform;
var isWindows = pl === "win32";
var isMacos = pl === "darwin";
var isLinux = pl === "linux";
var isFreeBSD = pl === "freebsd";
var isIBMi = osType() === "OS400";
var EVENTS = {
  ALL: "all",
  READY: "ready",
  ADD: "add",
  CHANGE: "change",
  ADD_DIR: "addDir",
  UNLINK: "unlink",
  UNLINK_DIR: "unlinkDir",
  RAW: "raw",
  ERROR: "error"
};
var EV = EVENTS;
var THROTTLE_MODE_WATCH = "watch";
var statMethods = { lstat: lstat2, stat: stat3 };
var KEY_LISTENERS = "listeners";
var KEY_ERR = "errHandlers";
var KEY_RAW = "rawEmitters";
var HANDLER_KEYS = [KEY_LISTENERS, KEY_ERR, KEY_RAW];
var binaryExtensions = /* @__PURE__ */ new Set([
  "3dm",
  "3ds",
  "3g2",
  "3gp",
  "7z",
  "a",
  "aac",
  "adp",
  "afdesign",
  "afphoto",
  "afpub",
  "ai",
  "aif",
  "aiff",
  "alz",
  "ape",
  "apk",
  "appimage",
  "ar",
  "arj",
  "asf",
  "au",
  "avi",
  "bak",
  "baml",
  "bh",
  "bin",
  "bk",
  "bmp",
  "btif",
  "bz2",
  "bzip2",
  "cab",
  "caf",
  "cgm",
  "class",
  "cmx",
  "cpio",
  "cr2",
  "cur",
  "dat",
  "dcm",
  "deb",
  "dex",
  "djvu",
  "dll",
  "dmg",
  "dng",
  "doc",
  "docm",
  "docx",
  "dot",
  "dotm",
  "dra",
  "DS_Store",
  "dsk",
  "dts",
  "dtshd",
  "dvb",
  "dwg",
  "dxf",
  "ecelp4800",
  "ecelp7470",
  "ecelp9600",
  "egg",
  "eol",
  "eot",
  "epub",
  "exe",
  "f4v",
  "fbs",
  "fh",
  "fla",
  "flac",
  "flatpak",
  "fli",
  "flv",
  "fpx",
  "fst",
  "fvt",
  "g3",
  "gh",
  "gif",
  "graffle",
  "gz",
  "gzip",
  "h261",
  "h263",
  "h264",
  "icns",
  "ico",
  "ief",
  "img",
  "ipa",
  "iso",
  "jar",
  "jpeg",
  "jpg",
  "jpgv",
  "jpm",
  "jxr",
  "key",
  "ktx",
  "lha",
  "lib",
  "lvp",
  "lz",
  "lzh",
  "lzma",
  "lzo",
  "m3u",
  "m4a",
  "m4v",
  "mar",
  "mdi",
  "mht",
  "mid",
  "midi",
  "mj2",
  "mka",
  "mkv",
  "mmr",
  "mng",
  "mobi",
  "mov",
  "movie",
  "mp3",
  "mp4",
  "mp4a",
  "mpeg",
  "mpg",
  "mpga",
  "mxu",
  "nef",
  "npx",
  "numbers",
  "nupkg",
  "o",
  "odp",
  "ods",
  "odt",
  "oga",
  "ogg",
  "ogv",
  "otf",
  "ott",
  "pages",
  "pbm",
  "pcx",
  "pdb",
  "pdf",
  "pea",
  "pgm",
  "pic",
  "png",
  "pnm",
  "pot",
  "potm",
  "potx",
  "ppa",
  "ppam",
  "ppm",
  "pps",
  "ppsm",
  "ppsx",
  "ppt",
  "pptm",
  "pptx",
  "psd",
  "pya",
  "pyc",
  "pyo",
  "pyv",
  "qt",
  "rar",
  "ras",
  "raw",
  "resources",
  "rgb",
  "rip",
  "rlc",
  "rmf",
  "rmvb",
  "rpm",
  "rtf",
  "rz",
  "s3m",
  "s7z",
  "scpt",
  "sgi",
  "shar",
  "snap",
  "sil",
  "sketch",
  "slk",
  "smv",
  "snk",
  "so",
  "stl",
  "suo",
  "sub",
  "swf",
  "tar",
  "tbz",
  "tbz2",
  "tga",
  "tgz",
  "thmx",
  "tif",
  "tiff",
  "tlz",
  "ttc",
  "ttf",
  "txz",
  "udf",
  "uvh",
  "uvi",
  "uvm",
  "uvp",
  "uvs",
  "uvu",
  "viv",
  "vob",
  "war",
  "wav",
  "wax",
  "wbmp",
  "wdp",
  "weba",
  "webm",
  "webp",
  "whl",
  "wim",
  "wm",
  "wma",
  "wmv",
  "wmx",
  "woff",
  "woff2",
  "wrm",
  "wvx",
  "xbm",
  "xif",
  "xla",
  "xlam",
  "xls",
  "xlsb",
  "xlsm",
  "xlsx",
  "xlt",
  "xltm",
  "xltx",
  "xm",
  "xmind",
  "xpi",
  "xpm",
  "xwd",
  "xz",
  "z",
  "zip",
  "zipx"
]);
var isBinaryPath = (filePath) => binaryExtensions.has(sysPath.extname(filePath).slice(1).toLowerCase());
var foreach = (val, fn) => {
  if (val instanceof Set) {
    val.forEach(fn);
  } else {
    fn(val);
  }
};
var addAndConvert = (main, prop, item) => {
  let container = main[prop];
  if (!(container instanceof Set)) {
    main[prop] = container = /* @__PURE__ */ new Set([container]);
  }
  container.add(item);
};
var clearItem = (cont) => (key) => {
  const set = cont[key];
  if (set instanceof Set) {
    set.clear();
  } else {
    delete cont[key];
  }
};
var delFromSet = (main, prop, item) => {
  const container = main[prop];
  if (container instanceof Set) {
    container.delete(item);
  } else if (container === item) {
    delete main[prop];
  }
};
var isEmptySet = (val) => val instanceof Set ? val.size === 0 : !val;
var FsWatchInstances = /* @__PURE__ */ new Map();
function createFsWatchInstance(path, options, listener, errHandler, emitRaw) {
  const handleEvent = (rawEvent, evPath) => {
    listener(path);
    emitRaw(rawEvent, evPath, { watchedPath: path });
    if (evPath && path !== evPath) {
      fsWatchBroadcast(sysPath.resolve(path, evPath), KEY_LISTENERS, sysPath.join(path, evPath));
    }
  };
  try {
    return fs_watch(path, {
      persistent: options.persistent
    }, handleEvent);
  } catch (error) {
    errHandler(error);
    return void 0;
  }
}
var fsWatchBroadcast = (fullPath, listenerType, val1, val2, val3) => {
  const cont = FsWatchInstances.get(fullPath);
  if (!cont)
    return;
  foreach(cont[listenerType], (listener) => {
    listener(val1, val2, val3);
  });
};
var setFsWatchListener = (path, fullPath, options, handlers) => {
  const { listener, errHandler, rawEmitter } = handlers;
  let cont = FsWatchInstances.get(fullPath);
  let watcher;
  if (!options.persistent) {
    watcher = createFsWatchInstance(path, options, listener, errHandler, rawEmitter);
    if (!watcher)
      return;
    return watcher.close.bind(watcher);
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_ERR, errHandler);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    watcher = createFsWatchInstance(
      path,
      options,
      fsWatchBroadcast.bind(null, fullPath, KEY_LISTENERS),
      errHandler,
      // no need to use broadcast here
      fsWatchBroadcast.bind(null, fullPath, KEY_RAW)
    );
    if (!watcher)
      return;
    watcher.on(EV.ERROR, async (error) => {
      const broadcastErr = fsWatchBroadcast.bind(null, fullPath, KEY_ERR);
      if (cont)
        cont.watcherUnusable = true;
      if (isWindows && error.code === "EPERM") {
        try {
          const fd = await open(path, "r");
          await fd.close();
          broadcastErr(error);
        } catch (err) {
        }
      } else {
        broadcastErr(error);
      }
    });
    cont = {
      listeners: listener,
      errHandlers: errHandler,
      rawEmitters: rawEmitter,
      watcher
    };
    FsWatchInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_ERR, errHandler);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      cont.watcher.close();
      FsWatchInstances.delete(fullPath);
      HANDLER_KEYS.forEach(clearItem(cont));
      cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var FsWatchFileInstances = /* @__PURE__ */ new Map();
var setFsWatchFileListener = (path, fullPath, options, handlers) => {
  const { listener, rawEmitter } = handlers;
  let cont = FsWatchFileInstances.get(fullPath);
  const copts = cont && cont.options;
  if (copts && (copts.persistent < options.persistent || copts.interval > options.interval)) {
    unwatchFile(fullPath);
    cont = void 0;
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    cont = {
      listeners: listener,
      rawEmitters: rawEmitter,
      options,
      watcher: watchFile(fullPath, options, (curr, prev) => {
        foreach(cont.rawEmitters, (rawEmitter2) => {
          rawEmitter2(EV.CHANGE, fullPath, { curr, prev });
        });
        const currmtime = curr.mtimeMs;
        if (curr.size !== prev.size || currmtime > prev.mtimeMs || currmtime === 0) {
          foreach(cont.listeners, (listener2) => listener2(path, curr));
        }
      })
    };
    FsWatchFileInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      FsWatchFileInstances.delete(fullPath);
      unwatchFile(fullPath);
      cont.options = cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var NodeFsHandler = class {
  constructor(fsW) {
    this.fsw = fsW;
    this._boundHandleError = (error) => fsW._handleError(error);
  }
  /**
   * Watch file for changes with fs_watchFile or fs_watch.
   * @param path to file or dir
   * @param listener on fs change
   * @returns closer for the watcher instance
   */
  _watchWithNodeFs(path, listener) {
    const opts = this.fsw.options;
    const directory = sysPath.dirname(path);
    const basename3 = sysPath.basename(path);
    const parent = this.fsw._getWatchedDir(directory);
    parent.add(basename3);
    const absolutePath = sysPath.resolve(path);
    const options = {
      persistent: opts.persistent
    };
    if (!listener)
      listener = EMPTY_FN;
    let closer;
    if (opts.usePolling) {
      const enableBin = opts.interval !== opts.binaryInterval;
      options.interval = enableBin && isBinaryPath(basename3) ? opts.binaryInterval : opts.interval;
      closer = setFsWatchFileListener(path, absolutePath, options, {
        listener,
        rawEmitter: this.fsw._emitRaw
      });
    } else {
      closer = setFsWatchListener(path, absolutePath, options, {
        listener,
        errHandler: this._boundHandleError,
        rawEmitter: this.fsw._emitRaw
      });
    }
    return closer;
  }
  /**
   * Watch a file and emit add event if warranted.
   * @returns closer for the watcher instance
   */
  _handleFile(file, stats, initialAdd) {
    if (this.fsw.closed) {
      return;
    }
    const dirname4 = sysPath.dirname(file);
    const basename3 = sysPath.basename(file);
    const parent = this.fsw._getWatchedDir(dirname4);
    let prevStats = stats;
    if (parent.has(basename3))
      return;
    const listener = async (path, newStats) => {
      if (!this.fsw._throttle(THROTTLE_MODE_WATCH, file, 5))
        return;
      if (!newStats || newStats.mtimeMs === 0) {
        try {
          const newStats2 = await stat3(file);
          if (this.fsw.closed)
            return;
          const at = newStats2.atimeMs;
          const mt = newStats2.mtimeMs;
          if (!at || at <= mt || mt !== prevStats.mtimeMs) {
            this.fsw._emit(EV.CHANGE, file, newStats2);
          }
          if ((isMacos || isLinux || isFreeBSD) && prevStats.ino !== newStats2.ino) {
            this.fsw._closeFile(path);
            prevStats = newStats2;
            const closer2 = this._watchWithNodeFs(file, listener);
            if (closer2)
              this.fsw._addPathCloser(path, closer2);
          } else {
            prevStats = newStats2;
          }
        } catch (error) {
          this.fsw._remove(dirname4, basename3);
        }
      } else if (parent.has(basename3)) {
        const at = newStats.atimeMs;
        const mt = newStats.mtimeMs;
        if (!at || at <= mt || mt !== prevStats.mtimeMs) {
          this.fsw._emit(EV.CHANGE, file, newStats);
        }
        prevStats = newStats;
      }
    };
    const closer = this._watchWithNodeFs(file, listener);
    if (!(initialAdd && this.fsw.options.ignoreInitial) && this.fsw._isntIgnored(file)) {
      if (!this.fsw._throttle(EV.ADD, file, 0))
        return;
      this.fsw._emit(EV.ADD, file, stats);
    }
    return closer;
  }
  /**
   * Handle symlinks encountered while reading a dir.
   * @param entry returned by readdirp
   * @param directory path of dir being read
   * @param path of this item
   * @param item basename of this item
   * @returns true if no more processing is needed for this entry.
   */
  async _handleSymlink(entry, directory, path, item) {
    if (this.fsw.closed) {
      return;
    }
    const full = entry.fullPath;
    const dir = this.fsw._getWatchedDir(directory);
    if (!this.fsw.options.followSymlinks) {
      this.fsw._incrReadyCount();
      let linkPath;
      try {
        linkPath = await fsrealpath(path);
      } catch (e) {
        this.fsw._emitReady();
        return true;
      }
      if (this.fsw.closed)
        return;
      if (dir.has(item)) {
        if (this.fsw._symlinkPaths.get(full) !== linkPath) {
          this.fsw._symlinkPaths.set(full, linkPath);
          this.fsw._emit(EV.CHANGE, path, entry.stats);
        }
      } else {
        dir.add(item);
        this.fsw._symlinkPaths.set(full, linkPath);
        this.fsw._emit(EV.ADD, path, entry.stats);
      }
      this.fsw._emitReady();
      return true;
    }
    if (this.fsw._symlinkPaths.has(full)) {
      return true;
    }
    this.fsw._symlinkPaths.set(full, true);
  }
  _handleRead(directory, initialAdd, wh, target, dir, depth, throttler) {
    directory = sysPath.join(directory, "");
    throttler = this.fsw._throttle("readdir", directory, 1e3);
    if (!throttler)
      return;
    const previous = this.fsw._getWatchedDir(wh.path);
    const current = /* @__PURE__ */ new Set();
    let stream = this.fsw._readdirp(directory, {
      fileFilter: (entry) => wh.filterPath(entry),
      directoryFilter: (entry) => wh.filterDir(entry)
    });
    if (!stream)
      return;
    stream.on(STR_DATA, async (entry) => {
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      const item = entry.path;
      let path = sysPath.join(directory, item);
      current.add(item);
      if (entry.stats.isSymbolicLink() && await this._handleSymlink(entry, directory, path, item)) {
        return;
      }
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      if (item === target || !target && !previous.has(item)) {
        this.fsw._incrReadyCount();
        path = sysPath.join(dir, sysPath.relative(dir, path));
        this._addToNodeFs(path, initialAdd, wh, depth + 1);
      }
    }).on(EV.ERROR, this._boundHandleError);
    return new Promise((resolve8, reject) => {
      if (!stream)
        return reject();
      stream.once(STR_END, () => {
        if (this.fsw.closed) {
          stream = void 0;
          return;
        }
        const wasThrottled = throttler ? throttler.clear() : false;
        resolve8(void 0);
        previous.getChildren().filter((item) => {
          return item !== directory && !current.has(item);
        }).forEach((item) => {
          this.fsw._remove(directory, item);
        });
        stream = void 0;
        if (wasThrottled)
          this._handleRead(directory, false, wh, target, dir, depth, throttler);
      });
    });
  }
  /**
   * Read directory to add / remove files from `@watched` list and re-read it on change.
   * @param dir fs path
   * @param stats
   * @param initialAdd
   * @param depth relative to user-supplied path
   * @param target child path targeted for watch
   * @param wh Common watch helpers for this path
   * @param realpath
   * @returns closer for the watcher instance.
   */
  async _handleDir(dir, stats, initialAdd, depth, target, wh, realpath2) {
    const parentDir = this.fsw._getWatchedDir(sysPath.dirname(dir));
    const tracked = parentDir.has(sysPath.basename(dir));
    if (!(initialAdd && this.fsw.options.ignoreInitial) && !target && !tracked) {
      this.fsw._emit(EV.ADD_DIR, dir, stats);
    }
    parentDir.add(sysPath.basename(dir));
    this.fsw._getWatchedDir(dir);
    let throttler;
    let closer;
    const oDepth = this.fsw.options.depth;
    if ((oDepth == null || depth <= oDepth) && !this.fsw._symlinkPaths.has(realpath2)) {
      if (!target) {
        await this._handleRead(dir, initialAdd, wh, target, dir, depth, throttler);
        if (this.fsw.closed)
          return;
      }
      closer = this._watchWithNodeFs(dir, (dirPath, stats2) => {
        if (stats2 && stats2.mtimeMs === 0)
          return;
        this._handleRead(dirPath, false, wh, target, dir, depth, throttler);
      });
    }
    return closer;
  }
  /**
   * Handle added file, directory, or glob pattern.
   * Delegates call to _handleFile / _handleDir after checks.
   * @param path to file or ir
   * @param initialAdd was the file added at watch instantiation?
   * @param priorWh depth relative to user-supplied path
   * @param depth Child path actually targeted for watch
   * @param target Child path actually targeted for watch
   */
  async _addToNodeFs(path, initialAdd, priorWh, depth, target) {
    const ready = this.fsw._emitReady;
    if (this.fsw._isIgnored(path) || this.fsw.closed) {
      ready();
      return false;
    }
    const wh = this.fsw._getWatchHelpers(path);
    if (priorWh) {
      wh.filterPath = (entry) => priorWh.filterPath(entry);
      wh.filterDir = (entry) => priorWh.filterDir(entry);
    }
    try {
      const stats = await statMethods[wh.statMethod](wh.watchPath);
      if (this.fsw.closed)
        return;
      if (this.fsw._isIgnored(wh.watchPath, stats)) {
        ready();
        return false;
      }
      const follow = this.fsw.options.followSymlinks;
      let closer;
      if (stats.isDirectory()) {
        const absPath = sysPath.resolve(path);
        const targetPath = follow ? await fsrealpath(path) : path;
        if (this.fsw.closed)
          return;
        closer = await this._handleDir(wh.watchPath, stats, initialAdd, depth, target, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (absPath !== targetPath && targetPath !== void 0) {
          this.fsw._symlinkPaths.set(absPath, targetPath);
        }
      } else if (stats.isSymbolicLink()) {
        const targetPath = follow ? await fsrealpath(path) : path;
        if (this.fsw.closed)
          return;
        const parent = sysPath.dirname(wh.watchPath);
        this.fsw._getWatchedDir(parent).add(wh.watchPath);
        this.fsw._emit(EV.ADD, wh.watchPath, stats);
        closer = await this._handleDir(parent, stats, initialAdd, depth, path, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (targetPath !== void 0) {
          this.fsw._symlinkPaths.set(sysPath.resolve(path), targetPath);
        }
      } else {
        closer = this._handleFile(wh.watchPath, stats, initialAdd);
      }
      ready();
      if (closer)
        this.fsw._addPathCloser(path, closer);
      return false;
    } catch (error) {
      if (this.fsw._handleError(error)) {
        ready();
        return path;
      }
    }
  }
};

// ../../node_modules/.pnpm/chokidar@4.0.3/node_modules/chokidar/esm/index.js
var SLASH = "/";
var SLASH_SLASH = "//";
var ONE_DOT = ".";
var TWO_DOTS = "..";
var STRING_TYPE = "string";
var BACK_SLASH_RE = /\\/g;
var DOUBLE_SLASH_RE = /\/\//;
var DOT_RE = /\..*\.(sw[px])$|~$|\.subl.*\.tmp/;
var REPLACER_RE = /^\.[/\\]/;
function arrify(item) {
  return Array.isArray(item) ? item : [item];
}
var isMatcherObject = (matcher) => typeof matcher === "object" && matcher !== null && !(matcher instanceof RegExp);
function createPattern(matcher) {
  if (typeof matcher === "function")
    return matcher;
  if (typeof matcher === "string")
    return (string) => matcher === string;
  if (matcher instanceof RegExp)
    return (string) => matcher.test(string);
  if (typeof matcher === "object" && matcher !== null) {
    return (string) => {
      if (matcher.path === string)
        return true;
      if (matcher.recursive) {
        const relative5 = sysPath2.relative(matcher.path, string);
        if (!relative5) {
          return false;
        }
        return !relative5.startsWith("..") && !sysPath2.isAbsolute(relative5);
      }
      return false;
    };
  }
  return () => false;
}
function normalizePath(path) {
  if (typeof path !== "string")
    throw new Error("string expected");
  path = sysPath2.normalize(path);
  path = path.replace(/\\/g, "/");
  let prepend = false;
  if (path.startsWith("//"))
    prepend = true;
  const DOUBLE_SLASH_RE2 = /\/\//;
  while (path.match(DOUBLE_SLASH_RE2))
    path = path.replace(DOUBLE_SLASH_RE2, "/");
  if (prepend)
    path = "/" + path;
  return path;
}
function matchPatterns(patterns, testString, stats) {
  const path = normalizePath(testString);
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index];
    if (pattern(path, stats)) {
      return true;
    }
  }
  return false;
}
function anymatch(matchers, testString) {
  if (matchers == null) {
    throw new TypeError("anymatch: specify first argument");
  }
  const matchersArray = arrify(matchers);
  const patterns = matchersArray.map((matcher) => createPattern(matcher));
  if (testString == null) {
    return (testString2, stats) => {
      return matchPatterns(patterns, testString2, stats);
    };
  }
  return matchPatterns(patterns, testString);
}
var unifyPaths = (paths_) => {
  const paths = arrify(paths_).flat();
  if (!paths.every((p) => typeof p === STRING_TYPE)) {
    throw new TypeError(`Non-string provided as watch path: ${paths}`);
  }
  return paths.map(normalizePathToUnix);
};
var toUnix = (string) => {
  let str = string.replace(BACK_SLASH_RE, SLASH);
  let prepend = false;
  if (str.startsWith(SLASH_SLASH)) {
    prepend = true;
  }
  while (str.match(DOUBLE_SLASH_RE)) {
    str = str.replace(DOUBLE_SLASH_RE, SLASH);
  }
  if (prepend) {
    str = SLASH + str;
  }
  return str;
};
var normalizePathToUnix = (path) => toUnix(sysPath2.normalize(toUnix(path)));
var normalizeIgnored = (cwd = "") => (path) => {
  if (typeof path === "string") {
    return normalizePathToUnix(sysPath2.isAbsolute(path) ? path : sysPath2.join(cwd, path));
  } else {
    return path;
  }
};
var getAbsolutePath = (path, cwd) => {
  if (sysPath2.isAbsolute(path)) {
    return path;
  }
  return sysPath2.join(cwd, path);
};
var EMPTY_SET = Object.freeze(/* @__PURE__ */ new Set());
var DirEntry = class {
  constructor(dir, removeWatcher) {
    this.path = dir;
    this._removeWatcher = removeWatcher;
    this.items = /* @__PURE__ */ new Set();
  }
  add(item) {
    const { items } = this;
    if (!items)
      return;
    if (item !== ONE_DOT && item !== TWO_DOTS)
      items.add(item);
  }
  async remove(item) {
    const { items } = this;
    if (!items)
      return;
    items.delete(item);
    if (items.size > 0)
      return;
    const dir = this.path;
    try {
      await readdir2(dir);
    } catch (err) {
      if (this._removeWatcher) {
        this._removeWatcher(sysPath2.dirname(dir), sysPath2.basename(dir));
      }
    }
  }
  has(item) {
    const { items } = this;
    if (!items)
      return;
    return items.has(item);
  }
  getChildren() {
    const { items } = this;
    if (!items)
      return [];
    return [...items.values()];
  }
  dispose() {
    this.items.clear();
    this.path = "";
    this._removeWatcher = EMPTY_FN;
    this.items = EMPTY_SET;
    Object.freeze(this);
  }
};
var STAT_METHOD_F = "stat";
var STAT_METHOD_L = "lstat";
var WatchHelper = class {
  constructor(path, follow, fsw) {
    this.fsw = fsw;
    const watchPath = path;
    this.path = path = path.replace(REPLACER_RE, "");
    this.watchPath = watchPath;
    this.fullWatchPath = sysPath2.resolve(watchPath);
    this.dirParts = [];
    this.dirParts.forEach((parts) => {
      if (parts.length > 1)
        parts.pop();
    });
    this.followSymlinks = follow;
    this.statMethod = follow ? STAT_METHOD_F : STAT_METHOD_L;
  }
  entryPath(entry) {
    return sysPath2.join(this.watchPath, sysPath2.relative(this.watchPath, entry.fullPath));
  }
  filterPath(entry) {
    const { stats } = entry;
    if (stats && stats.isSymbolicLink())
      return this.filterDir(entry);
    const resolvedPath = this.entryPath(entry);
    return this.fsw._isntIgnored(resolvedPath, stats) && this.fsw._hasReadPermissions(stats);
  }
  filterDir(entry) {
    return this.fsw._isntIgnored(this.entryPath(entry), entry.stats);
  }
};
var FSWatcher = class extends EventEmitter {
  // Not indenting methods for history sake; for now.
  constructor(_opts = {}) {
    super();
    this.closed = false;
    this._closers = /* @__PURE__ */ new Map();
    this._ignoredPaths = /* @__PURE__ */ new Set();
    this._throttled = /* @__PURE__ */ new Map();
    this._streams = /* @__PURE__ */ new Set();
    this._symlinkPaths = /* @__PURE__ */ new Map();
    this._watched = /* @__PURE__ */ new Map();
    this._pendingWrites = /* @__PURE__ */ new Map();
    this._pendingUnlinks = /* @__PURE__ */ new Map();
    this._readyCount = 0;
    this._readyEmitted = false;
    const awf = _opts.awaitWriteFinish;
    const DEF_AWF = { stabilityThreshold: 2e3, pollInterval: 100 };
    const opts = {
      // Defaults
      persistent: true,
      ignoreInitial: false,
      ignorePermissionErrors: false,
      interval: 100,
      binaryInterval: 300,
      followSymlinks: true,
      usePolling: false,
      // useAsync: false,
      atomic: true,
      // NOTE: overwritten later (depends on usePolling)
      ..._opts,
      // Change format
      ignored: _opts.ignored ? arrify(_opts.ignored) : arrify([]),
      awaitWriteFinish: awf === true ? DEF_AWF : typeof awf === "object" ? { ...DEF_AWF, ...awf } : false
    };
    if (isIBMi)
      opts.usePolling = true;
    if (opts.atomic === void 0)
      opts.atomic = !opts.usePolling;
    const envPoll = process.env.CHOKIDAR_USEPOLLING;
    if (envPoll !== void 0) {
      const envLower = envPoll.toLowerCase();
      if (envLower === "false" || envLower === "0")
        opts.usePolling = false;
      else if (envLower === "true" || envLower === "1")
        opts.usePolling = true;
      else
        opts.usePolling = !!envLower;
    }
    const envInterval = process.env.CHOKIDAR_INTERVAL;
    if (envInterval)
      opts.interval = Number.parseInt(envInterval, 10);
    let readyCalls = 0;
    this._emitReady = () => {
      readyCalls++;
      if (readyCalls >= this._readyCount) {
        this._emitReady = EMPTY_FN;
        this._readyEmitted = true;
        process.nextTick(() => this.emit(EVENTS.READY));
      }
    };
    this._emitRaw = (...args) => this.emit(EVENTS.RAW, ...args);
    this._boundRemove = this._remove.bind(this);
    this.options = opts;
    this._nodeFsHandler = new NodeFsHandler(this);
    Object.freeze(opts);
  }
  _addIgnoredPath(matcher) {
    if (isMatcherObject(matcher)) {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher.path && ignored.recursive === matcher.recursive) {
          return;
        }
      }
    }
    this._ignoredPaths.add(matcher);
  }
  _removeIgnoredPath(matcher) {
    this._ignoredPaths.delete(matcher);
    if (typeof matcher === "string") {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher) {
          this._ignoredPaths.delete(ignored);
        }
      }
    }
  }
  // Public methods
  /**
   * Adds paths to be watched on an existing FSWatcher instance.
   * @param paths_ file or file list. Other arguments are unused
   */
  add(paths_, _origAdd, _internal) {
    const { cwd } = this.options;
    this.closed = false;
    this._closePromise = void 0;
    let paths = unifyPaths(paths_);
    if (cwd) {
      paths = paths.map((path) => {
        const absPath = getAbsolutePath(path, cwd);
        return absPath;
      });
    }
    paths.forEach((path) => {
      this._removeIgnoredPath(path);
    });
    this._userIgnored = void 0;
    if (!this._readyCount)
      this._readyCount = 0;
    this._readyCount += paths.length;
    Promise.all(paths.map(async (path) => {
      const res = await this._nodeFsHandler._addToNodeFs(path, !_internal, void 0, 0, _origAdd);
      if (res)
        this._emitReady();
      return res;
    })).then((results) => {
      if (this.closed)
        return;
      results.forEach((item) => {
        if (item)
          this.add(sysPath2.dirname(item), sysPath2.basename(_origAdd || item));
      });
    });
    return this;
  }
  /**
   * Close watchers or start ignoring events from specified paths.
   */
  unwatch(paths_) {
    if (this.closed)
      return this;
    const paths = unifyPaths(paths_);
    const { cwd } = this.options;
    paths.forEach((path) => {
      if (!sysPath2.isAbsolute(path) && !this._closers.has(path)) {
        if (cwd)
          path = sysPath2.join(cwd, path);
        path = sysPath2.resolve(path);
      }
      this._closePath(path);
      this._addIgnoredPath(path);
      if (this._watched.has(path)) {
        this._addIgnoredPath({
          path,
          recursive: true
        });
      }
      this._userIgnored = void 0;
    });
    return this;
  }
  /**
   * Close watchers and remove all listeners from watched paths.
   */
  close() {
    if (this._closePromise) {
      return this._closePromise;
    }
    this.closed = true;
    this.removeAllListeners();
    const closers = [];
    this._closers.forEach((closerList) => closerList.forEach((closer) => {
      const promise = closer();
      if (promise instanceof Promise)
        closers.push(promise);
    }));
    this._streams.forEach((stream) => stream.destroy());
    this._userIgnored = void 0;
    this._readyCount = 0;
    this._readyEmitted = false;
    this._watched.forEach((dirent) => dirent.dispose());
    this._closers.clear();
    this._watched.clear();
    this._streams.clear();
    this._symlinkPaths.clear();
    this._throttled.clear();
    this._closePromise = closers.length ? Promise.all(closers).then(() => void 0) : Promise.resolve();
    return this._closePromise;
  }
  /**
   * Expose list of watched paths
   * @returns for chaining
   */
  getWatched() {
    const watchList = {};
    this._watched.forEach((entry, dir) => {
      const key = this.options.cwd ? sysPath2.relative(this.options.cwd, dir) : dir;
      const index = key || ONE_DOT;
      watchList[index] = entry.getChildren().sort();
    });
    return watchList;
  }
  emitWithAll(event, args) {
    this.emit(event, ...args);
    if (event !== EVENTS.ERROR)
      this.emit(EVENTS.ALL, event, ...args);
  }
  // Common helpers
  // --------------
  /**
   * Normalize and emit events.
   * Calling _emit DOES NOT MEAN emit() would be called!
   * @param event Type of event
   * @param path File or directory path
   * @param stats arguments to be passed with event
   * @returns the error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  async _emit(event, path, stats) {
    if (this.closed)
      return;
    const opts = this.options;
    if (isWindows)
      path = sysPath2.normalize(path);
    if (opts.cwd)
      path = sysPath2.relative(opts.cwd, path);
    const args = [path];
    if (stats != null)
      args.push(stats);
    const awf = opts.awaitWriteFinish;
    let pw;
    if (awf && (pw = this._pendingWrites.get(path))) {
      pw.lastChange = /* @__PURE__ */ new Date();
      return this;
    }
    if (opts.atomic) {
      if (event === EVENTS.UNLINK) {
        this._pendingUnlinks.set(path, [event, ...args]);
        setTimeout(() => {
          this._pendingUnlinks.forEach((entry, path2) => {
            this.emit(...entry);
            this.emit(EVENTS.ALL, ...entry);
            this._pendingUnlinks.delete(path2);
          });
        }, typeof opts.atomic === "number" ? opts.atomic : 100);
        return this;
      }
      if (event === EVENTS.ADD && this._pendingUnlinks.has(path)) {
        event = EVENTS.CHANGE;
        this._pendingUnlinks.delete(path);
      }
    }
    if (awf && (event === EVENTS.ADD || event === EVENTS.CHANGE) && this._readyEmitted) {
      const awfEmit = (err, stats2) => {
        if (err) {
          event = EVENTS.ERROR;
          args[0] = err;
          this.emitWithAll(event, args);
        } else if (stats2) {
          if (args.length > 1) {
            args[1] = stats2;
          } else {
            args.push(stats2);
          }
          this.emitWithAll(event, args);
        }
      };
      this._awaitWriteFinish(path, awf.stabilityThreshold, event, awfEmit);
      return this;
    }
    if (event === EVENTS.CHANGE) {
      const isThrottled = !this._throttle(EVENTS.CHANGE, path, 50);
      if (isThrottled)
        return this;
    }
    if (opts.alwaysStat && stats === void 0 && (event === EVENTS.ADD || event === EVENTS.ADD_DIR || event === EVENTS.CHANGE)) {
      const fullPath = opts.cwd ? sysPath2.join(opts.cwd, path) : path;
      let stats2;
      try {
        stats2 = await stat4(fullPath);
      } catch (err) {
      }
      if (!stats2 || this.closed)
        return;
      args.push(stats2);
    }
    this.emitWithAll(event, args);
    return this;
  }
  /**
   * Common handler for errors
   * @returns The error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  _handleError(error) {
    const code = error && error.code;
    if (error && code !== "ENOENT" && code !== "ENOTDIR" && (!this.options.ignorePermissionErrors || code !== "EPERM" && code !== "EACCES")) {
      this.emit(EVENTS.ERROR, error);
    }
    return error || this.closed;
  }
  /**
   * Helper utility for throttling
   * @param actionType type being throttled
   * @param path being acted upon
   * @param timeout duration of time to suppress duplicate actions
   * @returns tracking object or false if action should be suppressed
   */
  _throttle(actionType, path, timeout) {
    if (!this._throttled.has(actionType)) {
      this._throttled.set(actionType, /* @__PURE__ */ new Map());
    }
    const action = this._throttled.get(actionType);
    if (!action)
      throw new Error("invalid throttle");
    const actionPath = action.get(path);
    if (actionPath) {
      actionPath.count++;
      return false;
    }
    let timeoutObject;
    const clear = () => {
      const item = action.get(path);
      const count = item ? item.count : 0;
      action.delete(path);
      clearTimeout(timeoutObject);
      if (item)
        clearTimeout(item.timeoutObject);
      return count;
    };
    timeoutObject = setTimeout(clear, timeout);
    const thr = { timeoutObject, clear, count: 0 };
    action.set(path, thr);
    return thr;
  }
  _incrReadyCount() {
    return this._readyCount++;
  }
  /**
   * Awaits write operation to finish.
   * Polls a newly created file for size variations. When files size does not change for 'threshold' milliseconds calls callback.
   * @param path being acted upon
   * @param threshold Time in milliseconds a file size must be fixed before acknowledging write OP is finished
   * @param event
   * @param awfEmit Callback to be called when ready for event to be emitted.
   */
  _awaitWriteFinish(path, threshold, event, awfEmit) {
    const awf = this.options.awaitWriteFinish;
    if (typeof awf !== "object")
      return;
    const pollInterval = awf.pollInterval;
    let timeoutHandler;
    let fullPath = path;
    if (this.options.cwd && !sysPath2.isAbsolute(path)) {
      fullPath = sysPath2.join(this.options.cwd, path);
    }
    const now = /* @__PURE__ */ new Date();
    const writes = this._pendingWrites;
    function awaitWriteFinishFn(prevStat) {
      statcb(fullPath, (err, curStat) => {
        if (err || !writes.has(path)) {
          if (err && err.code !== "ENOENT")
            awfEmit(err);
          return;
        }
        const now2 = Number(/* @__PURE__ */ new Date());
        if (prevStat && curStat.size !== prevStat.size) {
          writes.get(path).lastChange = now2;
        }
        const pw = writes.get(path);
        const df = now2 - pw.lastChange;
        if (df >= threshold) {
          writes.delete(path);
          awfEmit(void 0, curStat);
        } else {
          timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval, curStat);
        }
      });
    }
    if (!writes.has(path)) {
      writes.set(path, {
        lastChange: now,
        cancelWait: () => {
          writes.delete(path);
          clearTimeout(timeoutHandler);
          return event;
        }
      });
      timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval);
    }
  }
  /**
   * Determines whether user has asked to ignore this path.
   */
  _isIgnored(path, stats) {
    if (this.options.atomic && DOT_RE.test(path))
      return true;
    if (!this._userIgnored) {
      const { cwd } = this.options;
      const ign = this.options.ignored;
      const ignored = (ign || []).map(normalizeIgnored(cwd));
      const ignoredPaths = [...this._ignoredPaths];
      const list = [...ignoredPaths.map(normalizeIgnored(cwd)), ...ignored];
      this._userIgnored = anymatch(list, void 0);
    }
    return this._userIgnored(path, stats);
  }
  _isntIgnored(path, stat6) {
    return !this._isIgnored(path, stat6);
  }
  /**
   * Provides a set of common helpers and properties relating to symlink handling.
   * @param path file or directory pattern being watched
   */
  _getWatchHelpers(path) {
    return new WatchHelper(path, this.options.followSymlinks, this);
  }
  // Directory helpers
  // -----------------
  /**
   * Provides directory tracking objects
   * @param directory path of the directory
   */
  _getWatchedDir(directory) {
    const dir = sysPath2.resolve(directory);
    if (!this._watched.has(dir))
      this._watched.set(dir, new DirEntry(dir, this._boundRemove));
    return this._watched.get(dir);
  }
  // File helpers
  // ------------
  /**
   * Check for read permissions: https://stackoverflow.com/a/11781404/1358405
   */
  _hasReadPermissions(stats) {
    if (this.options.ignorePermissionErrors)
      return true;
    return Boolean(Number(stats.mode) & 256);
  }
  /**
   * Handles emitting unlink events for
   * files and directories, and via recursion, for
   * files and directories within directories that are unlinked
   * @param directory within which the following item is located
   * @param item      base path of item/directory
   */
  _remove(directory, item, isDirectory) {
    const path = sysPath2.join(directory, item);
    const fullPath = sysPath2.resolve(path);
    isDirectory = isDirectory != null ? isDirectory : this._watched.has(path) || this._watched.has(fullPath);
    if (!this._throttle("remove", path, 100))
      return;
    if (!isDirectory && this._watched.size === 1) {
      this.add(directory, item, true);
    }
    const wp = this._getWatchedDir(path);
    const nestedDirectoryChildren = wp.getChildren();
    nestedDirectoryChildren.forEach((nested) => this._remove(path, nested));
    const parent = this._getWatchedDir(directory);
    const wasTracked = parent.has(item);
    parent.remove(item);
    if (this._symlinkPaths.has(fullPath)) {
      this._symlinkPaths.delete(fullPath);
    }
    let relPath = path;
    if (this.options.cwd)
      relPath = sysPath2.relative(this.options.cwd, path);
    if (this.options.awaitWriteFinish && this._pendingWrites.has(relPath)) {
      const event = this._pendingWrites.get(relPath).cancelWait();
      if (event === EVENTS.ADD)
        return;
    }
    this._watched.delete(path);
    this._watched.delete(fullPath);
    const eventName = isDirectory ? EVENTS.UNLINK_DIR : EVENTS.UNLINK;
    if (wasTracked && !this._isIgnored(path))
      this._emit(eventName, path);
    this._closePath(path);
  }
  /**
   * Closes all watchers for a path
   */
  _closePath(path) {
    this._closeFile(path);
    const dir = sysPath2.dirname(path);
    this._getWatchedDir(dir).remove(sysPath2.basename(path));
  }
  /**
   * Closes only file-specific watchers
   */
  _closeFile(path) {
    const closers = this._closers.get(path);
    if (!closers)
      return;
    closers.forEach((closer) => closer());
    this._closers.delete(path);
  }
  _addPathCloser(path, closer) {
    if (!closer)
      return;
    let list = this._closers.get(path);
    if (!list) {
      list = [];
      this._closers.set(path, list);
    }
    list.push(closer);
  }
  _readdirp(root, opts) {
    if (this.closed)
      return;
    const options = { type: EVENTS.ALL, alwaysStat: true, lstat: true, ...opts, depth: 0 };
    let stream = readdirp(root, options);
    this._streams.add(stream);
    stream.once(STR_CLOSE, () => {
      stream = void 0;
    });
    stream.once(STR_END, () => {
      if (stream) {
        this._streams.delete(stream);
        stream = void 0;
      }
    });
    return stream;
  }
};
function watch(paths, options = {}) {
  const watcher = new FSWatcher(options);
  watcher.add(paths);
  return watcher;
}
var esm_default = { watch, FSWatcher };

// src/dev/dev-watcher.ts
import { stat as stat5 } from "node:fs/promises";
import { relative as relative3, sep as sep2 } from "node:path";
var defaultPollIntervalMs = 1e3;
function createDevWatcher(input) {
  const ignorePrefixes = (input.ignore ?? []).map(normalizePrefix).filter(Boolean);
  const ignored = (path) => shouldIgnoreWatchPath(relative3(input.root, path), ignorePrefixes);
  const watcher = esm_default.watch(input.root, {
    ignoreInitial: true,
    ignored,
    atomic: true,
    followSymlinks: false
  });
  watcher.on("all", (_event, path) => {
    if (!ignored(path)) input.onChange(path, "watch");
  });
  let readySettled = false;
  const ready = new Promise((resolve8, reject) => {
    watcher.once("ready", () => {
      readySettled = true;
      resolve8();
    });
    watcher.on("error", (error) => {
      if (readySettled) return;
      readySettled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
  let tracked = /* @__PURE__ */ new Map();
  let trackGeneration = 0;
  let polling = false;
  const poll = async () => {
    if (polling) return;
    polling = true;
    const map = tracked;
    const generation = trackGeneration;
    try {
      for (const [path, previous] of [...map]) {
        if (tracked !== map || generation !== trackGeneration) return;
        const next = await fingerprint(path);
        if (tracked !== map || generation !== trackGeneration) return;
        if (!map.has(path)) continue;
        if (previous !== null && next !== previous) {
          if (tracked !== map || generation !== trackGeneration) return;
          if (input.onChange(path, "poll") === false) continue;
          if (tracked !== map || generation !== trackGeneration) return;
          map.set(path, next);
        } else if (previous === null) {
          map.set(path, next);
        }
      }
    } finally {
      polling = false;
    }
  };
  const timer = setInterval(
    () => void poll(),
    input.pollIntervalMs ?? defaultPollIntervalMs
  );
  timer.unref();
  return {
    ready,
    rebaseline: async () => {
      const generation = ++trackGeneration;
      const previousTracked = tracked;
      tracked = /* @__PURE__ */ new Map();
      const next = /* @__PURE__ */ new Map();
      for (const path of previousTracked.keys()) {
        next.set(path, await fingerprint(path));
        if (generation !== trackGeneration) return;
      }
      if (generation !== trackGeneration) return;
      tracked = next;
      trackGeneration++;
    },
    track: async (paths, options) => {
      const ignoreChanges = new Set(options?.ignoreChanges ?? []);
      const generation = ++trackGeneration;
      const previousTracked = tracked;
      tracked = /* @__PURE__ */ new Map();
      const changedDuringBuild = [];
      const next = /* @__PURE__ */ new Map();
      const external = new Set(options?.external ?? []);
      for (const path of [...paths, ...external]) {
        if (!external.has(path) && ignored(path)) continue;
        const current = await fingerprint(path);
        if (generation !== trackGeneration) return [];
        const previous = previousTracked.get(path);
        if (previous !== void 0 && previous !== null && current !== previous && !ignoreChanges.has(path)) {
          changedDuringBuild.push(path);
        }
        next.set(path, current);
      }
      if (generation !== trackGeneration) return [];
      tracked = next;
      trackGeneration++;
      return changedDuringBuild;
    },
    close: async () => {
      clearInterval(timer);
      trackGeneration++;
      tracked = /* @__PURE__ */ new Map();
      await watcher.close();
    }
  };
}
async function fingerprint(path) {
  try {
    const info = await stat5(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return "missing";
  }
}
function normalizePrefix(prefix) {
  return prefix.split(sep2).join("/").replace(/^\.\//, "").replace(/\/+$/, "");
}
function shouldIgnoreWatchPath(relativePath, ignorePrefixes = []) {
  if (!relativePath || relativePath === ".") return false;
  if (relativePath.startsWith("..")) return true;
  relativePath = relativePath.split(sep2).join("/");
  const segments = relativePath.split("/");
  if (segments.some(
    (segment) => segment === "node_modules" || segment.startsWith(".")
  )) {
    return true;
  }
  if (relativePath.endsWith(".map")) return true;
  return ignorePrefixes.some(
    (prefix) => relativePath === prefix || relativePath.startsWith(`${prefix}/`)
  );
}

// src/dev/error-page.ts
function wantsHtml(req) {
  const accept = req.headers.accept ?? "";
  return /\btext\/html\b/.test(accept);
}
function sendDevError(req, res, status, view, options = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const headers = {
    "cache-control": "no-store",
    "x-kody-dev-error": view.kind
  };
  if (wantsHtml(req)) {
    res.writeHead(status, {
      ...headers,
      "content-type": "text/html; charset=utf-8"
    });
    res.end(renderDevErrorPage(view) + (options.htmlTail ?? ""));
    return;
  }
  res.writeHead(status, {
    ...headers,
    "content-type": "text/plain; charset=utf-8"
  });
  res.end(
    `kody dev ${view.kind} error${view.request ? ` (${view.request})` : ""}

${view.detail}
`
  );
}
function renderDevErrorPage(view) {
  const label = view.kind === "build" ? "Build error" : "Runtime error";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(label)} \xB7 kody dev</title>
<style>
	:root { color-scheme: dark; }
	body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; background: #1a1015; color: #f5e9ee; }
	main { max-width: 960px; margin: 0 auto; padding: 32px 24px; }
	.label { display: inline-block; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: #ff8fab; }
	h1 { font-size: 20px; margin: 8px 0 20px; word-break: break-word; }
	pre { margin: 0; padding: 16px; overflow: auto; background: #0e080b; border: 1px solid #3a2530; border-radius: 8px; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; }
	p { color: #bfa9b3; font-size: 13px; }
</style>
</head>
<body>
<main>
<span class="label">${escapeHtml(label)}</span>
<h1>${escapeHtml(view.title)}</h1>${view.request ? `
<p>${escapeHtml(view.request)}</p>` : ""}
<pre>${escapeHtml(view.detail)}</pre>
<p>Served by <code>kody dev</code> only; published apps never see this page.</p>
</main>
</body>
</html>
`;
}
function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// src/dev/live-reload.ts
var liveReloadEventsPath = "/__kody/dev/events";
var liveReloadClientPath = "/__kody/dev/client.js";
var liveReloadScriptTag = `<script type="module" src="${liveReloadClientPath}"></script>`;
var keepAliveMs = 15e3;
function createLiveReloadHub(input) {
  const clients = /* @__PURE__ */ new Set();
  const send2 = (res, event, data) => {
    res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
  };
  const keepAlive = setInterval(() => {
    for (const res of clients) res.write(": keep-alive\n\n");
  }, keepAliveMs);
  keepAlive.unref();
  return {
    handleEvents: (req, res) => {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive"
      });
      res.write("retry: 500\n\n");
      send2(res, "hello", input.state());
      clients.add(res);
      req.on("close", () => clients.delete(res));
    },
    broadcast: (message) => {
      for (const res of clients) send2(res, message.event, message.data);
    },
    clientCount: () => clients.size,
    close: () => {
      clearInterval(keepAlive);
      for (const res of clients) res.end();
      clients.clear();
    }
  };
}
function injectLiveReloadScript(html) {
  if (html.includes(liveReloadClientPath)) return html;
  for (const pattern of [/<\/head\s*>/i, /<\/body\s*>/i]) {
    const match = pattern.exec(html);
    if (match) {
      return `${html.slice(0, match.index)}${liveReloadScriptTag}${html.slice(match.index)}`;
    }
  }
  return `${html}${liveReloadScriptTag}`;
}
function shouldInjectLiveReload(input) {
  if (input.method === "HEAD") return false;
  if (!/\btext\/html\b/i.test(input.accept ?? "")) return false;
  if (input.status === 204 || input.status === 304 || input.status < 200)
    return false;
  const contentType = String(input.headers["content-type"] ?? "");
  if (!/^\s*text\/html\b/i.test(contentType)) return false;
  const encoding = String(input.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  return encoding === "" || encoding === "identity";
}
var liveReloadClientSource = `
const eventsUrl = ${JSON.stringify(liveReloadEventsPath)};
let buildId = null;
let overlay = null;

function hideOverlay() {
	overlay?.remove();
	overlay = null;
}

function showOverlay(view) {
	if (globalThis.__kodyDevErrorPage) return;
	hideOverlay();
	const host = document.createElement('kody-dev-overlay');
	const root = host.attachShadow({ mode: 'open' });
	const label = view.kind === 'build' ? 'Build error' : 'Runtime error';
	// Keep CSS out of the text tree (page-text readers / textContent walkers).
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(\`
	.backdrop { position: fixed; inset: 0; z-index: 2147483647; background: rgba(10, 4, 7, .82); display: flex; align-items: flex-start; justify-content: center; overflow: auto; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; }
	.panel { margin: 48px 16px; max-width: 960px; width: 100%; background: #1a1015; color: #f5e9ee; border: 1px solid #3a2530; border-radius: 10px; padding: 20px 24px; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
	.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
	.label { font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: #ff8fab; }
	button { all: unset; cursor: pointer; color: #bfa9b3; font-size: 20px; line-height: 1; padding: 4px 8px; border-radius: 6px; }
	button:hover, button:focus-visible { background: #2a1a22; color: #fff; }
	h1 { font-size: 18px; margin: 8px 0 4px; word-break: break-word; }
	.request { color: #bfa9b3; font-size: 13px; margin: 0 0 12px; }
	pre { margin: 12px 0 0; padding: 14px; overflow: auto; background: #0e080b; border: 1px solid #3a2530; border-radius: 8px; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; }
	.hint { color: #bfa9b3; font-size: 12px; margin-top: 12px; }
\`);
	root.adoptedStyleSheets = [sheet];
	root.innerHTML = \`
<div class="backdrop" role="alertdialog" aria-modal="true" aria-labelledby="kody-dev-title">
	<div class="panel">
		<div class="top"><span class="label"></span><button type="button" aria-label="Dismiss">\xD7</button></div>
		<h1 id="kody-dev-title"></h1>
		<p class="request"></p>
		<pre></pre>
		<p class="hint">Fix it and save. The page reloads on the next good build. Esc dismisses.</p>
	</div>
</div>\`;
	root.querySelector('.label').textContent = label;
	root.querySelector('h1').textContent = view.title;
	const request = root.querySelector('.request');
	if (view.request) request.textContent = view.request;
	else request.remove();
	root.querySelector('pre').textContent = view.detail;
	root.querySelector('button').addEventListener('click', hideOverlay);
	document.documentElement.appendChild(host);
	overlay = host;
	root.querySelector('button').focus();
}

addEventListener('keydown', (event) => {
	if (event.key === 'Escape') hideOverlay();
});

function connect() {
	const source = new EventSource(eventsUrl);
	source.addEventListener('hello', (event) => {
		const state = JSON.parse(event.data);
		if (buildId !== null && state.buildId !== null && state.buildId !== buildId) {
			location.reload();
			return;
		}
		buildId = state.buildId;
		if (state.error) showOverlay(state.error);
	});
	source.addEventListener('reload', () => location.reload());
	source.addEventListener('build_error', (event) => showOverlay(JSON.parse(event.data)));
	source.addEventListener('runtime_error', (event) => showOverlay(JSON.parse(event.data)));
}

connect();
`.trimStart();

// src/dev/prebuild.ts
import { spawn } from "node:child_process";
var outputTailLines = 20;
var PrebuildError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "PrebuildError";
  }
};
async function runPrebuild(input) {
  if (input.signal?.aborted) {
    throw new PrebuildError("kody.dev.prebuild aborted before start");
  }
  const env = { ...process.env, KODY_DEV: "1" };
  delete env[apiTokenEnvVar];
  const child = spawn("sh", ["-c", input.command], {
    cwd: input.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true
  });
  if (child.pid) input.onSpawn?.(child.pid);
  const tail = [];
  const collect = (stream) => (line) => {
    tail.push(line);
    if (tail.length > outputTailLines) tail.shift();
    input.onLine?.(line, stream);
  };
  forEachLine(child.stdout, collect("stdout"));
  forEachLine(child.stderr, collect("stderr"));
  const killChild = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const pid = child.pid;
    if (pid === void 0) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }
  };
  if (input.signal) {
    if (input.signal.aborted) killChild();
    else input.signal.addEventListener("abort", killChild, { once: true });
  }
  try {
    const result = await new Promise((resolve8, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve8({ code, signal }));
    });
    if (input.signal?.aborted) {
      throw new PrebuildError("kody.dev.prebuild aborted");
    }
    if (result.code === 0) return;
    const how = result.signal ? `signal ${result.signal}` : `exit ${result.code}`;
    throw new PrebuildError(
      [
        `kody.dev.prebuild failed (${how}): ${input.command}`,
        ...tail.map((line) => `  ${line}`)
      ].join("\n")
    );
  } finally {
    input.signal?.removeEventListener("abort", killChild);
    if (child.pid) input.onExit?.(child.pid);
  }
}
function forEachLine(stream, onLine) {
  if (!stream) return;
  let buffered = "";
  stream.on("data", (chunk) => {
    buffered += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) onLine(line);
    }
  });
  stream.on("end", () => {
    if (buffered.length > 0) onLine(buffered);
    buffered = "";
  });
}

// ../../node_modules/.pnpm/@jridgewell+sourcemap-codec@1.6.0/node_modules/@jridgewell/sourcemap-codec/dist/sourcemap-codec.mjs
var comma = ",".charCodeAt(0);
var semicolon = ";".charCodeAt(0);
var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var intToChar = new Uint8Array(64);
var charToInt = new Uint8Array(128);
for (let i = 0; i < chars.length; i++) {
  const c = chars.charCodeAt(i);
  intToChar[i] = c;
  charToInt[c] = i;
}
function decodeInteger(reader) {
  let value = 0;
  let shift = 0;
  let integer = 0;
  do {
    const c = reader.next();
    integer = charToInt[c];
    value |= (integer & 31) << shift;
    shift += 5;
  } while (integer & 32);
  return value;
}
function decodeSign(num) {
  return num & 1 ? -2147483648 | -(num >>> 1) : num >>> 1;
}
function hasMoreVlq(reader, max) {
  if (reader.pos >= max) return false;
  return reader.peek() !== comma;
}
var bufLength = 1024 * 16;
var StringReader = class {
  constructor(buffer) {
    this.pos = 0;
    this.buffer = buffer;
  }
  next() {
    return this.buffer.charCodeAt(this.pos++);
  }
  peek() {
    return this.buffer.charCodeAt(this.pos);
  }
  indexOf(char) {
    const { buffer, pos } = this;
    const idx = buffer.indexOf(char, pos);
    return idx === -1 ? buffer.length : idx;
  }
};
function decode(mappings) {
  const { length } = mappings;
  const reader = new StringReader(mappings);
  const decoded = [];
  let genColumn = 0;
  let sourcesIndex = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let namesIndex = 0;
  do {
    const semi = reader.indexOf(";");
    const line = [];
    let sorted = true;
    let lastCol = 0;
    genColumn = 0;
    while (reader.pos < semi) {
      let seg;
      genColumn += decodeSign(decodeInteger(reader));
      if (genColumn < lastCol) sorted = false;
      lastCol = genColumn;
      if (hasMoreVlq(reader, semi)) {
        sourcesIndex += decodeSign(decodeInteger(reader));
        sourceLine += decodeSign(decodeInteger(reader));
        sourceColumn += decodeSign(decodeInteger(reader));
        if (hasMoreVlq(reader, semi)) {
          namesIndex += decodeSign(decodeInteger(reader));
          seg = [genColumn, sourcesIndex, sourceLine, sourceColumn, namesIndex];
        } else {
          seg = [genColumn, sourcesIndex, sourceLine, sourceColumn];
        }
      } else {
        seg = [genColumn];
      }
      line.push(seg);
      reader.pos++;
    }
    if (!sorted) sort(line);
    decoded.push(line);
    reader.pos = semi + 1;
  } while (reader.pos <= length);
  return decoded;
}
function sort(line) {
  line.sort(sortComparator);
}
function sortComparator(a, b) {
  return a[0] - b[0];
}

// ../../node_modules/.pnpm/@jridgewell+resolve-uri@3.1.2/node_modules/@jridgewell/resolve-uri/dist/resolve-uri.mjs
var schemeRegex = /^[\w+.-]+:\/\//;
var urlRegex = /^([\w+.-]+:)\/\/([^@/#?]*@)?([^:/#?]*)(:\d+)?(\/[^#?]*)?(\?[^#]*)?(#.*)?/;
var fileRegex = /^file:(?:\/\/((?![a-z]:)[^/#?]*)?)?(\/?[^#?]*)(\?[^#]*)?(#.*)?/i;
function isAbsoluteUrl(input) {
  return schemeRegex.test(input);
}
function isSchemeRelativeUrl(input) {
  return input.startsWith("//");
}
function isAbsolutePath(input) {
  return input.startsWith("/");
}
function isFileUrl(input) {
  return input.startsWith("file:");
}
function isRelative(input) {
  return /^[.?#]/.test(input);
}
function parseAbsoluteUrl(input) {
  const match = urlRegex.exec(input);
  return makeUrl(match[1], match[2] || "", match[3], match[4] || "", match[5] || "/", match[6] || "", match[7] || "");
}
function parseFileUrl(input) {
  const match = fileRegex.exec(input);
  const path = match[2];
  return makeUrl("file:", "", match[1] || "", "", isAbsolutePath(path) ? path : "/" + path, match[3] || "", match[4] || "");
}
function makeUrl(scheme, user, host, port, path, query, hash) {
  return {
    scheme,
    user,
    host,
    port,
    path,
    query,
    hash,
    type: 7
  };
}
function parseUrl(input) {
  if (isSchemeRelativeUrl(input)) {
    const url2 = parseAbsoluteUrl("http:" + input);
    url2.scheme = "";
    url2.type = 6;
    return url2;
  }
  if (isAbsolutePath(input)) {
    const url2 = parseAbsoluteUrl("http://foo.com" + input);
    url2.scheme = "";
    url2.host = "";
    url2.type = 5;
    return url2;
  }
  if (isFileUrl(input))
    return parseFileUrl(input);
  if (isAbsoluteUrl(input))
    return parseAbsoluteUrl(input);
  const url = parseAbsoluteUrl("http://foo.com/" + input);
  url.scheme = "";
  url.host = "";
  url.type = input ? input.startsWith("?") ? 3 : input.startsWith("#") ? 2 : 4 : 1;
  return url;
}
function stripPathFilename(path) {
  if (path.endsWith("/.."))
    return path;
  const index = path.lastIndexOf("/");
  return path.slice(0, index + 1);
}
function mergePaths(url, base) {
  normalizePath2(base, base.type);
  if (url.path === "/") {
    url.path = base.path;
  } else {
    url.path = stripPathFilename(base.path) + url.path;
  }
}
function normalizePath2(url, type) {
  const rel = type <= 4;
  const pieces = url.path.split("/");
  let pointer = 1;
  let positive = 0;
  let addTrailingSlash = false;
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i];
    if (!piece) {
      addTrailingSlash = true;
      continue;
    }
    addTrailingSlash = false;
    if (piece === ".")
      continue;
    if (piece === "..") {
      if (positive) {
        addTrailingSlash = true;
        positive--;
        pointer--;
      } else if (rel) {
        pieces[pointer++] = piece;
      }
      continue;
    }
    pieces[pointer++] = piece;
    positive++;
  }
  let path = "";
  for (let i = 1; i < pointer; i++) {
    path += "/" + pieces[i];
  }
  if (!path || addTrailingSlash && !path.endsWith("/..")) {
    path += "/";
  }
  url.path = path;
}
function resolve5(input, base) {
  if (!input && !base)
    return "";
  const url = parseUrl(input);
  let inputType = url.type;
  if (base && inputType !== 7) {
    const baseUrl = parseUrl(base);
    const baseType = baseUrl.type;
    switch (inputType) {
      case 1:
        url.hash = baseUrl.hash;
      // fall through
      case 2:
        url.query = baseUrl.query;
      // fall through
      case 3:
      case 4:
        mergePaths(url, baseUrl);
      // fall through
      case 5:
        url.user = baseUrl.user;
        url.host = baseUrl.host;
        url.port = baseUrl.port;
      // fall through
      case 6:
        url.scheme = baseUrl.scheme;
    }
    if (baseType > inputType)
      inputType = baseType;
  }
  normalizePath2(url, inputType);
  const queryHash = url.query + url.hash;
  switch (inputType) {
    // This is impossible, because of the empty checks at the start of the function.
    // case UrlType.Empty:
    case 2:
    case 3:
      return queryHash;
    case 4: {
      const path = url.path.slice(1);
      if (!path)
        return queryHash || ".";
      if (isRelative(base || input) && !isRelative(path)) {
        return "./" + path + queryHash;
      }
      return path + queryHash;
    }
    case 5:
      return url.path + queryHash;
    default:
      return url.scheme + "//" + url.user + url.host + url.port + url.path + queryHash;
  }
}

// ../../node_modules/.pnpm/@jridgewell+trace-mapping@0.3.31/node_modules/@jridgewell/trace-mapping/dist/trace-mapping.mjs
function stripFilename(path) {
  if (!path) return "";
  const index = path.lastIndexOf("/");
  return path.slice(0, index + 1);
}
function resolver(mapUrl, sourceRoot) {
  const from = stripFilename(mapUrl);
  const prefix = sourceRoot ? sourceRoot + "/" : "";
  return (source) => resolve5(prefix + (source || ""), from);
}
var COLUMN = 0;
var SOURCES_INDEX = 1;
var SOURCE_LINE = 2;
var SOURCE_COLUMN = 3;
var NAMES_INDEX = 4;
function maybeSort(mappings, owned) {
  const unsortedIndex = nextUnsortedSegmentLine(mappings, 0);
  if (unsortedIndex === mappings.length) return mappings;
  if (!owned) mappings = mappings.slice();
  for (let i = unsortedIndex; i < mappings.length; i = nextUnsortedSegmentLine(mappings, i + 1)) {
    mappings[i] = sortSegments(mappings[i], owned);
  }
  return mappings;
}
function nextUnsortedSegmentLine(mappings, start) {
  for (let i = start; i < mappings.length; i++) {
    if (!isSorted(mappings[i])) return i;
  }
  return mappings.length;
}
function isSorted(line) {
  for (let j = 1; j < line.length; j++) {
    if (line[j][COLUMN] < line[j - 1][COLUMN]) {
      return false;
    }
  }
  return true;
}
function sortSegments(line, owned) {
  if (!owned) line = line.slice();
  return line.sort(sortComparator2);
}
function sortComparator2(a, b) {
  return a[COLUMN] - b[COLUMN];
}
var found = false;
function binarySearch(haystack, needle, low, high) {
  while (low <= high) {
    const mid = low + (high - low >> 1);
    const cmp = haystack[mid][COLUMN] - needle;
    if (cmp === 0) {
      found = true;
      return mid;
    }
    if (cmp < 0) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  found = false;
  return low - 1;
}
function upperBound(haystack, needle, index) {
  for (let i = index + 1; i < haystack.length; index = i++) {
    if (haystack[i][COLUMN] !== needle) break;
  }
  return index;
}
function lowerBound(haystack, needle, index) {
  for (let i = index - 1; i >= 0; index = i--) {
    if (haystack[i][COLUMN] !== needle) break;
  }
  return index;
}
function memoizedState() {
  return {
    lastKey: -1,
    lastNeedle: -1,
    lastIndex: -1
  };
}
function memoizedBinarySearch(haystack, needle, state, key) {
  const { lastKey, lastNeedle, lastIndex } = state;
  let low = 0;
  let high = haystack.length - 1;
  if (key === lastKey) {
    if (needle === lastNeedle) {
      found = lastIndex !== -1 && haystack[lastIndex][COLUMN] === needle;
      return lastIndex;
    }
    if (needle >= lastNeedle) {
      low = lastIndex === -1 ? 0 : lastIndex;
    } else {
      high = lastIndex;
    }
  }
  state.lastKey = key;
  state.lastNeedle = needle;
  return state.lastIndex = binarySearch(haystack, needle, low, high);
}
function parse2(map) {
  return typeof map === "string" ? JSON.parse(map) : map;
}
var LINE_GTR_ZERO = "`line` must be greater than 0 (lines start at line 1)";
var COL_GTR_EQ_ZERO = "`column` must be greater than or equal to 0 (columns start at column 0)";
var LEAST_UPPER_BOUND = -1;
var GREATEST_LOWER_BOUND = 1;
var TraceMap = class {
  constructor(map, mapUrl) {
    const isString = typeof map === "string";
    if (!isString && map._decodedMemo) return map;
    const parsed = parse2(map);
    const { version, file, names, sourceRoot, sources, sourcesContent } = parsed;
    this.version = version;
    this.file = file;
    this.names = names || [];
    this.sourceRoot = sourceRoot;
    this.sources = sources;
    this.sourcesContent = sourcesContent;
    this.ignoreList = parsed.ignoreList || parsed.x_google_ignoreList || void 0;
    const resolve8 = resolver(mapUrl, sourceRoot);
    this.resolvedSources = sources.map(resolve8);
    const { mappings } = parsed;
    if (typeof mappings === "string") {
      this._encoded = mappings;
      this._decoded = void 0;
    } else if (Array.isArray(mappings)) {
      this._encoded = void 0;
      this._decoded = maybeSort(mappings, isString);
    } else if (parsed.sections) {
      throw new Error(`TraceMap passed sectioned source map, please use FlattenMap export instead`);
    } else {
      throw new Error(`invalid source map: ${JSON.stringify(parsed)}`);
    }
    this._decodedMemo = memoizedState();
    this._bySources = void 0;
    this._bySourceMemos = void 0;
  }
};
function cast(map) {
  return map;
}
function decodedMappings(map) {
  var _a;
  return (_a = cast(map))._decoded || (_a._decoded = decode(cast(map)._encoded));
}
function originalPositionFor(map, needle) {
  let { line, column, bias } = needle;
  line--;
  if (line < 0) throw new Error(LINE_GTR_ZERO);
  if (column < 0) throw new Error(COL_GTR_EQ_ZERO);
  const decoded = decodedMappings(map);
  if (line >= decoded.length) return OMapping(null, null, null, null);
  const segments = decoded[line];
  const index = traceSegmentInternal(
    segments,
    cast(map)._decodedMemo,
    line,
    column,
    bias || GREATEST_LOWER_BOUND
  );
  if (index === -1) return OMapping(null, null, null, null);
  const segment = segments[index];
  if (segment.length === 1) return OMapping(null, null, null, null);
  const { names, resolvedSources } = map;
  return OMapping(
    resolvedSources[segment[SOURCES_INDEX]],
    segment[SOURCE_LINE] + 1,
    segment[SOURCE_COLUMN],
    segment.length === 5 ? names[segment[NAMES_INDEX]] : null
  );
}
function OMapping(source, line, column, name) {
  return { source, line, column, name };
}
function traceSegmentInternal(segments, memo, line, column, bias) {
  let index = memoizedBinarySearch(segments, column, memo, line);
  if (found) {
    index = (bias === LEAST_UPPER_BOUND ? upperBound : lowerBound)(segments, column, index);
  } else if (bias === LEAST_UPPER_BOUND) index++;
  if (index === -1 || index === segments.length) return -1;
  return index;
}

// src/dev/stack-trace.ts
var internalModules = /* @__PURE__ */ new Set([
  "__kody_local_entry.js",
  "kody:runtime",
  ".__kody_runtime__.js",
  "runtime.js",
  "entry.js"
]);
var framePattern = /^(\s*at\s+)(?:(.*?)\s+\()?([^()\s]+?):(\d+):(\d+)\)?\s*$/;
function createStackMapper(input) {
  let map = null;
  if (input.sourceMap) {
    try {
      map = new TraceMap(input.sourceMap);
    } catch {
      map = null;
    }
  }
  return (stack) => {
    const out = [];
    for (const line of stack.split("\n")) {
      if (!/^\s*at\s/.test(line)) {
        out.push(line);
        continue;
      }
      const match = framePattern.exec(line);
      if (!match) continue;
      const [, lead, fn, file, lineText, colText] = match;
      const module = file.replace(/^file:\/\/\//, "").replace(/^\//, "");
      if (internalModules.has(module)) continue;
      const fnPart = fn ? `${fn} (` : "";
      const close = fn ? ")" : "";
      if (map && module === input.userModule) {
        const original = originalPositionFor(map, {
          line: Number(lineText),
          column: Number(colText) - 1
        });
        if (original.source && original.line !== null) {
          const name = fn ?? original.name;
          out.push(
            `${lead}${name ? `${name} (` : ""}${original.source}:${original.line}:${(original.column ?? 0) + 1}${name ? ")" : ""}`
          );
          continue;
        }
      }
      out.push(`${lead}${fnPart}${file}:${lineText}:${colText}${close}`);
    }
    return out.join("\n");
  };
}

// src/package-app-dev.ts
var defaultDebounceMs = 30;
var prebuildSettleMs = 150;
var failedPrebuildAbsorbMs = 1500;
var rebuildGateMs = 1e4;
var drainTimeoutMs = 1e4;
var maxServerErrors = 100;
async function startPackageAppDev(options) {
  if (!options.manifest.app?.entry) {
    throw new Error(
      'This package has no kody.app.entry. Add `"kody": { "app": { "entry": "./app/router.ts" } }` or use `kody dev job|webhook|emit|check`.'
    );
  }
  assertTokenSafeApiUrl(options.apiUrl);
  const host = options.host ?? defaultDevHost;
  const appBasePath = resolveDevAppBasePath(options);
  const appOriginAt = (port) => devPackageAppOrigin({
    username: options.localKody?.username ?? localUsernameFor(options.manifest),
    kodyId: options.manifest.kodyId,
    port,
    appBasePath
  });
  if (options.localKody && !appOriginAt(1)) {
    throw new Error(
      `${options.manifest.name} cannot be served on its own host: "${options.manifest.kodyId}" and its scope do not form a valid {name}--{scope} host label (lowercase letters, digits and single hyphens, at most 63 characters together).`
    );
  }
  const root = options.manifest.root;
  const runSecret = randomBytes(32).toString("hex");
  const serverErrors = [];
  let serverErrorSeq = 0;
  const emit = (event) => {
    const message = devEventServerError(event);
    if (message !== null) {
      serverErrors.push({
        seq: ++serverErrorSeq,
        message,
        at: (/* @__PURE__ */ new Date()).toISOString()
      });
      if (serverErrors.length > maxServerErrors) serverErrors.shift();
    }
    options.onEvent?.(event);
  };
  const liveReload = options.liveReload ?? options.watch !== false;
  const errorPageTail = liveReload ? `<script>globalThis.__kodyDevErrorPage = true</script>${liveReloadScriptTag}` : "";
  void sweepStaleDevDirs().catch(() => {
  });
  const workDir = await mkdtemp(join5(tmpdir(), devWorkDirPrefix));
  const reaper = await startProcessReaper({ workDir });
  const workerdPath = options.localKody ? "" : options.workerdPath ?? await ensureWorkerdBinary({
    onDownload: (url) => options.onStatus?.(`Downloading workerd from ${url}\u2026`)
  });
  const client = {
    apiUrl: options.apiUrl,
    token: options.token,
    fetchFn: options.fetchFn,
    ...options.org ? { org: options.org } : {}
  };
  const generations = /* @__PURE__ */ new Set();
  let active;
  let buildFailure = null;
  let generationCounter = 0;
  let requestCounter = 0;
  let closed = false;
  let buildLoop = null;
  let rebuildAgain = false;
  const changedFiles = /* @__PURE__ */ new Set();
  let debouncePending = false;
  let debounceFlush = null;
  let resolveDebounceFlush = null;
  let debounceTimer;
  const liveReloadHub = createLiveReloadHub({
    state: () => ({
      buildId: active?.id ?? null,
      error: buildFailure ? buildErrorView(buildFailure) : null
    })
  });
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  let lastRebuild = null;
  let lastRuntimeError = null;
  let buildFailureAt = startedAt;
  let markStarted = () => {
  };
  const started = new Promise((resolve8) => {
    markStarted = resolve8;
  });
  const killAllSync = () => {
    for (const generation of generations) {
      if (generation.upstream) continue;
      try {
        process.kill(generation.workerd.pid, "SIGKILL");
      } catch {
      }
    }
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
    }
  };
  process.once("exit", killAllSync);
  const proxy = createServer((req, res) => {
    void handleRequest(req, res);
  });
  try {
    await listenDevServer(proxy, {
      host,
      port: options.port ?? options.defaultPort ?? 0,
      explicit: options.port !== void 0
    });
  } catch (error) {
    process.off("exit", killAllSync);
    reaper.close();
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
  const address = proxy.address();
  const appOrigin = appOriginAt(address.port);
  const listenPlan = planDevListen({
    bindHost: host,
    port: address.port,
    appOrigin
  });
  const { hostedUrl, localUrl, networkUrls } = listenPlan;
  const allowedHostFor = (req) => resolveAllowedDevHost({
    incomingHost: req.headers.host,
    trustedHost: trustedDevHostFromHostedUrl(hostedUrl),
    aliases: [
      ...options.hostAliases ?? [],
      ...listenPlan.extraAllowedHosts(),
      ...appOrigin ? [new URL(appOrigin).host] : []
    ]
  });
  const presentAs = (req, publicHost, viaLocalKody) => {
    const host2 = appOrigin && (viaLocalKody || hostedUrl === appOrigin) ? new URL(appOrigin).host : publicHost;
    const origin = req.headers.origin === `http://${publicHost}` ? `http://${host2}` : req.headers.origin;
    return { host: host2, origin };
  };
  let appSession = null;
  const localKodyTarget = async (upstream, req) => {
    const incomingUrl = new URL(req.url ?? "/", hostedUrl);
    const forwardUrl = new URL(
      buildTrustedDevForwardUrl({
        baseUrl: upstream.origin,
        restPath: incomingUrl.pathname,
        search: incomingUrl.search
      })
    );
    if (isAnonymousDevVisitor(req.headers)) {
      return { forwardUrl, cookie: void 0 };
    }
    appSession ??= upstream.appSessionCookie({ rootMounted: !appBasePath });
    const session = await appSession.catch((error) => {
      appSession = null;
      throw error;
    });
    return {
      forwardUrl,
      cookie: [req.headers.cookie, session].filter(Boolean).join("; ")
    };
  };
  const setHeader = (headers, name, value) => {
    if (value === void 0) delete headers[name];
    else headers[name] = value;
  };
  proxy.on("upgrade", (req, socket, head) => {
    void (async () => {
      const upstream = active?.upstream;
      const publicHost = allowedHostFor(req);
      if (!upstream || !publicHost) {
        socket.destroy();
        return;
      }
      const { forwardUrl, cookie } = await localKodyTarget(upstream, req);
      const presented = presentAs(req, publicHost, true);
      const headers = { ...req.headers };
      delete headers[devVisitorHeader];
      setHeader(headers, "host", presented.host);
      setHeader(headers, "origin", presented.origin);
      setHeader(headers, "cookie", cookie);
      const upstreamReq = httpRequest(forwardUrl, {
        method: req.method,
        headers
      });
      proxyUpgrade(upstreamReq, socket, head);
    })().catch(() => socket.destroy());
  });
  try {
    await options.onListening?.({
      port: address.port,
      hostedUrl,
      localUrl,
      appBasePath
    });
  } catch (error) {
    process.off("exit", killAllSync);
    reaper.close();
    proxy.closeAllConnections();
    await new Promise((resolve8) => {
      proxy.close(() => resolve8());
    });
    await rm(workDir, { recursive: true, force: true, maxRetries: 10 });
    throw error;
  }
  const contextFor = (client2) => buildLocalPackageContext({
    kodyId: options.manifest.kodyId,
    packageId: `local:${options.manifest.kodyId}`,
    hostedUrl,
    appBasePath,
    clientModuleUrl: client2 ? clientModuleUrlFor(client2) : null
  });
  const clientModuleUrlFor = (client2) => `${hostedUrl}${appBasePath}/_assets/${client2.name}`;
  const mockFetchGateway = await resolveMockFetchGateway({
    target: options.target,
    packageRoot: root,
    passthroughHosts: options.passthroughHosts,
    allowPrivateNetwork: options.allowPrivateNetwork,
    onStatus: options.onStatus
  });
  const bridge = await startLocalRuntimeBridge({
    runSecret,
    forwardCall: async (call, signal) => {
      const mocked = tryHandleMockGatewayFetchCall({
        gateway: mockFetchGateway,
        path: call.path,
        args: call.args,
        signal
      });
      if (mocked) return await mocked;
      assertLocalPackageScopedSecretWriteAllowed(call.path, call.args);
      return await callCapabilityProxy({
        ...client,
        ...call,
        signal
      });
    },
    forwardGatewayFetchStream: async ({ request, response, signal }) => {
      await forwardLocalGatewayFetchStream({
        request,
        response,
        signal,
        client,
        ...mockFetchGateway ? { mockFetchGateway } : {}
      });
    }
  });
  const app = options.manifest.app;
  const entryPath = resolvePackagePath(options.manifest, app.entry);
  const bundler = createDevBundler({ entryPath, root });
  const clientBundler = app.client ? createDevClientBundler({
    entryPath: resolvePackagePath(options.manifest, app.client),
    root,
    externals: app.clientExternals
  }) : null;
  const assetsDir = app.assets ? resolve6(root, app.assets) : null;
  const prebuild = options.manifest.dev?.prebuild;
  let prebuildRunning = false;
  let prebuildSettledAt = 0;
  let ignoreWatcherUntil = 0;
  let currentBuildFiles = [];
  let failedPrebuildTrigger = null;
  let prebuildAbort;
  const workerdEnv = {
    ...process.env,
    [runSecretEnvVar]: runSecret
  };
  delete workerdEnv[apiTokenEnvVar];
  function requestBuild(paths) {
    if (closed) return Promise.resolve();
    for (const path of paths) changedFiles.add(path);
    if (buildLoop) {
      rebuildAgain = true;
      return buildLoop;
    }
    buildLoop = (async () => {
      do {
        rebuildAgain = false;
        const files = [...changedFiles];
        changedFiles.clear();
        await buildOnce(files);
      } while (rebuildAgain && !closed);
    })().finally(() => {
      buildLoop = null;
    });
    return buildLoop;
  }
  async function buildOnce(files) {
    const started2 = performance.now();
    currentBuildFiles = files;
    emit({
      type: "rebuild_start",
      files: files.map((file) => relative4(root, file) || file)
    });
    const assetsChanged = assetsDir !== null && files.some(
      (file) => file === assetsDir || file.startsWith(`${assetsDir}${sep3}`)
    );
    try {
      if (prebuild) {
        await runPrebuildStep(prebuild);
      }
      const [bundle, client2] = await Promise.all([
        bundler.build(),
        clientBundler ? clientBundler.build() : Promise.resolve(null)
      ]);
      const depFiles = options.localKody?.watchPaths() ?? [];
      const trackInputs = async () => {
        const midBuildEdits = await watcher?.track(
          [
            ...bundle.inputs,
            ...client2?.inputs ?? [],
            options.manifest.packageJsonPath
          ],
          {
            ignoreChanges: files,
            external: options.localKody?.watchPaths()
          }
        ) ?? [];
        if (midBuildEdits.length > 0) {
          for (const path of midBuildEdits) changedFiles.add(path);
          rebuildAgain = true;
        }
      };
      await trackInputs();
      const depChanged = options.localKody !== void 0 && files.some(
        (file) => depFiles.includes(file) || file === options.manifest.packageJsonPath
      );
      if (active && !buildFailure && !depChanged && bundle.code === active.code && client2?.name === active.client?.name) {
        lastRebuild = { ms: elapsed(started2), at: (/* @__PURE__ */ new Date()).toISOString() };
        emit({
          type: "rebuild_ok",
          ms: lastRebuild.ms,
          buildId: active.id,
          restarted: false
        });
        if (assetsChanged || prebuild) {
          liveReloadHub.broadcast({
            event: "reload",
            data: { buildId: active.id }
          });
        }
        return;
      }
      let generation;
      try {
        generation = await startGeneration(bundle, client2);
      } finally {
        if (options.localKody) await trackInputs();
      }
      if (closed) {
        await stopGeneration(generation);
        return;
      }
      const previous = active;
      active = generation;
      buildFailure = null;
      if (previous) retireGeneration(previous);
      lastRuntimeError = null;
      lastRebuild = { ms: elapsed(started2), at: (/* @__PURE__ */ new Date()).toISOString() };
      emit({
        type: "rebuild_ok",
        ms: lastRebuild.ms,
        buildId: generation.id,
        restarted: true
      });
      liveReloadHub.broadcast({
        event: "reload",
        data: { buildId: generation.id }
      });
    } catch (error) {
      buildFailure = toBuildFailure(error);
      buildFailureAt = (/* @__PURE__ */ new Date()).toISOString();
      const [first] = buildFailure.diagnostics;
      emit({
        type: "build_error",
        ms: elapsed(started2),
        message: buildFailure.message,
        file: first?.file ?? null,
        line: first?.line ?? null,
        col: first?.col ?? null,
        diagnostics: buildFailure.diagnostics
      });
      liveReloadHub.broadcast({
        event: "build_error",
        data: buildErrorView(buildFailure)
      });
    }
  }
  let clearWatcherPending = null;
  function isFailedPrebuildEcho(path) {
    const trigger = failedPrebuildTrigger;
    if (!trigger) return false;
    try {
      const info = lstatSync(path);
      if (info.isSymbolicLink()) {
        const target = statSync(path);
        return info.ctimeMs < trigger.startedAtMs && info.mtimeMs < trigger.startedAtMs && target.ctimeMs < trigger.startedAtMs && target.mtimeMs < trigger.startedAtMs;
      }
      return info.mtimeMs < trigger.startedAtMs && (trigger.paths.has(path) || info.ctimeMs < trigger.startedAtMs);
    } catch {
      return false;
    }
  }
  async function runPrebuildStep(command) {
    const startedAtMs = Date.now();
    failedPrebuildTrigger = null;
    prebuildRunning = true;
    prebuildAbort = new AbortController();
    let failed = false;
    try {
      await runPrebuild({
        command,
        cwd: root,
        signal: prebuildAbort.signal,
        onSpawn: (pid) => reaper.trackGroup(pid),
        onExit: (pid) => reaper.untrackGroup(pid),
        onLine: (line, stream) => emit({
          type: "log",
          source: "prebuild",
          level: stream === "stderr" ? "warn" : "log",
          message: redact(line),
          request: null
        })
      });
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      prebuildAbort = void 0;
      prebuildRunning = false;
      prebuildSettledAt = performance.now();
      await watcher?.rebaseline();
      if (failed) {
        changedFiles.clear();
        rebuildAgain = false;
        clearWatcherPending?.();
        ignoreWatcherUntil = performance.now() + failedPrebuildAbsorbMs;
        failedPrebuildTrigger = {
          startedAtMs,
          paths: new Set(currentBuildFiles)
        };
      }
    }
  }
  async function startGeneration(bundle, client2) {
    const id = ++generationCounter;
    const dir = join5(workDir, `g${id}`);
    if (options.localKody) {
      await options.localKody.sync();
      const generation2 = {
        id,
        dir,
        workerd: {
          pid: 0,
          port: Number(new URL(options.localKody.origin).port),
          exited: new Promise(() => {
          }),
          kill: async () => {
          }
        },
        upstream: options.localKody,
        code: bundle.code,
        client: client2,
        mapStack: createStackMapper({
          sourceMap: bundle.sourceMap,
          userModule: localWorkerModuleNames.user
        }),
        inflight: 0,
        retired: false,
        stopped: false
      };
      generations.add(generation2);
      return generation2;
    }
    await writeWorkerFiles({
      workDir: dir,
      code: bundle.code,
      wasmModules: bundle.wasmModules,
      packageContext: contextFor(client2),
      packageRoot: root,
      mockStorage: options.target === "mock",
      bridgePort: bridge.port,
      allowPrivateNetwork: options.allowPrivateNetwork,
      apiUrl: options.apiUrl,
      token: options.token,
      org: options.org,
      fetchFn: options.fetchFn,
      depResolve: options.depResolve,
      mockFetchGateway,
      onStatus: options.onStatus
    });
    let trackedPid;
    let workerd;
    try {
      workerd = await startWorkerd({
        workerdPath,
        configPath: join5(dir, "config.capnp"),
        cwd: dir,
        env: workerdEnv,
        onSpawn: (pid) => {
          trackedPid = pid;
          reaper.track(pid);
        },
        onStdoutLine: (line) => emit(parseWorkerdStdoutLine(line)),
        onStderrLine: (line) => {
          const cleaned = cleanWorkerdStderrLine(line);
          if (cleaned === null) return;
          emit({
            type: "log",
            source: "workerd",
            level: "error",
            message: redact(cleaned),
            request: null
          });
        }
      });
    } catch (error) {
      if (trackedPid !== void 0) reaper.untrack(trackedPid);
      await rm(dir, { recursive: true, force: true }).catch(() => {
      });
      throw error;
    }
    const generation = {
      id,
      dir,
      workerd,
      code: bundle.code,
      client: client2,
      mapStack: createStackMapper({
        sourceMap: bundle.sourceMap,
        userModule: localWorkerModuleNames.user
      }),
      inflight: 0,
      retired: false,
      stopped: false
    };
    generations.add(generation);
    void workerd.exited.then((detail) => {
      reaper.untrack(workerd.pid);
      if (closed || generation.retired || active !== generation) return;
      active = void 0;
      buildFailure = {
        message: `workerd stopped unexpectedly (${detail}). Save a file to restart it.`,
        diagnostics: []
      };
      options.onError?.(buildFailure.message);
    });
    return generation;
  }
  function retireGeneration(generation) {
    generation.retired = true;
    if (generation.inflight === 0) {
      void stopGeneration(generation);
      return;
    }
    setTimeout(() => void stopGeneration(generation), drainTimeoutMs).unref();
  }
  async function stopGeneration(generation) {
    if (generation.stopped) return;
    generation.stopped = true;
    generation.retired = true;
    if (!generation.upstream) {
      await generation.workerd.kill();
      reaper.untrack(generation.workerd.pid);
    }
    generations.delete(generation);
    await rm(generation.dir, { recursive: true, force: true });
  }
  async function waitForBuild() {
    const flush = debounceFlush;
    if (flush) await flush;
    const pending = buildLoop ?? (active || buildFailure ? null : started);
    if (!pending) return;
    await Promise.race([
      pending.catch(() => {
      }),
      new Promise(
        (resolve8) => setTimeout(resolve8, rebuildGateMs).unref()
      )
    ]);
  }
  function status() {
    const [first] = buildFailure?.diagnostics ?? [];
    return {
      ok: buildFailure === null && active !== void 0,
      state: buildLoop || debouncePending ? "building" : buildFailure ? "build_error" : active ? "ready" : "starting",
      buildId: active?.id ?? null,
      url: `${hostedUrl}${appBasePath || "/"}`,
      port: address.port,
      basePath: appBasePath,
      target: options.target,
      package: {
        name: options.manifest.name,
        kodyId: options.manifest.kodyId,
        root
      },
      pid: process.pid,
      startedAt,
      lastRebuild,
      lastError: buildFailure ? {
        kind: "build",
        message: buildFailure.message,
        file: first?.file ?? null,
        line: first?.line ?? null,
        col: first?.col ?? null,
        at: buildFailureAt
      } : lastRuntimeError,
      serverErrors: [...serverErrors]
    };
  }
  function handleDevRoute(req, res) {
    const pathname = stripMount(
      new URL(req.url ?? "/", hostedUrl).pathname,
      appBasePath
    );
    if (pathname === devStatusPath) {
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      });
      res.end(`${JSON.stringify(status(), null, 2)}
`);
      return true;
    }
    if (pathname === devCallPath) {
      const send2 = (code, body) => {
        res.writeHead(code, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        });
        res.end(`${JSON.stringify(body, null, 2)}
`);
      };
      const localKody = options.localKody;
      if (!localKody || req.method !== "POST") {
        send2(localKody ? 405 : 404, {
          error: localKody ? "POST {operation, input}." : "This kody dev server is not running local Kody."
        });
        return true;
      }
      void readDevCallBody(req).then(async ({ operation, input }) => {
        if (operation === "sync") {
          await localKody.sync();
          send2(200, { result: null });
          return;
        }
        if (!devCallOperations.has(operation)) {
          send2(400, {
            error: `Unsupported operation ${JSON.stringify(operation)}.`
          });
          return;
        }
        await waitForBuild();
        send2(200, {
          result: await callLocalDevOperation(localKody, operation, input)
        });
      }).catch(
        (error) => send2(502, {
          error: error instanceof Error ? error.message : String(error)
        })
      );
      return true;
    }
    if (pathname === devOutboxPath) {
      const send2 = (code, body) => {
        res.writeHead(code, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        });
        res.end(`${JSON.stringify(body, null, 2)}
`);
      };
      if (!options.localKody) {
        send2(200, { count: 0, messages: [] });
        return true;
      }
      options.localKody.listOutbox().then(
        (outbox) => send2(200, outbox),
        (error) => send2(502, {
          error: error instanceof Error ? error.message : String(error)
        })
      );
      return true;
    }
    if (!liveReload) return false;
    if (pathname === liveReloadEventsPath) {
      liveReloadHub.handleEvents(req, res);
      return true;
    }
    if (pathname === liveReloadClientPath) {
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store"
      });
      res.end(liveReloadClientSource);
      return true;
    }
    return false;
  }
  async function handleRequest(req, res) {
    try {
      const publicHost = allowedHostFor(req);
      if (!publicHost) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end(
          `Unrecognized Host ${JSON.stringify(req.headers.host ?? "")}. Open the URL kody dev printed (${hostedUrl}).
`
        );
        return;
      }
      if (handleDevRoute(req, res)) return;
      await waitForBuild();
      const assetPath = parseDevAssetPath(
        stripMount(new URL(req.url ?? "/", hostedUrl).pathname, appBasePath)
      );
      if (assetPath !== null && !(options.localKody && clientBundler && isPackageContextAssetPath(assetPath))) {
        const client2 = active?.client ?? null;
        await serveDevAsset({
          req,
          res,
          relativePath: assetPath,
          assetsDir,
          client: client2,
          clientModuleUrl: client2 ? clientModuleUrlFor(client2) : null,
          appBasePath
        });
        return;
      }
      if (buildFailure) {
        sendDevError(req, res, 500, buildErrorView(buildFailure), {
          htmlTail: errorPageTail
        });
        return;
      }
      const generation = active;
      if (!generation) {
        res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
        res.end(
          closed ? "kody dev is shutting down.\n" : "kody dev is still starting.\n"
        );
        return;
      }
      generation.inflight += 1;
      try {
        await forwardRequest(generation, req, res, publicHost);
      } finally {
        generation.inflight -= 1;
        if (generation.retired && generation.inflight === 0) {
          void stopGeneration(generation);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.onError?.(`Dev proxy error: ${message}`);
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end(`Dev proxy error: ${message}
`);
      } else if (!res.writableEnded) {
        res.destroy();
      }
    }
  }
  async function forwardRequest(generation, req, res, publicHost) {
    const upstream = generation.upstream;
    const presented = presentAs(req, publicHost, Boolean(upstream));
    const trustedHost = presented.host;
    const incomingUrl = new URL(req.url ?? "/", hostedUrl);
    const restPath = stripMount(incomingUrl.pathname, appBasePath);
    const publicUrl = buildTrustedDevPublicUrl({
      hostedUrl: `http://${trustedHost}`,
      restPath,
      search: incomingUrl.search
    });
    const localKody = upstream ? await localKodyTarget(upstream, req) : null;
    const forwardUrl = localKody?.forwardUrl ?? new URL(
      buildTrustedDevForwardUrl({
        baseUrl: `http://127.0.0.1:${generation.workerd.port}`,
        restPath,
        search: incomingUrl.search
      })
    );
    const tag = {
      id: String(++requestCounter),
      method: req.method ?? "GET",
      path: restPath + incomingUrl.search
    };
    const headers = buildDevProxyUpstreamHeaders({
      incoming: req.headers,
      trustedHost,
      publicUrl,
      runSecret,
      requestId: tag.id
    });
    setHeader(headers, "origin", presented.origin);
    if (localKody) {
      setHeader(headers, "cookie", localKody.cookie);
      delete headers[devVisitorHeader];
    }
    const startedAt2 = performance.now();
    const cpuLimitMs = options.cpuLimitMs ?? defaultDevCpuLimitMs;
    const warnIfOverCpuLimit = () => {
      const ms = Math.round(performance.now() - startedAt2);
      if (cpuLimitMs <= 0 || ms <= cpuLimitMs) return;
      emit({
        type: "log",
        source: "app",
        level: "warn",
        message: `took ${ms}ms, over the ${cpuLimitMs}ms CPU limit (simulated from wall time; Cloudflare may stop this request)`,
        request: tag
      });
    };
    return new Promise((resolve8, reject) => {
      const upstream2 = httpRequest(
        forwardUrl,
        { method: req.method, headers },
        (upstreamRes) => {
          if (upstreamRes.headers["x-kody-handoff"]) appSession = null;
          if (upstreamRes.headers[kodyDevErrorHeader]) {
            void readStream(upstreamRes).then((raw) => {
              respondWithRuntimeError(generation, req, res, tag, raw);
              resolve8();
            }).catch(reject);
            return;
          }
          const status2 = upstreamRes.statusCode ?? 502;
          if (status2 >= 500) {
            emit({
              type: "log",
              source: "app",
              level: "warn",
              message: `responded HTTP ${status2}`,
              request: tag
            });
          }
          if (liveReload && shouldInjectLiveReload({
            method: req.method,
            accept: req.headers.accept,
            status: status2,
            headers: upstreamRes.headers
          })) {
            void readStream(upstreamRes).then((html) => {
              const body = Buffer.from(injectLiveReloadScript(html), "utf8");
              const headers2 = { ...upstreamRes.headers };
              delete headers2["transfer-encoding"];
              headers2["content-length"] = String(body.length);
              res.writeHead(status2, headers2);
              res.end(body);
              resolve8();
            }).catch(reject);
            return;
          }
          res.writeHead(status2, upstreamRes.headers);
          upstreamRes.pipe(res);
          upstreamRes.on("end", () => {
            warnIfOverCpuLimit();
            resolve8();
          });
          upstreamRes.on("error", reject);
        }
      );
      upstream2.on("error", reject);
      res.on("close", () => {
        if (!res.writableFinished) upstream2.destroy();
        resolve8();
      });
      req.pipe(upstream2);
    });
  }
  function respondWithRuntimeError(generation, req, res, tag, raw) {
    let message = "Uncaught error";
    let stack = "";
    try {
      const parsed = JSON.parse(raw);
      message = `${parsed.name ?? "Error"}: ${parsed.message ?? ""}`;
      stack = parsed.stack || message;
    } catch {
      stack = raw;
    }
    const mapped = redact(generation.mapStack(stack));
    const fix = runtimeErrorFix(message);
    lastRuntimeError = {
      kind: "runtime",
      message: redact(message),
      stack: mapped,
      request: tag,
      ...fix ? { fix } : {},
      at: (/* @__PURE__ */ new Date()).toISOString()
    };
    emit({
      type: "runtime_error",
      message: redact(message),
      stack: mapped,
      request: tag,
      ...fix ? { fix } : {}
    });
    const view = {
      kind: "runtime",
      title: redact(message),
      detail: fix ? `${mapped}

fix: ${fix}` : mapped,
      request: `${tag.method} ${tag.path}`
    };
    liveReloadHub.broadcast({ event: "runtime_error", data: view });
    sendDevError(req, res, 500, view, { htmlTail: errorPageTail });
  }
  const watcher = options.watch === false ? null : (() => {
    const pending = /* @__PURE__ */ new Set();
    clearWatcherPending = () => {
      pending.clear();
      clearTimeout(debounceTimer);
      debouncePending = false;
      const resolve8 = resolveDebounceFlush;
      resolveDebounceFlush = null;
      debounceFlush = null;
      resolve8?.();
    };
    return createDevWatcher({
      root,
      ignore: options.manifest.dev?.ignore,
      onChange: (path, source) => {
        if (closed) return;
        const now = performance.now();
        if (prebuildRunning || now - prebuildSettledAt < prebuildSettleMs) {
          return;
        }
        if (now < ignoreWatcherUntil) {
          return false;
        }
        if (source === "watch" && isFailedPrebuildEcho(path)) return;
        if (buildLoop) {
          changedFiles.add(path);
          rebuildAgain = true;
          return;
        }
        pending.add(path);
        debouncePending = true;
        if (!debounceFlush) {
          debounceFlush = new Promise((resolve8) => {
            resolveDebounceFlush = resolve8;
          });
        }
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          const paths = [...pending];
          pending.clear();
          debouncePending = false;
          const build = requestBuild(paths);
          const resolve8 = resolveDebounceFlush;
          resolveDebounceFlush = null;
          debounceFlush = null;
          resolve8?.();
          void build;
        }, options.debounceMs ?? defaultDebounceMs);
      }
    });
  })();
  const close = async () => {
    if (closed) return;
    closed = true;
    process.off("exit", killAllSync);
    clearTimeout(debounceTimer);
    debouncePending = false;
    const resolve8 = resolveDebounceFlush;
    resolveDebounceFlush = null;
    debounceFlush = null;
    resolve8?.();
    prebuildAbort?.abort();
    await watcher?.close();
    await buildLoop?.catch(() => {
    });
    await bundler.dispose();
    await clientBundler?.dispose();
    await Promise.all(
      [...generations].map((generation) => stopGeneration(generation))
    );
    reaper.close();
    await bridge.close();
    liveReloadHub.close();
    proxy.closeAllConnections();
    await new Promise((resolve9) => {
      proxy.close(() => resolve9());
    });
    await rm(workDir, { recursive: true, force: true, maxRetries: 10 });
  };
  try {
    await Promise.all([requestBuild([]), watcher?.ready]);
  } catch (error) {
    await close();
    throw error;
  } finally {
    markStarted();
  }
  if (options.watch === false && buildFailure) {
    const message = buildFailure.message;
    await close();
    throw new Error(message);
  }
  if (active)
    options.onStatus?.(`App ready at ${hostedUrl}${appBasePath || "/"}`);
  const fetchPath = async (path, init2 = {}) => {
    const url = new URL(joinUrlPath(appBasePath, path), localUrl);
    const response = await fetch(url, {
      method: init2.method ?? "GET",
      headers: init2.headers,
      body: init2.body
    });
    const body = await response.text();
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return { status: response.status, headers, body };
  };
  return {
    url: hostedUrl,
    port: address.port,
    hostedUrl,
    localUrl,
    networkUrls,
    appBasePath,
    get packageContext() {
      return contextFor(active?.client ?? null);
    },
    fetchPath,
    status,
    emit,
    close
  };
}
function elapsed(started) {
  return Math.round(performance.now() - started);
}
function toBuildFailure(error) {
  if (error instanceof BundleError) {
    return { message: error.message, diagnostics: error.diagnostics };
  }
  return {
    message: redact(error instanceof Error ? error.message : String(error)),
    diagnostics: []
  };
}
function buildErrorView(failure) {
  const [first] = failure.diagnostics;
  return {
    kind: "build",
    title: first ? `${first.file ?? "bundle"}${first.line !== null ? `:${first.line}:${first.col}` : ""} ${first.message}` : failure.message.split("\n")[0] ?? "Build failed",
    detail: failure.diagnostics.length > 0 ? failure.diagnostics.map(formatBundleDiagnostic).join("\n\n") : failure.message
  };
}
async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function writeWorkerFiles(input) {
  await mkdir(input.workDir, { recursive: true });
  const packageGraph = await resolveLocalPackageGraph({
    code: input.code,
    apiUrl: input.apiUrl,
    token: input.token,
    ...input.org ? { org: input.org } : {},
    fetchFn: input.fetchFn,
    ...input.depResolve ? { depResolve: input.depResolve } : {},
    ...input.packageRoot ? { packageRoot: input.packageRoot } : {},
    onStatus: input.onStatus
  });
  const boundPackage = await resolveLocalPackageBinding({
    graph: packageGraph,
    kodyId: input.packageContext.kodyId,
    packageRoot: input.packageRoot,
    apiUrl: input.apiUrl,
    token: input.token,
    ...input.org ? { org: input.org } : {},
    ...input.depResolve ? {
      listClient: {
        apiUrl: input.depResolve.apiUrl,
        token: input.depResolve.token,
        ...input.depResolve.org ? { org: input.depResolve.org } : {},
        fetchFn: input.depResolve.fetchFn ?? input.fetchFn
      }
    } : {
      listClient: {
        apiUrl: input.apiUrl,
        token: input.token,
        ...input.org ? { org: input.org } : {},
        fetchFn: input.fetchFn
      }
    }
  });
  const packageContext = boundPackage ? { ...input.packageContext, packageId: boundPackage.packageId } : input.packageContext;
  const files = { entry: "entry.js", user: "main.js", runtime: "runtime.js" };
  let packageModules = await writePackageModuleFiles(
    input.workDir,
    {
      ...packageGraph,
      modules: [
        ...packageGraph.modules,
        ...bundledWasmPackageModules(files.user, input.wasmModules)
      ]
    },
    writeFile,
    join5
  );
  let gatewayFetchShimModules = packageGraph.modules.map((module) => module.name).filter((name) => name === localExecuteGatewayFetchShimModuleName);
  if (input.mockFetchGateway) {
    const installed = await installMockFetchShimModules({
      workDir: input.workDir,
      packageModules
    });
    packageModules = installed.packageModules;
    gatewayFetchShimModules = installed.sideEffectModules;
  }
  await writeFile(
    join5(input.workDir, files.entry),
    createPackageAppEntrySource({ sideEffectModules: gatewayFetchShimModules })
  );
  await writeFile(join5(input.workDir, files.user), input.code);
  await writeFile(
    join5(input.workDir, files.runtime),
    createPackageLocalRuntimeModuleSource({
      packageContext,
      mockStorage: input.mockStorage,
      ...boundPackage?.packageBinding ? { packageBinding: boundPackage.packageBinding } : {}
    })
  );
  await writeFile(
    join5(input.workDir, localWorkerModuleNames.runtimeFlatAlias),
    createRuntimeFlatAliasSource()
  );
  await writeFile(
    join5(input.workDir, "config.capnp"),
    createWorkerdConfig({
      bridgePort: input.bridgePort,
      files,
      packageModules,
      allowPrivateNetwork: input.allowPrivateNetwork
    })
  );
}
function normalizeBasePath(value) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}
function resolveDevAppBasePath(options) {
  const requested = normalizeBasePath(options.appBasePath ?? "");
  const oldPath = `/${options.manifest.kodyId}`;
  if (options.localKody && requested && options.localKody.username === options.manifest.kodyId) {
    throw new Error(
      `--app-base-path does not apply to ${options.manifest.name}: a profile package is only served at the root of its owner's host. Drop --app-base-path.`
    );
  }
  if (options.localKody && requested && requested !== oldPath) {
    throw new Error(
      `--app-base-path ${requested} is not an address local Kody serves. Drop --app-base-path to serve the app at the root of its own host, or pass ${oldPath} for the old path address.`
    );
  }
  return requested;
}
function stripMount(pathname, appBasePath) {
  if (!appBasePath) return pathname || "/";
  if (pathname === appBasePath) return "/";
  if (pathname.startsWith(`${appBasePath}/`)) {
    return pathname.slice(appBasePath.length) || "/";
  }
  return pathname || "/";
}
function joinUrlPath(base, path) {
  const rest = path.startsWith("/") ? path : `/${path}`;
  if (!base) return rest;
  return `${base}${rest === "/" ? "" : rest}` || base;
}
var defaultDevCpuLimitMs = 3e4;
var devVisitorHeader = "x-kody-dev-visitor";
function isAnonymousDevVisitor(headers) {
  return String(headers[devVisitorHeader] ?? "").trim() === "anonymous";
}
function proxyUpgrade(upstreamReq, socket, head) {
  upstreamReq.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
    const lines = [
      `HTTP/1.1 101 ${upstreamRes.statusMessage ?? "Switching Protocols"}`
    ];
    for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
      lines.push(
        `${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}`
      );
    }
    socket.write(`${lines.join("\r\n")}\r
\r
`);
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(socket).pipe(upstreamSocket);
    upstreamSocket.on("error", () => socket.destroy());
    socket.on("error", () => upstreamSocket.destroy());
  });
  upstreamReq.on("response", (upstreamRes) => {
    socket.end(
      `HTTP/1.1 ${upstreamRes.statusCode ?? 502} ${upstreamRes.statusMessage ?? ""}\r
connection: close\r
\r
`
    );
    upstreamRes.resume();
  });
  upstreamReq.on("error", () => socket.destroy());
  upstreamReq.end();
}
var devCallOperations = /* @__PURE__ */ new Set([
  "jobList",
  "jobRunNow",
  "packageSubscriptionDispatch",
  "webhookSyntheticDispatch"
]);
async function readDevCallBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof parsed.operation !== "string") {
    throw new Error("POST {operation, input}.");
  }
  const input = parsed.input && typeof parsed.input === "object" && !Array.isArray(parsed.input) ? parsed.input : {};
  return { operation: parsed.operation, input };
}

// src/dev-command.ts
async function resolveDevAuth(input) {
  if (input.target !== "mock") {
    return {
      token: input.token,
      apiUrl: input.apiUrl,
      ...input.org ? { org: input.org } : {},
      ...input.passthroughHosts?.length ? { passthroughHosts: input.passthroughHosts } : {}
    };
  }
  const ensured = await ensureMockTarget({
    sessionId: input.sessionId,
    resetStorage: input.resetStorage,
    onStatus: input.onStatus,
    packageId: input.packageId,
    orgSlug: input.orgSlug ?? input.org
  });
  let mockClosed = false;
  return {
    token: ensured.token,
    apiUrl: ensured.apiUrl,
    ...input.org ? { org: input.org } : {},
    ...input.depResolve ? { depResolve: input.depResolve } : {},
    ...input.passthroughHosts?.length ? { passthroughHosts: input.passthroughHosts } : {},
    mockServer: ensured.server,
    closeMock: ensured.started ? async () => {
      if (mockClosed) return;
      mockClosed = true;
      await ensured.server.close();
    } : void 0
  };
}
async function runDevServe(input) {
  if (input.host !== void 0) {
    assertDevHostAllowed({
      bindHost: input.host,
      target: input.target,
      exposeProd: input.exposeProd === true
    });
  }
  const manifest = await loadPackageManifest(input.cwd);
  const running = await findRunningDevServer({
    root: manifest.root,
    target: input.target
  });
  if (running && (input.port === void 0 || input.target === "mock")) {
    const { registration } = running;
    throw new StructuredCliError({
      code: "dev_already_running",
      target: input.target,
      message: `kody dev is already running for ${manifest.name} at ${registration.origin}${registration.basePath || "/"} (pid ${registration.pid}).`,
      fix: input.target === "mock" ? `Reuse it (\`kody dev fetch <path>\` and \`kody execute --target mock\` attach automatically), or stop it with \`kill ${registration.pid}\`. A second mock server cannot share this package's local state.` : `Reuse it (\`kody dev fetch <path>\` attaches automatically), stop it with \`kill ${registration.pid}\`, or pass --port to start a second server.`
    });
  }
  const onEvent = input.json ? (event) => writeJsonEvent(input.io, event) : (event) => writeDevEvent(input.io, event);
  let registered = false;
  let server;
  let localKodyEvent = onEvent;
  const localKodyPort = input.startLocalKody ? await reserveDevPort({
    host: input.host ?? defaultDevHost,
    port: input.port ?? defaultDevPort(manifest.kodyId),
    explicit: input.port !== void 0
  }) : void 0;
  const localKody = input.startLocalKody && localKodyPort !== void 0 ? await input.startLocalKody(
    manifest,
    localKodyPort,
    (event) => localKodyEvent(event)
  ) : null;
  try {
    server = await startPackageAppDev({
      manifest,
      ...localKody ? { localKody: localKody.upstream } : {},
      token: input.auth.token,
      apiUrl: input.auth.apiUrl,
      target: input.target,
      ...input.host !== void 0 ? { host: input.host } : {},
      port: localKodyPort ?? input.port,
      defaultPort: defaultDevPort(manifest.kodyId),
      appBasePath: input.appBasePath,
      ...input.auth.org ? { org: input.auth.org } : {},
      ...input.auth.depResolve ? { depResolve: input.auth.depResolve } : {},
      ...input.passthroughHosts?.length ? { passthroughHosts: input.passthroughHosts } : input.auth.passthroughHosts?.length ? { passthroughHosts: input.auth.passthroughHosts } : {},
      allowPrivateNetwork: input.allowPrivateNetwork,
      liveReload: input.liveReload ?? true,
      ...input.cpuLimitMs !== void 0 ? { cpuLimitMs: input.cpuLimitMs } : {},
      onStatus: (message) => input.io.stderr(`${message}
`),
      onError: (message) => input.io.stderr(`${message}
`),
      onEvent,
      // Register as soon as the port is bound so a second `kody dev`
      // during the first build hits `dev_already_running` instead of
      // stealing the next free port and overwriting the registry.
      // A `--port` server beside a running one leaves its registration
      // alone so attaching commands keep talking to the first server.
      onListening: async ({ port, localUrl, appBasePath }) => {
        if (running) return;
        await writeDevRegistration({
          pid: process.pid,
          origin: localUrl,
          port,
          basePath: appBasePath,
          target: input.target,
          root: manifest.root,
          ...input.auth.org ? { org: input.auth.org } : {},
          ...manifest.appId && manifest.appId !== "default" ? { appId: manifest.appId } : {},
          ...localKody?.api ? { localKody: localKody.api } : {}
        });
        registered = true;
      }
    });
    localKodyEvent = server.emit;
  } catch (error) {
    if (registered) {
      await removeDevRegistration(
        manifest.root,
        process.pid,
        input.target
      ).catch(() => {
      });
    }
    await input.auth.closeMock?.();
    await localKody?.close();
    throw error;
  }
  const shutdown = async () => {
    await server.close();
    await localKody?.close();
    await removeDevRegistration(manifest.root, process.pid, input.target).catch(
      () => {
      }
    );
    if (input.readyFile)
      await removeOwnedReadyFile(input.readyFile, process.pid);
    await input.auth.closeMock?.();
  };
  try {
    const status = server.status();
    const statusUrl = `${server.localUrl}${devStatusPath}`;
    const networkUrls = server.networkUrls.map(
      (origin) => `${origin}${server.appBasePath || "/"}`
    );
    const ready = {
      url: status.url,
      localUrl: `${server.localUrl}${server.appBasePath || "/"}`,
      port: server.port,
      basePath: server.appBasePath,
      pid: process.pid,
      statusUrl,
      ...input.host !== void 0 ? { networkUrls } : {}
    };
    const exposure = input.host !== void 0 ? devHostExposureWarning({ bindHost: input.host, target: input.target }) : null;
    if (exposure) {
      input.io.stderr(exposure);
      if (networkUrls.length === 0) {
        input.io.stderr(
          "warning: no non-internal network address found on this machine; other devices cannot reach kody dev yet.\n"
        );
      }
    }
    if (input.readyFile) {
      await mkdir2(dirname3(input.readyFile), { recursive: true });
      await writeFile2(input.readyFile, `${JSON.stringify(ready, null, 2)}
`);
    }
    if (input.json) {
      input.io.stdout(
        `${JSON.stringify({
          type: "ready",
          ts: (/* @__PURE__ */ new Date()).toISOString(),
          ...ready,
          target: input.target,
          package: status.package,
          buildId: status.buildId,
          state: status.state
        })}
`
      );
    } else {
      input.io.stdout(
        `kody dev listening on ${status.url}
` + (server.localUrl !== server.hostedUrl ? `local: ${server.localUrl}${server.appBasePath || "/"}
` : "") + networkUrls.filter((url) => url !== status.url).map((url) => `network: ${url}
`).join("") + `target: ${input.target}
package: ${manifest.name} (${manifest.kodyId})
status: ${statusUrl}
Agents: kody dev fetch /path | job <name> | webhook <name> --body file.json | emit <event> --body file.json | check
`
      );
    }
  } catch (error) {
    await shutdown().catch(() => {
    });
    throw error;
  }
  if (input.serveOnce) {
    await shutdown();
    return 0;
  }
  await new Promise((resolveWait) => {
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const stop = async () => {
      for (const signal of signals) process.off(signal, onSig);
      await shutdown();
      resolveWait();
    };
    const onSig = () => {
      void stop();
    };
    for (const signal of signals) process.on(signal, onSig);
  });
  return 0;
}
async function tryAttachedDevFetch(input) {
  let root;
  let appId;
  try {
    const manifest = await loadPackageManifest(input.cwd);
    root = manifest.root;
    appId = manifest.appId ?? "default";
  } catch {
    return null;
  }
  const running = await findRunningDevServer({
    root,
    target: input.target,
    appId
  });
  if (!running) return null;
  const { registration } = running;
  const rest = input.path.startsWith("/") ? input.path : `/${input.path}`;
  const url = new URL(
    `${registration.basePath}${rest === "/" && registration.basePath ? "" : rest}` || "/",
    registration.origin
  );
  input.io.stderr(
    `Attached to running kody dev (pid ${registration.pid}) at ${registration.origin}
`
  );
  const response = await fetch(url, {
    method: input.method ?? "GET",
    headers: input.body ? { "content-type": "application/json" } : void 0,
    body: input.body
  });
  const body = await response.text();
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const result = { status: response.status, headers, body };
  if (input.json) {
    input.io.stdout(`${JSON.stringify(result, null, 2)}
`);
  } else {
    input.io.stdout(`HTTP ${result.status}
${result.body}
`);
  }
  return result.status >= 400 ? 1 : 0;
}
async function runDevFetch(input) {
  let server;
  try {
    const manifest = await loadPackageManifest(input.cwd);
    server = await startPackageAppDev({
      manifest,
      token: input.auth.token,
      apiUrl: input.auth.apiUrl,
      target: input.target,
      port: input.port,
      appBasePath: input.appBasePath,
      ...input.auth.org ? { org: input.auth.org } : {},
      ...input.auth.depResolve ? { depResolve: input.auth.depResolve } : {},
      ...input.auth.passthroughHosts?.length ? { passthroughHosts: input.auth.passthroughHosts } : {},
      allowPrivateNetwork: input.allowPrivateNetwork,
      watch: false,
      onStatus: (message) => input.io.stderr(`${message}
`),
      onError: (message) => input.io.stderr(`${message}
`),
      onEvent: (event) => {
        if (event.type === "log" || event.type === "runtime_error") {
          input.io.stderr(`${formatDevEvent(event).text}
`);
        }
      }
    });
  } catch (error) {
    await input.auth.closeMock?.();
    if (input.json) {
      const message = error instanceof Error ? error.message : String(error);
      input.io.stdout(
        `${JSON.stringify({ type: "build_error", message, ts: (/* @__PURE__ */ new Date()).toISOString() }, null, 2)}
`
      );
    }
    throw error;
  }
  try {
    const result = await server.fetchPath(input.path, {
      method: input.method,
      body: input.body,
      headers: input.body ? { "content-type": "application/json" } : void 0
    });
    if (input.json) {
      input.io.stdout(`${JSON.stringify(result, null, 2)}
`);
    } else {
      input.io.stdout(`HTTP ${result.status}
${result.body}
`);
    }
    return result.status >= 400 ? 1 : 0;
  } finally {
    await server.close();
    await input.auth.closeMock?.();
  }
}
async function tryAttachedDevCall(input) {
  if (input.target !== "mock") return null;
  let manifest;
  try {
    manifest = await loadPackageManifest(input.cwd);
  } catch {
    return null;
  }
  const session = await resolveLocalKodySession({
    manifest,
    requireRunningServer: input.requireRunningServer,
    waitForJobCompletion: input.waitForJobCompletion,
    onStatus: (message) => input.io.stderr(`${message}
`)
  }).catch(async (error) => {
    await input.closeMock?.();
    throw error;
  });
  if (!session) return null;
  let first;
  try {
    first = await input.steps(session.call, session.kind);
  } catch (error) {
    await input.closeMock?.();
    throw error;
  } finally {
    await session.close();
  }
  if (first === devCallUnavailable) return null;
  await input.closeMock?.();
  input.io.stderr(`Ran on local Kody via ${session.ranOn}
`);
  input.io.stdout(`${JSON.stringify(first, null, 2)}
`);
  const failed = first && typeof first === "object" && "status" in first && typeof first.status === "number" && first.status >= 400;
  return failed || input.isFailure?.(first, session.kind) ? 1 : 0;
}
async function runDevJob(input) {
  const manifest = await loadPackageManifest(input.cwd);
  const job = manifest.jobs[input.jobName];
  if (!job) {
    throw new StructuredCliError({
      code: "dev_surface_missing",
      message: `No job named ${JSON.stringify(input.jobName)}.`,
      where: manifest.packageJsonPath,
      fix: `Known jobs: ${Object.keys(manifest.jobs).join(", ") || "(none)"}.`,
      target: input.target
    });
  }
  const modulePath = resolvePackagePath(manifest, job.entry);
  if (input.dryRun) {
    return printDevDryRun({
      target: input.target,
      surface: `job:${input.jobName}`,
      modulePath,
      params: void 0,
      extra: {
        schedule: job.schedule,
        scheduleRaw: job.scheduleRaw,
        timezone: job.timezone ?? null,
        enabled: job.enabled ?? null
      },
      json: input.json,
      io: input.io,
      closeMock: input.auth.closeMock
    });
  }
  const attached = await tryAttachedDevCall({
    target: input.target,
    cwd: input.cwd,
    requireRunningServer: input.wait === false,
    waitForJobCompletion: true,
    io: input.io,
    closeMock: input.auth.closeMock,
    isFailure: (result, kind) => {
      const job2 = result;
      return kind === "one-shot" && job2?.execution?.ok === false;
    },
    steps: async (call, kind) => {
      const listed = await call("jobList", {});
      if (listed === devCallUnavailable) return listed;
      const jobs = listed.jobs ?? [];
      const match = jobs.find((entry) => entry.name === input.jobName);
      if (!match) {
        throw new StructuredCliError({
          code: "dev_surface_missing",
          message: `Local Kody has no job named ${JSON.stringify(input.jobName)} yet.`,
          fix: "Wait for the next kody dev rebuild to sync package jobs, then retry.",
          target: input.target
        });
      }
      const started = await call("jobRunNow", {
        id: match.id,
        wait: input.wait !== false
      });
      if (kind === "one-shot" && started?.status === "in_progress") {
        throw new StructuredCliError({
          code: "dev_local_call_failed",
          message: "Local Kody returned before the standalone job finished.",
          target: input.target
        });
      }
      return started;
    }
  });
  if (attached !== null) return attached;
  if (input.wait === false) {
    await input.auth.closeMock?.();
    throw new StructuredCliError({
      code: "dev_local_call_failed",
      message: "`--no-wait` requires a running `kody dev` with `--target mock`.",
      target: input.target
    });
  }
  return await runPackageModuleOnce({
    manifest,
    modulePath,
    params: void 0,
    target: input.target,
    auth: input.auth,
    json: input.json,
    allowPrivateNetwork: input.allowPrivateNetwork,
    io: input.io,
    surface: `job:${input.jobName}`
  });
}
async function runDevWebhook(input) {
  const manifest = await loadPackageManifest(input.cwd);
  const webhook = manifest.webhooks[input.webhookName];
  if (!webhook) {
    throw new StructuredCliError({
      code: "dev_surface_missing",
      message: `No webhook named ${JSON.stringify(input.webhookName)}.`,
      where: manifest.packageJsonPath,
      fix: `Known webhooks: ${Object.keys(manifest.webhooks).join(", ") || "(none)"}.`,
      target: input.target
    });
  }
  const rawBody = await readFile2(
    resolve7(input.cwd ?? process.cwd(), input.bodyPath),
    "utf8"
  );
  let jsonBody = null;
  try {
    jsonBody = JSON.parse(rawBody);
  } catch {
    jsonBody = null;
  }
  const params = webhook.inputMode === "params" ? jsonBody ?? {} : {
    webhook: {
      packageKodyId: manifest.kodyId,
      name: input.webhookName,
      receivedAt: (/* @__PURE__ */ new Date()).toISOString()
    },
    request: {
      method: "POST",
      contentType: "application/json",
      headers: { "content-type": "application/json" },
      body: rawBody,
      json: jsonBody
    },
    synthetic: true
  };
  const modulePath = resolveExportModulePath(manifest, webhook.export);
  if (input.dryRun) {
    return printDevDryRun({
      target: input.target,
      surface: `webhook:${input.webhookName}`,
      modulePath,
      params,
      extra: { export: webhook.export, bodyPath: input.bodyPath },
      json: input.json,
      io: input.io,
      closeMock: input.auth.closeMock
    });
  }
  const attachedWebhook = await tryAttachedDevCall({
    target: input.target,
    cwd: input.cwd,
    io: input.io,
    closeMock: input.auth.closeMock,
    steps: async (call) => await call("webhookSyntheticDispatch", {
      webhookName: input.webhookName,
      ...webhook.inputMode === "params" ? { params: jsonBody ?? {} } : {
        request: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: rawBody
        }
      }
    })
  });
  if (attachedWebhook !== null) return attachedWebhook;
  return await runPackageModuleOnce({
    manifest,
    modulePath,
    params,
    target: input.target,
    auth: input.auth,
    json: input.json,
    allowPrivateNetwork: input.allowPrivateNetwork,
    io: input.io,
    surface: `webhook:${input.webhookName}`
  });
}
async function runDevEmit(input) {
  const manifest = await loadPackageManifest(input.cwd);
  const subscription = manifest.subscriptions[input.event];
  if (!subscription) {
    if (input.target !== "mock") {
      throw new StructuredCliError({
        code: "dev_surface_missing",
        message: `No subscription for event ${JSON.stringify(input.event)}.`,
        where: manifest.packageJsonPath,
        fix: `Known subscriptions: ${Object.keys(manifest.subscriptions).join(", ") || "(none)"}. On --target mock you can still declare the handler first.`,
        target: input.target
      });
    }
    throw new StructuredCliError({
      code: "dev_surface_missing",
      message: `No subscription for event ${JSON.stringify(input.event)} in package.json#kody.subscriptions.`,
      where: manifest.packageJsonPath,
      fix: `Add a handler under kody.subscriptions[${JSON.stringify(input.event)}], then retry. A running kody dev checks the topic against the local event catalog.`,
      target: input.target
    });
  }
  const rawBody = await readFile2(
    resolve7(input.cwd ?? process.cwd(), input.bodyPath),
    "utf8"
  );
  let envelope;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("body must be a JSON object");
    }
    envelope = { ...parsed };
  } catch (error) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: `Could not parse event body ${input.bodyPath} as a JSON object.`,
      fix: "Pass --body event.json with the platform delivery envelope fields.",
      details: {
        cause: error instanceof Error ? error.message : String(error)
      },
      target: input.target
    });
  }
  if (typeof envelope.event !== "string") {
    envelope.event = input.event;
  }
  envelope.synthetic = true;
  if (envelope.idempotency_key === void 0) {
    envelope.idempotency_key = `synthetic:local:${Date.now()}`;
  }
  const modulePath = resolvePackagePath(manifest, subscription.handler);
  if (input.dryRun) {
    return printDevDryRun({
      target: input.target,
      surface: `subscription:${input.event}`,
      modulePath,
      params: envelope,
      extra: { handler: subscription.handler, bodyPath: input.bodyPath },
      json: input.json,
      io: input.io,
      closeMock: input.auth.closeMock
    });
  }
  const attachedEmit = await tryAttachedDevCall({
    target: input.target,
    cwd: input.cwd,
    io: input.io,
    closeMock: input.auth.closeMock,
    steps: async (call) => await call("packageSubscriptionDispatch", {
      topic: input.event,
      params: envelope
    })
  });
  if (attachedEmit !== null) return attachedEmit;
  return await runPackageModuleOnce({
    manifest,
    modulePath,
    params: envelope,
    target: input.target,
    auth: input.auth,
    json: input.json,
    allowPrivateNetwork: input.allowPrivateNetwork,
    io: input.io,
    surface: `subscription:${input.event}`
  });
}
var PublishChecksAuthError = class extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "PublishChecksAuthError";
  }
};
function readPublishChecksFailureMeta(error) {
  const record = error && typeof error === "object" ? error : {};
  const text = (key) => typeof record[key] === "string" ? record[key] : null;
  return {
    status: typeof record.status === "number" ? record.status : null,
    code: text("code"),
    reason: text("reason"),
    requestId: text("requestId")
  };
}
function isPublishChecksAuthFailure(error) {
  if (error instanceof PublishChecksAuthError) return true;
  const meta = readPublishChecksFailureMeta(error);
  return meta.status === 401 || meta.code === "unauthorized" || meta.code === "insufficient_scope";
}
function formatPublishChecksRunFailure(error) {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\.+$/, "");
  if (isPublishChecksAuthFailure(error)) {
    return `could not run: ${message}. Sign in with \`kody login\` (or pass --token), or pass --offline to run only the local checks.`;
  }
  const meta = readPublishChecksFailureMeta(error);
  const facts = [
    ...meta.status !== null ? [`HTTP ${meta.status}`] : [],
    ...meta.code ? [`code ${meta.code}`] : [],
    ...meta.reason ? [`reason ${meta.reason}`] : [],
    ...meta.requestId && !message.includes(meta.requestId) ? [`request id ${meta.requestId}`] : []
  ];
  return `could not run: ${message}${facts.length > 0 ? ` (${facts.join(", ")})` : ""}. Pass --debug for the HTTP details, or --offline to run only the local checks.`;
}
var devCheckSnapshotDetail = "checked the working tree as a git-push publish snapshot. Git push, remote commit and history checks, and asset uploads only run when pushing or publishing. Rebuilt artifacts are not saved.";
var devCheckLocalBuildSnapshotDetail = "checked the working tree as a local-build publish snapshot (cloud artifact rebuild skipped). Git push, remote commit and history checks, build upload verification, and asset uploads only run when pushing or publishing.";
var devCheckOfflineDetail = "skipped (--offline). Only local checks ran; publish runs the full publish checks and can still refuse this package.";
var publishChecksMaxAttempts = 3;
var computeLimitCheckPatterns = [
  /ran out of (?:memory or CPU time|memory|CPU time) in the check runner/,
  /exceeded the isolated (?:check |rebuild )?runner's (?:memory or CPU limits|memory limit|CPU time limit)/
];
function isComputeLimitedCheck(check) {
  return !check.ok && computeLimitCheckPatterns.some((pattern) => pattern.test(check.message));
}
function publishChecksRetryReason(attempt) {
  if (attempt.ok) return null;
  const error = attempt.error;
  if (error instanceof PublishChecksAuthError) return null;
  const meta = readPublishChecksFailureMeta(error);
  if (meta.status === 502 || meta.status === 503 || meta.status === 504) {
    const requestId = meta.requestId?.trim();
    return requestId ? `failed with HTTP ${meta.status}, request id ${requestId}` : `failed with HTTP ${meta.status}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/UND_ERR_(HEADERS|BODY)_TIMEOUT/.test(message)) {
    return "got no answer before the request timed out";
  }
  return null;
}
async function runPublishChecksWithRetry(input) {
  for (let attempt = 1; ; attempt += 1) {
    const settled = await input.run().then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error })
    );
    const reason = publishChecksRetryReason(settled);
    if (reason === null || attempt >= publishChecksMaxAttempts) {
      const hitComputeLimitCheck = settled.ok && settled.value.checks.some(
        (check) => check.kind !== "credentials" && isComputeLimitedCheck(check)
      );
      if (hitComputeLimitCheck || reason !== null && !settled.ok) {
        input.onBuildOffloadAdvice?.();
      }
      if (settled.ok) return settled.value;
      throw settled.error;
    }
    input.stderr(
      `kody dev check: the server publish checks ${reason} (attempt ${attempt} of ${publishChecksMaxAttempts}). CPU and memory use vary between runs, so a retry can pass; retrying, as publish does.
`
    );
    await new Promise(
      (resolve8) => setTimeout(resolve8, input.delayMs ?? 2e3 * attempt)
    );
  }
}
function parsePackageCheckResult(value) {
  const body = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const checks = Array.isArray(body?.checks) ? body.checks : null;
  if (!body || typeof body.ok !== "boolean" || !checks) {
    throw new Error("packageCheck returned an unexpected response.");
  }
  return {
    ok: body.ok,
    ...Array.isArray(body.notices) ? {
      notices: body.notices.filter(
        (notice) => typeof notice === "string"
      )
    } : {},
    checks: checks.map((entry) => {
      const check = entry ?? {};
      return {
        kind: typeof check.kind === "string" ? check.kind : "unknown",
        ok: check.ok === true,
        message: typeof check.message === "string" ? check.message : ""
      };
    })
  };
}
var devCheckAppCheckHint = "Run `kody app check` while you develop to see your app on desktop and mobile, in light and dark. See guide:agent_wiki_building_apps. Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.";
async function runDevCheck(input) {
  const manifest = await loadPackageManifest(input.cwd);
  const checks = [];
  const credentialSignals = [];
  const fetchBodyHits = [];
  const snapshotPaths = new Set(await listPackageCheckPaths(manifest.root));
  const hasPrebuild = Boolean(manifest.dev?.prebuild);
  const push = (name, ok, detail, level) => {
    checks.push({
      name,
      ok,
      ...detail !== void 0 ? { detail } : {},
      ...level !== void 0 ? { level } : {}
    });
  };
  const bundleAndScan = async (label, modulePath) => {
    try {
      const bundled = await bundleLocalUserModuleWithInputs(modulePath, {
        preserveSymlinks: true
      });
      const unpublished = unpublishedBundleInputPaths({
        absoluteInputs: bundled.inputs,
        packageRoot: manifest.root,
        snapshotPaths
      });
      if (unpublished.length > 0) {
        push(
          label,
          false,
          unpublished.map(
            (path) => formatUnpublishedBundleInputMessage(path, { hasPrebuild })
          ).join("\n")
        );
        return;
      }
      push(label, true, label.startsWith("app.entry") ? modulePath : void 0);
      credentialSignals.push(
        ...await detectCredentialedFetchInSource(bundled.code, label)
      );
      fetchBodyHits.push(
        ...await findPackageFetchBodyWarnings({
          entryPath: modulePath,
          packageRoot: manifest.root
        })
      );
    } catch (error) {
      push(label, false, error instanceof Error ? error.message : String(error));
    }
  };
  push("package.json", true, manifest.name);
  push("kody.id", Boolean(manifest.kodyId), manifest.kodyId);
  if (input.localBuild) {
    try {
      const { buildWorkingTreeLocally } = await import("./local-publish-build-FIOCK6FJ.js");
      const built = await buildWorkingTreeLocally({
        dir: manifest.root,
        packageId: manifest.kodyId ?? "",
        apiUrl: input.localBuild.apiUrl,
        offline: input.offline === true
      });
      push(
        "local publish build",
        true,
        `${built.targets} targets in ${built.buildMs} ms`
      );
    } catch (error) {
      push(
        "local publish build",
        false,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  try {
    await readFile2(resolve7(manifest.root, "README.md"));
    push("README.md", true);
  } catch {
    push("README.md", false, "Publish requires README.md");
  }
  try {
    await readFile2(resolve7(manifest.root, "AGENTS.md"));
    push("AGENTS.md", true);
  } catch {
    push("AGENTS.md", false, "Publish requires AGENTS.md");
  }
  if (manifest.app?.entry) {
    await bundleAndScan(
      "app.entry bundle",
      resolvePackagePath(manifest, manifest.app.entry)
    );
  } else {
    push("app.entry", true, "none (ok)");
  }
  for (const [name, job] of Object.entries(manifest.jobs)) {
    await bundleAndScan(`job:${name}`, resolvePackagePath(manifest, job.entry));
  }
  for (const [name, webhook] of Object.entries(manifest.webhooks)) {
    await bundleAndScan(
      `webhook:${name}`,
      resolveExportModulePath(manifest, webhook.export)
    );
  }
  for (const [topic, sub] of Object.entries(manifest.subscriptions)) {
    await bundleAndScan(
      `subscription:${topic}`,
      resolvePackagePath(manifest, sub.handler)
    );
  }
  for (const [key, rel] of Object.entries(manifest.exports)) {
    await bundleAndScan(`export:${key}`, resolvePackagePath(manifest, rel));
  }
  let hasMocksFile = false;
  try {
    await access(join6(manifest.root, packageMocksRelativePath));
    hasMocksFile = true;
  } catch {
    hasMocksFile = false;
  }
  const mocksDetail = mocksSuggestionDetail({
    signals: credentialSignals,
    hasMocksFile
  });
  if (mocksDetail) {
    push(packageMocksRelativePath, true, mocksDetail);
  }
  const fetchBodyWarning = formatFetchBodySecretResolutionWarning(
    dedupeFetchBodyHits(fetchBodyHits)
  );
  if (fetchBodyWarning) {
    push("secret-resolution", true, fetchBodyWarning, "warning");
  }
  let publishChecksOk = null;
  let hitComputeLimit = false;
  let publishChecksError = null;
  let externalAssets;
  if (manifest.app?.assets) {
    try {
      const { discoverCheckAssets } = await import("./publish-assets-OZQMHIO3.js");
      externalAssets = await discoverCheckAssets(manifest.root, snapshotPaths);
      if (externalAssets)
        push(
          "app.assets",
          true,
          `${externalAssets.files.length} generated ${externalAssets.files.length === 1 ? "file" : "files"} in ${externalAssets.directory}`
        );
    } catch (error) {
      push(
        "app.assets",
        false,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  if (input.offline) {
    push("publish checks", true, devCheckOfflineDetail, "warning");
  } else if (checks.some((check) => check.name === "app.assets" && !check.ok)) {
    push("publish checks", false, "skipped until the app assets are ready.");
  } else if (!input.runPublishChecks) {
    push(
      "publish checks",
      false,
      "not run. Sign in with `kody login` (or pass --token), or pass --offline to run only the local checks."
    );
  } else {
    try {
      const tree = await collectPackageCheckFiles(manifest.root);
      if (externalAssets) tree.externalAssets = externalAssets;
      const outcome = await runPublishChecksWithRetry({
        run: () => input.runPublishChecks(
          tree,
          input.localBuild ? { skipArtifactBuild: true } : void 0
        ),
        stderr: input.io.stderr,
        onBuildOffloadAdvice: () => {
          if (!input.localBuild) hitComputeLimit = true;
        },
        ...input.publishChecksRetryDelayMs !== void 0 ? { delayMs: input.publishChecksRetryDelayMs } : {}
      });
      publishChecksOk = outcome.ok;
      for (const check of outcome.checks) {
        push(`publish:${check.kind}`, check.ok, check.message || void 0);
      }
      if (!outcome.ok && !outcome.checks.some((check) => !check.ok)) {
        push("publish checks", false, "publish checks failed");
      }
      for (const notice of outcome.notices ?? []) {
        push("unmappable credentials", true, notice, "warning");
      }
      push(
        "publish checks",
        true,
        input.localBuild ? devCheckLocalBuildSnapshotDetail : devCheckSnapshotDetail
      );
    } catch (error) {
      publishChecksError = {
        message: error instanceof Error ? error.message : String(error),
        ...readPublishChecksFailureMeta(error)
      };
      push("publish checks", false, formatPublishChecksRunFailure(error));
    }
    if (hitComputeLimit) {
      push("build outside Kody cloud", false, publishOutsideCloudAdvice);
    }
  }
  const failed = checks.filter((check) => !check.ok);
  const appCheckHint = manifest.app?.entry ? devCheckAppCheckHint : null;
  if (input.json) {
    input.io.stdout(
      `${JSON.stringify(
        {
          target: input.target,
          checks,
          ok: failed.length === 0,
          publishChecks: input.offline ? { ran: false, skipped: "offline" } : {
            ran: publishChecksOk !== null,
            ok: publishChecksOk,
            ...publishChecksError ? { error: publishChecksError } : {}
          },
          ...appCheckHint ? { hints: [appCheckHint] } : {},
          ...credentialSignals.length > 0 ? {
            credentialedFetch: {
              detected: true,
              hasMocksFile,
              signals: credentialSignals
            }
          } : {}
        },
        null,
        2
      )}
`
    );
  } else {
    for (const check of checks) {
      const mark = !check.ok ? "FAIL" : check.level === "warning" ? "WARN" : "ok";
      input.io.stdout(
        `${mark.padEnd(4)} ${check.name}${check.detail ? ` \u2014 ${check.detail}` : ""}
`
      );
    }
    input.io.stdout(
      failed.length === 0 ? `kody dev check passed (${checks.length} checks, target ${input.target})
` : `kody dev check failed: ${failed.length}/${checks.length}
`
    );
    if (appCheckHint) input.io.stdout(`Tip: ${appCheckHint}
`);
  }
  return failed.length === 0 ? 0 : 1;
}
function dedupeFetchBodyHits(hits) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const hit of hits) {
    const key = `${hit.path}:${hit.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
  }
  return unique;
}
async function runPackageModuleOnce(input) {
  const packageContext = buildLocalPackageContext({
    kodyId: input.manifest.kodyId,
    hostedUrl: "http://127.0.0.1:0",
    appBasePath: ""
  });
  try {
    const result = await runLocalPackageModule({
      modulePath: input.modulePath,
      params: input.params,
      token: input.auth.token,
      apiUrl: input.auth.apiUrl,
      target: input.target,
      packageContext,
      packageRoot: input.manifest.root,
      ...input.auth.org ? { org: input.auth.org } : {},
      ...input.auth.depResolve ? { depResolve: input.auth.depResolve } : {},
      ...input.auth.passthroughHosts?.length ? { passthroughHosts: input.auth.passthroughHosts } : {},
      allowPrivateNetwork: input.allowPrivateNetwork,
      onStatus: (message) => input.io.stderr(`${message}
`)
    });
    input.io.stdout(formatToolResult(result, input.json === true));
    return result.isError ? 1 : 0;
  } finally {
    await input.auth.closeMock?.();
  }
}
async function printDevDryRun(input) {
  try {
    const plan = {
      dryRun: true,
      wouldInvoke: true,
      target: input.target,
      surface: input.surface,
      modulePath: input.modulePath,
      params: input.params ?? null,
      ...input.extra,
      note: input.target === "prod" ? "No module run and no prod side effects. Drop --dry-run to invoke once against prod CapabilityProxy." : "No module run. Drop --dry-run to invoke against the selected target."
    };
    if (input.json) {
      input.io.stdout(`${JSON.stringify(plan, null, 2)}
`);
    } else {
      input.io.stdout(
        `dry-run: would invoke ${input.surface} on --target ${input.target}
module: ${input.modulePath}
params: ${JSON.stringify(input.params ?? null, null, 2)}
` + (input.extra ? `detail: ${JSON.stringify(input.extra, null, 2)}
` : "") + `${plan.note}
`
      );
    }
    return 0;
  } finally {
    await input.closeMock?.();
  }
}
function writeJsonEvent(io, event) {
  io.stdout(`${JSON.stringify({ ...event, ts: (/* @__PURE__ */ new Date()).toISOString() })}
`);
}
function writeDevEvent(io, event) {
  const { stream, text } = formatDevEvent(event);
  io[stream](`${text}
`);
}
function parseDevSubcommand(positionals) {
  const raw = positionals[0];
  if (!raw || raw.startsWith("-")) {
    return { subcommand: "serve", rest: positionals };
  }
  switch (raw) {
    case "serve":
    case "fetch":
    case "job":
    case "webhook":
    case "emit":
    case "check":
      return { subcommand: raw, rest: positionals.slice(1) };
    default:
      throw new Error(
        `Unknown kody dev subcommand ${JSON.stringify(raw)}. Use serve | fetch | job | webhook | emit | check.`
      );
  }
}
async function removeOwnedReadyFile(path, ownerPid) {
  try {
    const parsed = JSON.parse(await readFile2(path, "utf8"));
    if (parsed.pid !== ownerPid) return;
    await rm2(path, { force: true });
  } catch {
  }
}
export {
  PublishChecksAuthError,
  parseDevHost,
  parseDevPort,
  parseDevSubcommand,
  parsePackageCheckResult,
  removeOwnedReadyFile,
  resolveDevAuth,
  runDevCheck,
  runDevEmit,
  runDevFetch,
  runDevJob,
  runDevServe,
  runDevWebhook,
  tryAttachedDevFetch
};
/*! Bundled license information:

chokidar/esm/index.js:
  (*! chokidar - MIT License (c) 2012 Paul Miller (paulmillr.com) *)
*/
