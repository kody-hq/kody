import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  assertLocalPackageScopedSecretWriteAllowed,
  forwardLocalGatewayFetchStream,
  installMockFetchShimModules,
  startLocalRuntimeBridge
} from "./chunk-VJKZOS57.js";
import {
  BundleError,
  bundleLocalUserModuleWithInputs,
  stripLocalUserModuleTypes
} from "./chunk-2LOZGNNH.js";
import {
  createLocalEntrySource,
  createLocalRuntimeModuleSource,
  createRuntimeFlatAliasSource,
  createWorkerdConfig,
  hasSavedPackageImports,
  listSavedPackageImports,
  localExecuteGatewayFetchShimModuleName,
  localPackageGraphPlatformIssueUrl,
  localWorkerModuleNames,
  resolveLocalPackageGraph,
  runSecretEnvVar,
  runSecretHeader,
  writePackageModuleFiles
} from "./chunk-FE45LYH5.js";
import {
  resolveMockFetchGateway,
  tryHandleMockGatewayFetchCall
} from "./chunk-Z3HJEKAM.js";
import "./chunk-JK6F7QDF.js";
import {
  createEgressGateSource,
  egressGateModuleName,
  egressNeedsPrivateNetwork,
  localExecuteEgressPolicy,
  wholeLanCapabilityName
} from "./chunk-RNNGFGYN.js";
import "./chunk-4YZLIOJI.js";
import "./chunk-KHZYP6U4.js";
import {
  assertNodeEngine,
  localExecuteNodeEngine
} from "./chunk-ASXBMH4Z.js";
import {
  redact
} from "./chunk-YMQTU32J.js";
import {
  assertTokenSafeApiUrl,
  callCapabilityProxy,
  checkCredentialCallMap,
  missingCredentialCallMapFeatureMessage,
  openCapabilityProxySession,
  sessionSupportsCredentialCallMap
} from "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import {
  WorkerdEnvironmentError,
  ensureExecuteWorkerdBinary
} from "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import {
  FsAccessError,
  resolveHostPath
} from "./chunk-SACM57UX.js";
import "./chunk-DMQND47D.js";
import {
  raiseSignal
} from "./chunk-XC3KBVEO.js";
import {
  apiTokenEnvVar
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/local-execute.ts
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";

// src/execution-context/host-fs-bridge.ts
import {
  access,
  appendFile,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile
} from "node:fs/promises";
var hostFsMaxBytes = 32 * 1024 * 1024;
function statView(stats) {
  return {
    kind: stats.isDirectory() ? "directory" : stats.isSymbolicLink() ? "symlink" : stats.isFile() ? "file" : "other",
    size: stats.size,
    mode: stats.mode,
    mtimeMs: stats.mtimeMs,
    atimeMs: stats.atimeMs,
    ctimeMs: stats.ctimeMs,
    birthtimeMs: stats.birthtimeMs
  };
}
function decodeData(data) {
  const bytes = Buffer.from(typeof data === "string" ? data : "", "base64");
  if (bytes.byteLength > hostFsMaxBytes) {
    throw new FsAccessError(
      "EFBIG",
      `Host folder writes are limited to ${hostFsMaxBytes} bytes per call.`
    );
  }
  return bytes;
}
var hostFsLock = {
  readers: 0,
  renaming: false,
  queue: []
};
function startQueuedHostFsOps() {
  while (hostFsLock.queue.length > 0 && !hostFsLock.renaming) {
    const next = hostFsLock.queue[0];
    if (next.exclusive) {
      if (hostFsLock.readers > 0) return;
      hostFsLock.queue.shift();
      hostFsLock.renaming = true;
      next.start();
      return;
    }
    hostFsLock.queue.shift();
    hostFsLock.readers += 1;
    next.start();
  }
}
async function withHostFsLock(exclusive, run) {
  await new Promise((start) => {
    hostFsLock.queue.push({ exclusive, start });
    startQueuedHostFsOps();
  });
  try {
    return await run();
  } finally {
    if (exclusive) hostFsLock.renaming = false;
    else hostFsLock.readers -= 1;
    startQueuedHostFsOps();
  }
}
async function handleHostFsRequest(effective, request) {
  return await withHostFsLock(
    request.op === "rename",
    () => runHostFsRequest(effective, request)
  );
}
async function runHostFsRequest(effective, request) {
  const path = request.path;
  switch (request.op) {
    case "readFile": {
      const real = await resolveHostPath(effective, path, "read");
      const info = await stat(real);
      if (info.size > hostFsMaxBytes) {
        throw new FsAccessError(
          "EFBIG",
          `${path} is larger than the ${hostFsMaxBytes}-byte host folder read limit.`
        );
      }
      return (await readFile(real)).toString("base64");
    }
    case "writeFile":
    case "appendFile": {
      const real = await resolveHostPath(effective, path, "write", {
        allowMountRoot: false
      });
      const write = request.op === "writeFile" ? writeFile : appendFile;
      await write(real, decodeData(request.data));
      return null;
    }
    case "readdir": {
      const real = await resolveHostPath(effective, path, "read");
      const entries = await readdir(real, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : entry.isFile() ? "file" : "other"
      }));
    }
    case "stat":
      return statView(
        await stat(await resolveHostPath(effective, path, "read"))
      );
    case "lstat":
      return statView(
        await lstat(
          await resolveHostPath(effective, path, "read", {
            followFinal: false
          })
        )
      );
    case "access": {
      const wantsWrite = typeof request.mode === "number" && (request.mode & 2) !== 0;
      const real = await resolveHostPath(
        effective,
        path,
        wantsWrite ? "write" : "read",
        { allowMountRoot: true }
      );
      await access(real, request.mode);
      return null;
    }
    case "realpath":
      return await resolveHostPath(effective, path, "read");
    case "mkdir": {
      const real = await resolveHostPath(effective, path, "write", {
        followFinal: false,
        allowMountRoot: true
      });
      await mkdir(real, { recursive: request.recursive === true });
      return null;
    }
    case "rm":
    case "unlink":
    case "rmdir": {
      const real = await resolveHostPath(effective, path, "write", {
        followFinal: false
      });
      if (request.op === "unlink") await unlink(real);
      else if (request.op === "rmdir") await rmdir(real);
      else
        await rm(real, {
          recursive: request.recursive === true,
          force: request.force === true
        });
      return null;
    }
    case "rename":
    case "copyFile": {
      const dest = request.dest ?? "";
      const destReal = await resolveHostPath(effective, dest, "write", {
        followFinal: request.op === "copyFile"
      });
      if (request.op === "rename") {
        const from = await resolveHostPath(effective, path, "write", {
          followFinal: false
        });
        await rename(from, destReal);
      } else {
        await copyFile(await resolveHostPath(effective, path, "read"), destReal);
      }
      return null;
    }
    default:
      throw new FsAccessError(
        "ENOTSUP",
        `fs.${request.op} is not supported on execution context host folders. Use fs/promises readFile, writeFile, appendFile, readdir, stat, lstat, mkdir, rm, unlink, rmdir, rename, copyFile, access, or realpath.`
      );
  }
}

