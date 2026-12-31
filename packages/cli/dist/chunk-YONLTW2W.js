import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  describeNetworkError
} from "./chunk-XGSAJ47H.js";

// src/workerd-binary.ts
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { get as httpsGet } from "node:https";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
var workerdVersion = "1.20260815.1";
var workerdAssetDigests = {
  "linux-64": "05099ec6f50832fcbc327490e5a971d682c97231fb01943b61726db07677e559",
  "linux-arm64": "0331597b53771170df2ab8344d9ae81d38bad4959e47152dd86592eedd9264c7",
  "darwin-64": "752ec91c01dfc44d660de6e3a654879cfc1277caa7f3c5312871c608c4c2d6df",
  "darwin-arm64": "c189fc08f691739c37d8784945e943e33b66cbd4e14635a061fe516dc95f2b39",
  "windows-64": "49a0c1247da0c2a085717926f8c3e63ed3ff0df1c6a6fc5eebb22309dab630f1"
};
var workerdDownloadIdleTimeoutMs = 6e4;
var WorkerdDownloadStalledError = class extends Error {
};
var WorkerdDownloadNetworkError = class extends Error {
};
function isRetryableWorkerdDownloadStatus(status) {
  return status >= 500 || status === 403 || status === 429;
}
var workerdDownloadAttempts = 5;
var workerdDownloadRetryDelayMs = 1e3;
var WorkerdEnvironmentError = class extends Error {
};
async function ensureExecuteWorkerdBinary(input) {
  try {
    return await ensureWorkerdBinary(input);
  } catch (error) {
    throw new WorkerdEnvironmentError(
      error instanceof Error ? error.message : String(error),
      { cause: error }
    );
  }
}
function workerdTargetFor(platform = process.platform, arch = process.arch) {
  const os = platform === "linux" ? "linux" : platform === "darwin" ? "darwin" : platform === "win32" ? "windows" : null;
  const cpu = arch === "x64" ? "64" : arch === "arm64" ? "arm64" : null;
  if (!os || !cpu) {
    throw new Error(
      `Local workerd supports Linux, macOS, and Windows on x64 or arm64 (this machine is ${platform}-${arch}).`
    );
  }
  if (os === "windows") return "windows-64";
  return `${os}-${cpu}`;
}
function workerdAssetUrl(target, version = workerdVersion) {
  return `https://github.com/cloudflare/workerd/releases/download/v${version}/workerd-${target}.gz`;
}
function userCacheDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.KODY_CACHE_DIR) return env.KODY_CACHE_DIR;
  if (platform === "darwin") return join(home, "Library", "Caches", "kody");
  if (platform === "win32")
    return join(
      env.LOCALAPPDATA || join(home, "AppData", "Local"),
      "kody",
      "cache"
    );
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "kody");
}
function cachedWorkerdPath(cacheDir, target) {
  return join(
    cacheDir,
    "workerd",
    `${workerdVersion}-${target}`,
    target.startsWith("windows-") ? "workerd.exe" : "workerd"
  );
}
async function ensureWorkerdBinary(input = {}) {
  const env = input.env ?? process.env;
  if (env.KODY_WORKERD_PATH) return env.KODY_WORKERD_PATH;
  const target = input.target ?? workerdTargetFor();
  const binaryPath = cachedWorkerdPath(
    input.cacheDir ?? userCacheDir(env),
    target
  );
  if (existsSync(binaryPath)) return binaryPath;
  if (input.offline) {
    throw new Error(
      "workerd is not cached and cannot be downloaded offline. Set KODY_WORKERD_PATH to a local workerd binary, or run without --offline first."
    );
  }
  const url = workerdAssetUrl(target);
  const download = () => {
    input.onDownload?.(url);
    return downloadVerifiedGzip({
      url,
      sha256: workerdAssetDigests[target],
      destination: binaryPath,
      fetchFn: input.fetchFn ?? http1Fetch,
      idleTimeoutMs: input.idleTimeoutMs
    });
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      await download();
      break;
    } catch (error) {
      const retryable = error instanceof WorkerdDownloadStalledError || error instanceof WorkerdDownloadNetworkError;
      if (!retryable) throw error;
      if (attempt >= workerdDownloadAttempts) {
        const ErrorClass = error instanceof WorkerdDownloadStalledError ? WorkerdDownloadStalledError : WorkerdDownloadNetworkError;
        throw new ErrorClass(
          `Downloading workerd for local execute failed ${attempt} times: ${error.message} Check the network, or set KODY_WORKERD_PATH to a local workerd binary.`
        );
      }
      await new Promise(
        (resolve) => setTimeout(
          resolve,
          (input.retryDelayMs ?? workerdDownloadRetryDelayMs) * 2 ** (attempt - 1)
        )
      );
    }
  }
  return binaryPath;
}
function http1Fetch(url, init, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const href = url instanceof Request ? url.url : String(url);
    const request = httpsGet(
      href,
      {
        signal: init?.signal ?? void 0,
        headers: { "user-agent": "kody-cli" }
      },
      (response) => {
        const status = response.statusCode ?? 502;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location) {
          response.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`too many redirects from ${href}`));
            return;
          }
          resolve(http1Fetch(new URL(location, href), init, redirectsLeft - 1));
          return;
        }
        resolve(
          new Response(Readable.toWeb(response), {
            status
          })
        );
      }
    );
    request.on("error", reject);
  });
}
async function downloadVerifiedGzip(input) {
  const idleTimeoutMs = input.idleTimeoutMs ?? workerdDownloadIdleTimeoutMs;
  const abort = new AbortController();
  let idle;
  const stalled = () => new WorkerdDownloadStalledError(
    `no bytes arrived from ${input.url} for ${Math.round(idleTimeoutMs / 1e3)}s.`
  );
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => abort.abort(stalled()), idleTimeoutMs);
  };
  const stopIdle = () => clearTimeout(idle);
  touch();
  try {
    await fetchAndWrite({ ...input, signal: abort.signal, touch, stopIdle });
  } catch (error) {
    if (abort.signal.aborted) throw abort.signal.reason;
    throw error;
  } finally {
    stopIdle();
  }
}
async function fetchAndWrite(input) {
  let response;
  try {
    response = await input.fetchFn(input.url, { signal: input.signal });
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason;
    throw new WorkerdDownloadNetworkError(
      `Could not download workerd from ${input.url} (${describeNetworkError(error)}).`
    );
  }
  if (!response.ok || !response.body) {
    const ErrorClass = isRetryableWorkerdDownloadStatus(response.status) ? WorkerdDownloadNetworkError : Error;
    throw new ErrorClass(
      `Could not download workerd from ${input.url} (HTTP ${response.status}).`
    );
  }
  await mkdir(dirname(input.destination), { recursive: true });
  const gzipPath = `${input.destination}.${process.pid}.gz`;
  const partialPath = `${input.destination}.${process.pid}.partial`;
  const hash = createHash("sha256");
  const hashing = new Transform({
    transform(chunk, _encoding, callback) {
      input.touch();
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  const body = Readable.fromWeb(
    response.body
  );
  const gzipFile = createWriteStream(gzipPath);
  let firstFailure = null;
  body.once("error", () => {
    firstFailure ??= "body";
  });
  gzipFile.once("error", () => {
    firstFailure ??= "write";
  });
  try {
    try {
      await pipeline(body, hashing, gzipFile, { signal: input.signal });
    } catch (error) {
      if (input.signal.aborted) throw input.signal.reason;
      if (firstFailure === "write") throw error;
      throw new WorkerdDownloadNetworkError(
        `Downloading workerd from ${input.url} broke off (${describeNetworkError(error)}).`
      );
    }
    input.stopIdle();
    const digest = hash.digest("hex");
    if (digest !== input.sha256) {
      throw new Error(
        `workerd download from ${input.url} failed verification (sha256 ${digest}, expected ${input.sha256}).`
      );
    }
    await pipeline(
      createReadStream(gzipPath),
      createGunzip(),
      createWriteStream(partialPath)
    );
    await chmod(partialPath, 493);
    try {
      await rename(partialPath, input.destination);
    } catch (error) {
      if (!existsSync(input.destination)) throw error;
    }
  } finally {
    await rm(gzipPath, { force: true });
    await rm(partialPath, { force: true });
  }
}

export {
  workerdVersion,
  WorkerdDownloadStalledError,
  WorkerdDownloadNetworkError,
  WorkerdEnvironmentError,
  ensureExecuteWorkerdBinary,
  workerdTargetFor,
  workerdAssetUrl,
  userCacheDir,
  cachedWorkerdPath,
  ensureWorkerdBinary,
  downloadVerifiedGzip
};