// src/host-fs-shim.ts
import * as nodeFs from "node:fs";
var hostFsShimModules = [
  { name: "node:fs", file: "host-fs.js" },
  { name: "node:fs/promises", file: "host-fs-promises.js" }
];
var identifier = /^[A-Za-z_$][\w$]*$/;
function exportNames(value) {
  return Object.keys(value).filter((name) => identifier.test(name) && name !== "default").sort();
}
var windowsHostPathSource = `export function __kodyHostPath(path) {
	if (path instanceof URL) {
		if (path.protocol !== 'file:') return null;
		const pathname = decodeURIComponent(path.pathname);
		path = path.host ? '\\\\\\\\' + path.host + pathname : pathname.replace(/^\\/([A-Za-z]:)/, '$1');
	}
	if (typeof path !== 'string') return null;
	if (/^[A-Za-z]:[\\\\/]/.test(path) || /^[\\\\/]{2}(?:\\?[\\\\/]|[^\\\\/?.])/.test(path)) return path.replaceAll('/', '\\\\');
	return null;
}`;
var posixHostPathSource = `export function __kodyHostPath(path) {
	if (path instanceof URL) {
		if (path.protocol !== 'file:') return null;
		path = decodeURIComponent(path.pathname);
	}
	if (typeof path !== 'string' || !path.startsWith('/')) return null;
	const normalized = posix.normalize(path);
	if (routeRoots.some((root) => within(normalized, root))) return normalized;
	if (virtualRoots.some((root) => within(normalized, root))) return null;
	return normalized;
}`;
function createHostFsPromisesSource(input) {
  const names = exportNames(nodeFs.promises);
  const platform = input.platform ?? process.platform;
  return `import { Buffer } from 'node:buffer';
import { posix } from 'node:path';

const real = process.getBuiltinModule('node:fs').promises;
const routeRoots = ${JSON.stringify(input.routeRoots)};
const virtualRoots = ['/bundle', '/tmp', '/dev'];
const within = (path, root) => path === root || path.startsWith(root.endsWith('/') ? root : root + '/');

${platform === "win32" ? windowsHostPathSource : posixHostPathSource}

export function __kodyHostFsError(code, message, syscall, path) {
	const error = new Error(message);
	error.code = code;
	error.syscall = syscall;
	if (path !== undefined) error.path = path;
	return error;
}

// The entry hands over the bridge once, before it imports run code. Run code
// cannot read it from here or install its own.
let bridge = null;
export function __kodyInstallHostFsBridge(installed) {
	if (bridge !== null) throw new Error('The host folder bridge is already installed.');
	bridge = installed;
}

async function call(op, body) {
	if (bridge === null) throw __kodyHostFsError('EACCES', 'Host folders are not available in this run.', op, body.path);
	const response = await bridge.fetcher.fetch('http://kody-bridge/fs', {
		method: 'POST',
		headers: { 'content-type': 'application/json', ${JSON.stringify(runSecretHeader)}: bridge.secret },
		body: JSON.stringify({ op, ...body }),
	});
	const data = await response.json();
	if (data.error) throw __kodyHostFsError(data.error.code, data.error.message, op, body.path);
	return data.result;
}

const encodingOf = (options) => (typeof options === 'string' ? options : (options?.encoding ?? null));

function toBase64(data, options) {
	if (typeof data === 'string') return Buffer.from(data, encodingOf(options) ?? 'utf8').toString('base64');
	if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
	throw new TypeError('Host folder writes take a string, Buffer, or TypedArray.');
}

function kindChecks(kind) {
	return {
		isFile: () => kind === 'file',
		isDirectory: () => kind === 'directory',
		isSymbolicLink: () => kind === 'symlink',
		isFIFO: () => false,
		isSocket: () => false,
		isBlockDevice: () => false,
		isCharacterDevice: () => false,
	};
}

function toStats(view) {
	return {
		...kindChecks(view.kind),
		size: view.size,
		mode: view.mode,
		mtimeMs: view.mtimeMs,
		atimeMs: view.atimeMs,
		ctimeMs: view.ctimeMs,
		birthtimeMs: view.birthtimeMs,
		mtime: new Date(view.mtimeMs),
		atime: new Date(view.atimeMs),
		ctime: new Date(view.ctimeMs),
		birthtime: new Date(view.birthtimeMs),
	};
}

const hosted = {
	async readFile(path, options) {
		const bytes = Buffer.from(await call('readFile', { path }), 'base64');
		const encoding = encodingOf(options);
		return encoding ? bytes.toString(encoding) : bytes;
	},
	async writeFile(path, data, options) {
		await call('writeFile', { path, data: toBase64(data, options) });
	},
	async appendFile(path, data, options) {
		await call('appendFile', { path, data: toBase64(data, options) });
	},
	async readdir(path, options) {
		const entries = await call('readdir', { path });
		return options?.withFileTypes
			? entries.map((entry) => ({ name: entry.name, parentPath: path, path, ...kindChecks(entry.kind) }))
			: entries.map((entry) => entry.name);
	},
	async stat(path) {
		return toStats(await call('stat', { path }));
	},
	async lstat(path) {
		return toStats(await call('lstat', { path }));
	},
	async mkdir(path, options) {
		await call('mkdir', { path, recursive: typeof options === 'object' && options?.recursive === true });
	},
	async rm(path, options) {
		await call('rm', { path, recursive: options?.recursive === true, force: options?.force === true });
	},
	async unlink(path) {
		await call('unlink', { path });
	},
	async rmdir(path) {
		await call('rmdir', { path });
	},
	async rename(path, dest) {
		await call('rename', { path, dest });
	},
	async copyFile(path, dest) {
		await call('copyFile', { path, dest });
	},
	async access(path, mode) {
		await call('access', { path, ...(typeof mode === 'number' ? { mode } : {}) });
	},
	async realpath(path) {
		return await call('realpath', { path });
	},
};
const twoPath = new Set(['rename', 'copyFile']);

function wrapHosted(name) {
	return function (...args) {
		const first = __kodyHostPath(args[0]);
		const second = twoPath.has(name) ? __kodyHostPath(args[1]) : null;
		if (first === null && second === null) return real[name](...args);
		if (twoPath.has(name) && (first === null || second === null)) {
			return Promise.reject(__kodyHostFsError('ENOTSUP', 'fs.' + name + ' cannot move files between a host folder and the run\\'s virtual filesystem.', name, args[0]));
		}
		args[0] = first;
		if (second !== null) args[1] = second;
		return hosted[name](...args);
	};
}

function guardUnsupported(name) {
	const fn = real[name];
	return function (...args) {
		if (__kodyHostPath(args[0]) !== null) {
			return Promise.reject(__kodyHostFsError('ENOTSUP', 'fs.promises.' + name + ' is not supported on execution context host folders. Supported: ' + Object.keys(hosted).join(', ') + '.', name, args[0]));
		}
		return fn.apply(real, args);
	};
}

const promises = {};
for (const name of Object.keys(real)) {
	const value = real[name];
	promises[name] = name in hosted ? wrapHosted(name) : typeof value === 'function' ? guardUnsupported(name) : value;
}
for (const name of Object.keys(hosted)) promises[name] ??= wrapHosted(name);

export default promises;
${names.map((name) => `export const ${name} = promises[${JSON.stringify(name)}];`).join("\n")}
`;
}
function createHostFsSource() {
  const names = exportNames(nodeFs);
  return `import __kodyPromises, { __kodyHostPath, __kodyHostFsError } from 'node:fs/promises';

const real = process.getBuiltinModule('node:fs');
const hosted = new Set(['readFile', 'writeFile', 'appendFile', 'readdir', 'stat', 'lstat', 'mkdir', 'rm', 'unlink', 'rmdir', 'rename', 'copyFile', 'access', 'realpath']);
const twoPath = new Set(['rename', 'copyFile']);

const routed = (name, args) =>
	__kodyHostPath(args[0]) !== null || (twoPath.has(name) && __kodyHostPath(args[1]) !== null);

function wrapCallback(name) {
	const fn = real[name];
	return function (...args) {
		const callback = args[args.length - 1];
		if (typeof callback !== 'function' || !routed(name, args)) return fn.apply(real, args);
		args.pop();
		__kodyPromises[name](...args).then((value) => callback(null, value), (error) => callback(error));
	};
}

function guard(name) {
	const fn = real[name];
	const hint = name.endsWith('Sync') && hosted.has(name.slice(0, -4))
		? ' Synchronous fs calls cannot reach host folders; use await fs.promises.' + name.slice(0, -4) + '(...) instead.'
		: ' Use fs.promises ' + [...hosted].join(', ') + '.';
	return function (...args) {
		if (routed(name, args)) {
			throw __kodyHostFsError('ENOTSUP', 'fs.' + name + ' is not supported on execution context host folders.' + hint, name, args[0]);
		}
		return fn.apply(real, args);
	};
}

const fs = {};
for (const name of Object.keys(real)) {
	const value = real[name];
	fs[name] = name === 'promises' ? __kodyPromises : typeof value !== 'function' || /^[A-Z]/.test(name) ? value : hosted.has(name) ? wrapCallback(name) : guard(name);
}

export default fs;
${names.map((name) => `export const ${name} = fs[${JSON.stringify(name)}];`).join("\n")}
`;
}

// src/local-execute.ts
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
var workerdStartTimeoutMs = 3e4;
var cancelledError = "Local execute was cancelled before it finished.";
var setupCancelled = /* @__PURE__ */ Symbol("setup cancelled");
var workerdAcquisition;
function acquireWorkerdBinary(onStatus) {
  workerdAcquisition ??= ensureExecuteWorkerdBinary({
    onDownload: (url) => onStatus?.(`Downloading workerd for local execute from ${url}\u2026`)
  }).finally(() => {
    workerdAcquisition = void 0;
  });
  return workerdAcquisition;
}
function untilAborted(work, signal) {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(setupCancelled);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}
var workerdExitGraceMs = 1e3;
var savedPackageImportLocalResolveStatus = "Module imports saved packages (kody:@\u2026). Fetching stamped package modules for local workerd bundling (no cloud kody.execute defer).";
var localExecutePackageGraphResolveStatus = "Fetching local-execute package graph (gateway-fetch shim + any stamped kody:@ modules).";
async function runLocalExecute(input) {
  assertNodeEngine(localExecuteNodeEngine);
  assertTokenSafeApiUrl(input.apiUrl);
  const setupStartedAt = /* @__PURE__ */ new Date();
  const setupStartedMs = performance.now();
  const cancelledDuringSetup = () => buildLocalExecuteResult({
    sandbox: { error: cancelledError },
    startedAt: setupStartedAt,
    endedAt: /* @__PURE__ */ new Date(),
    conversationId: input.conversationId
  });
  if (input.signal?.aborted) return cancelledDuringSetup();
  let code;
  if (input.modulePath !== void 0) {
    const bundled = await bundleLocalUserModuleWithInputs(input.modulePath);
    if (bundled.wasmModules.length > 0) {
      throw new BundleError(
        `Could not bundle ${input.modulePath}: WebAssembly is only available through a published package; import one that uses it.`,
        []
      );
    }
    code = bundled.code;
  } else {
    const stripped = await stripLocalUserModuleTypes(input.code);
    if ("syntaxError" in stripped) {
      return buildLocalExecuteResult({
        sandbox: { error: stripped.syntaxError },
        startedAt: setupStartedAt,
        endedAt: /* @__PURE__ */ new Date(),
        conversationId: input.conversationId
      });
    }
    code = stripped.code;
  }
  const client = {
    apiUrl: input.apiUrl,
    token: input.token,
    fetchFn: input.fetchFn,
    ...input.org ? { org: input.org } : {}
  };
  let credentials = input.credentials;
  let pinnedCredentials;
  if (credentials) {
    const supported = await untilAborted(
      (async () => {
        const session = await openCapabilityProxySession(client);
        assertCredentialCallMapSupported(session, input);
      })(),
      input.signal
    );
    if (supported === setupCancelled) return cancelledDuringSetup();
  }
  const savedPackageImports = await listSavedPackageImports(code);
  const importsSavedPackages = savedPackageImports.length > 0;
  input.onStatus?.(
    importsSavedPackages ? savedPackageImportLocalResolveStatus : localExecutePackageGraphResolveStatus
  );
  if (input.signal?.aborted) return cancelledDuringSetup();
  const graphStartedMs = performance.now();
  const graphCache = input.packageGraphCache?.(savedPackageImports);
  const cachedGraph = graphCache?.get();
  const packageGraph = await untilAborted(
    resolveLocalPackageGraph({
      ...client,
      code,
      conversationId: input.conversationId,
      ...cachedGraph ? { cached: cachedGraph } : {},
      ...input.depResolve ? { depResolve: input.depResolve } : {},
      ...input.packageRoot ? { packageRoot: input.packageRoot } : {},
      onStatus: input.onStatus
    }),
    input.signal
  );
  if (packageGraph === setupCancelled) return cancelledDuringSetup();
  if (packageGraph.revision && !packageGraph.reused) {
    graphCache?.set(packageGraph);
  }
  const packageGraphMs = performance.now() - graphStartedMs;
  const packageGraphCacheMiss = packageGraph.reused ? void 0 : !graphCache ? "no_cache" : !packageGraph.revision ? "no_revision" : cachedGraph ? "revision_changed" : "no_entry";
  if (credentials) {
    const entryBinding = packageGraph.imports.map((specifier) => packageGraph.packageIdsByImport?.[specifier]).map(
      (packageId) => packageId ? packageGraph.packageBindings?.[packageId] : void 0
    ).find((binding) => binding !== void 0);
    input.onStatus?.("Checking --credential picks against CapabilityProxy\u2026");
    const preflight = await untilAborted(
      checkCredentialCallMap({
        ...client,
        credentials,
        conversationId: input.conversationId,
        ...entryBinding ? { packageId: entryBinding } : {}
      }),
      input.signal
    );
    if (preflight === setupCancelled) return cancelledDuringSetup();
    credentials = preflight.credentials ?? credentials;
    pinnedCredentials = preflight.credentials;
    for (const warning of preflight.warnings) {
      input.onStatus?.(warning);
    }
  }
  const workerdPath = input.workerdPath ?? await untilAborted(acquireWorkerdBinary(input.onStatus), input.signal);
  if (workerdPath === setupCancelled) return cancelledDuringSetup();
  const runSecret = randomBytes(32).toString("hex");
  const workDir = await mkdtemp(join(tmpdir(), "kody-local-"));
  let child;
  let bridge;
  const stopWorkerd = () => child?.kill("SIGKILL");
  input.signal?.addEventListener("abort", stopWorkerd, { once: true });
  const cancelled = () => finish({ error: cancelledError });
  const releaseSignals = cleanupOnSignal(() => {
    stopWorkerd();
    rmSync(workDir, { recursive: true, force: true });
  });
  const startedAt = /* @__PURE__ */ new Date();
  const finish = (sandbox) => buildLocalExecuteResult({
    sandbox,
    startedAt,
    endedAt: /* @__PURE__ */ new Date(),
    conversationId: input.conversationId
  });
  try {
    const mockFetchGateway = await resolveMockFetchGateway({
      target: input.target ?? "prod",
      packageRoot: input.packageRoot,
      passthroughHosts: input.passthroughHosts,
      allowPrivateNetwork: input.allowPrivateNetwork,
      onStatus: input.onStatus
    });
    const startFs = input.hostFs?.();
    const hostFs = input.hostFs && startFs && (startFs.mounts.length > 0 || startFs.grantRoots.length > 0) ? input.hostFs : void 0;
    const folderAsks = /* @__PURE__ */ new Map();
    const authorizeFolder = async (mount) => {
      let ask = folderAsks.get(mount.name);
      if (!ask) {
        ask = callCapabilityProxy({
          ...client,
          path: ["kody", "fs", "authorize"],
          args: [{ capability: mount.name }],
          conversationId: input.conversationId,
          signal: input.signal
        }).then(
          () => void 0,
          (error) => {
            folderAsks.delete(mount.name);
            throw new FsAccessError(
              "EACCES",
              error instanceof Error ? error.message : String(error)
            );
          }
        );
        folderAsks.set(mount.name, ask);
      }
      await ask;
    };
    bridge = await startLocalRuntimeBridge({
      runSecret,
      forwardCall: async (call, signal) => {
        if (call.path.length === 3 && call.path[0] === "kody" && call.path[1] === "fs" && call.path[2] === "authorize") {
          throw new Error(
            "kody.fs.authorize is internal; use node:fs on the folder and Kody is asked for you. (invalid_request)"
          );
        }
        if (call.path.length === 3 && call.path[0] === "kody" && call.path[1] === "lan" && call.path[2] === "authorize") {
          throw new Error(
            "kody.lan.authorize is internal; fetch the address and Kody is asked for you. (invalid_request)"
          );
        }
        if (call.path.length === 3 && call.path[0] === "kody" && call.path[1] === "command" && call.path[2] === "authorize") {
          throw new Error(
            "kody.command.authorize is internal; call kody.command.run or kody.command.start. (invalid_request)"
          );
        }
        const hostCommands = input.hostCommands;
        if (hostCommands && call.path.length === 3 && call.path[0] === "kody" && call.path[1] === "command" && call.path[2] !== "authorize") {
          return await hostCommands({
            name: call.path[2],
            args: call.args[0],
            signal,
            authorize: async (authorizeInput) => {
              await callCapabilityProxy({
                ...client,
                path: ["kody", "command", "authorize"],
                args: [authorizeInput],
                conversationId: input.conversationId,
                signal
              });
            }
          });
        }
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
          conversationId: input.conversationId,
          ...credentials !== void 0 ? { credentials } : {},
          signal
        });
      },
      ...input.egress?.lan?.length || input.egress?.askWholeLan ? {
        authorizeLan: async (lan) => {
          if (lan.capability !== wholeLanCapabilityName && input.lanStillCovers && !await input.lanStillCovers(lan)) {
            throw new Error(
              `This machine no longer allows ${lan.host}:${lan.port} for local network destination "${lan.capability}". (machine_capability_off)`
            );
          }
          await callCapabilityProxy({
            ...client,
            path: ["kody", "lan", "authorize"],
            args: [lan],
            conversationId: input.conversationId,
            signal: input.signal
          });
        }
      } : {},
      ...hostFs ? {
        forwardHostFs: async (body) => await handleHostFsRequest(
          { ...hostFs(), authorize: authorizeFolder },
          body
        )
      } : {},
      forwardGatewayFetchStream: async ({ request, response: response2, signal }) => {
        await forwardLocalGatewayFetchStream({
          request,
          response: response2,
          signal,
          client,
          ...pinnedCredentials ? { pinnedCredentials } : {},
          ...mockFetchGateway ? { mockFetchGateway } : {}
        });
      }
    });
    const files = { entry: "entry.js", user: "main.js", runtime: "runtime.js" };
    let packageModules = await writePackageModuleFiles2(workDir, packageGraph);
    let gatewayFetchShimModules = packageGraph.modules.map((module) => module.name).filter((name) => name === localExecuteGatewayFetchShimModuleName);
    if (mockFetchGateway) {
      const installed = await installMockFetchShimModules({
        workDir,
        packageModules
      });
      packageModules = installed.packageModules;
      gatewayFetchShimModules = installed.sideEffectModules;
    }
    if (hostFs) {
      const routeRoots = [
        .../* @__PURE__ */ new Set([
          ...startFs.mounts.map((mount) => mount.path),
          ...startFs.grantRoots
        ])
      ];
      await writeFile2(
        join(workDir, hostFsShimModules[0].file),
        createHostFsSource()
      );
      await writeFile2(
        join(workDir, hostFsShimModules[1].file),
        createHostFsPromisesSource({ routeRoots })
      );
      packageModules = [...packageModules, ...hostFsShimModules];
    }
    await writeFile2(
      join(workDir, files.entry),
      createLocalEntrySource({
        sideEffectModules: gatewayFetchShimModules,
        ...hostFs ? { hostFsModule: hostFsShimModules[1].name } : {},
        ...packageGraph.modules.some(
          (module) => module.name === localExecuteGatewayFetchShimModuleName
        ) ? { packageRuntimeModule: localExecuteGatewayFetchShimModuleName } : {}
      })
    );
    await writeFile2(join(workDir, files.user), code);
    await writeFile2(
      join(workDir, files.runtime),
      createLocalRuntimeModuleSource()
    );
    await writeFile2(
      join(workDir, localWorkerModuleNames.runtimeFlatAlias),
      createRuntimeFlatAliasSource()
    );
    const egressPolicy = input.egress ?? localExecuteEgressPolicy(input.allowPrivateNetwork);
    await writeFile2(
      join(workDir, egressGateModuleName),
      createEgressGateSource()
    );
    const configPath = join(workDir, "config.capnp");
    await writeFile2(
      configPath,
      createWorkerdConfig({
        bridgePort: bridge.port,
        files,
        packageModules,
        allowPrivateNetwork: egressNeedsPrivateNetwork(egressPolicy),
        egress: { policy: egressPolicy, gateFile: egressGateModuleName }
      })
    );
    const env = {
      ...process.env,
      [runSecretEnvVar]: runSecret
    };
    delete env[apiTokenEnvVar];
    if (input.signal?.aborted) return cancelled();
    child = spawn(workerdPath, ["serve", configPath, "--control-fd=3"], {
      cwd: workDir,
      env,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const workerdPid = child.pid;
    if (workerdPid !== void 0 && input.workerTracker) {
      const tracker = input.workerTracker;
      tracker.started({ pid: workerdPid, configPath });
      child.once("exit", () => tracker.exited(workerdPid));
    }
    const workerd = watchWorkerd(child);
    const started = await workerd.listening;
    if (input.signal?.aborted) return cancelled();
    if ("exitDetail" in started) {
      return finish({
        error: `Local execute could not load the module${started.exitDetail}`
      });
    }
    let response;
    const executeStartedMs = performance.now();
    try {
      response = await postToWorkerd({
        port: started.port,
        runSecret,
        body: JSON.stringify(
          input.params === void 0 ? {} : { params: input.params }
        )
      });
    } catch (error) {
      if (input.signal?.aborted) return cancelled();
      const exitDetail = await Promise.race([
        workerd.exited,
        delay(workerdExitGraceMs, null)
      ]);
      if (exitDetail !== null)
        throw new Error(`workerd exited during the run${exitDetail}`);
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Local execute run failed (${reason}).${workerd.stderr()}`
      );
    }
    input.onTiming?.({
      packageGraphMs: Math.round(packageGraphMs),
      packageGraphCached: packageGraph.reused === true,
      packageGraphCacheMiss,
      setupMs: Math.round(executeStartedMs - setupStartedMs),
      executeMs: Math.round(performance.now() - executeStartedMs)
    });
    if (response.status !== 200) {
      throw new Error(
        `Local execute runtime returned HTTP ${response.status}.${workerd.stderr()}`
      );
    }
    return finish(JSON.parse(response.body));
  } finally {
    input.signal?.removeEventListener("abort", stopWorkerd);
    releaseSignals();
    stopWorkerd();
    await bridge?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child?.once("exit", resolve));
    }
    await rm2(workDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100
    });
  }
}
async function writePackageModuleFiles2(workDir, graph) {
  return await writePackageModuleFiles(workDir, graph, writeFile2, join);
}
function buildLocalExecuteResult(input) {
  const { sandbox } = input;
  const logs = sandbox.logs ?? [];
  const base = {
    ...input.conversationId !== void 0 ? { conversationId: input.conversationId } : {},
    timing: {
      startedAt: input.startedAt.toISOString(),
      endedAt: input.endedAt.toISOString(),
      durationMs: input.endedAt.getTime() - input.startedAt.getTime()
    }
  };
  if (sandbox.error !== void 0) {
    const message = typeof sandbox.error === "string" ? sandbox.error : sandbox.error.message;
    return {
      content: [{ type: "text", text: `Error: ${message}` }],
      structuredContent: {
        ...base,
        returnedBytes: 0,
        error: sandbox.error,
        logs
      },
      isError: true
    };
  }
  const text = typeof sandbox.result === "string" ? sandbox.result : JSON.stringify(sandbox.result, null, 2) ?? "undefined";
  const serialized = typeof sandbox.result === "string" ? sandbox.result : JSON.stringify(sandbox.result) ?? "undefined";
  return {
    content: [{ type: "text", text }],
    structuredContent: {
      ...base,
      returnedBytes: Buffer.byteLength(serialized),
      result: sandbox.result,
      logs
    },
    isError: false
  };
}
function cleanupOnSignal(cleanup) {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const release = () => {
    for (const signal of signals) process.off(signal, handler);
  };
  const handler = (signal) => {
    release();
    cleanup();
    raiseSignal(signal);
  };
  for (const signal of signals) process.once(signal, handler);
  return release;
}
function watchWorkerd(child) {
  let stderrText = "";
  child.stderr?.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });
  child.stdout?.resume();
  const stderr = () => {
    const trimmed = redact(stderrText.trim());
    return trimmed ? `
${trimmed}` : "";
  };
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      resolve(` (workerd exit ${signal ?? code})${stderr()}`);
    });
  });
  const listening = new Promise(
    (resolve, reject) => {
      const control = child.stdio[3];
      let buffered = "";
      const timer = setTimeout(() => {
        reject(
          new WorkerdEnvironmentError(
            `workerd did not start within ${workerdStartTimeoutMs / 1e3}s.${stderr()}`
          )
        );
      }, workerdStartTimeoutMs);
      control?.on("data", (chunk) => {
        buffered += chunk.toString("utf8");
        for (const line of buffered.split("\n")) {
          const port = parseListenPort(line);
          if (port !== null) {
            clearTimeout(timer);
            resolve({ port });
          }
        }
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(
          new WorkerdEnvironmentError(
            `Could not start workerd: ${error.message}`,
            { cause: error }
          )
        );
      });
      void exited.then((exitDetail) => {
        clearTimeout(timer);
        resolve({ exitDetail });
      });
    }
  );
  return { listening, exited, stderr };
}
function parseListenPort(line) {
  if (!line.trim()) return null;
  try {
    const event = JSON.parse(line);
    return event.event === "listen" && event.socket === "http" && typeof event.port === "number" ? event.port : null;
  } catch {
    return null;
  }
}
function postToWorkerd(input) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: input.port,
        method: "POST",
        path: "/",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(input.body),
          [runSecretHeader]: input.runSecret
        }
      },
      (response) => {
        readBody(response).then(
          (body) => resolve({ status: response.statusCode ?? 0, body }),
          reject
        );
      }
    );
    request.on("error", reject);
    request.end(input.body);
  });
}
function assertCredentialCallMapSupported(session, input) {
  if (!input.credentials) return;
  if (sessionSupportsCredentialCallMap(session.features)) return;
  throw new Error(missingCredentialCallMapFeatureMessage());
}
async function readBody(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
export {
  buildLocalExecuteResult,
  hasSavedPackageImports,
  listSavedPackageImports,
  localExecutePackageGraphResolveStatus,
  localPackageGraphPlatformIssueUrl,
  runLocalExecute,
  savedPackageImportLocalResolveStatus
};
