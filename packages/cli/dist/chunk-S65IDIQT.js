import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  uploadedMessage
} from "./chunk-HK4AN7IP.js";
import {
  createKodyIgnoreMatcher,
  listPackageCheckPaths
} from "./chunk-LQLEFN7F.js";
import {
  packageGitEnv
} from "./chunk-JCF2MU6I.js";
import {
  assetBuildDirectory
} from "./chunk-4AIY5PXU.js";
import {
  cliApiHeaders,
  parseRetryAfterMs,
  publishBuilderVersion
} from "./chunk-JKEQPHZU.js";
import {
  readRateLimit
} from "./chunk-KAHVE5CQ.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";

// ../shared/src/build-contract.ts
function buildTargetKey(target) {
  return JSON.stringify([
    target.kind,
    target.bundleKind,
    target.artifactName ?? null,
    target.entryPoint
  ]);
}
function targetManifest(targets) {
  return JSON.stringify(targets.map(buildTargetKey).sort());
}
function checkBuildRequest(value, job) {
  const request = value;
  if (!request || request.version !== 1 || request.packageId !== job.packageId || request.commit !== job.commit || request.assetDirectory !== (job.assetDirectory ?? null) || typeof request.targetsSha256 !== "string" || !/^[a-f0-9]{64}$/.test(request.targetsSha256))
    throw new Error("Unsupported or mismatched Kody build request.");
}

// ../shared/src/pinned-git-file.ts
async function resolvePinnedGitFiles(entries, input) {
  const resolved = [...entries];
  let pending = entries.flatMap(
    (entry, index) => entry.type === "symlink" ? [{ index, walk: followLink(entry, input), path: "" }] : []
  );
  let found = /* @__PURE__ */ new Map();
  while (pending.length) {
    const next = [];
    const paths = /* @__PURE__ */ new Set();
    for (let i = 0; i < pending.length; i += 6) {
      const group = pending.slice(i, i + 6);
      const steps = await Promise.all(
        group.map(({ walk, path: path2 }) => walk.next(found.get(path2) ?? null))
      );
      for (const [offset, step] of steps.entries()) {
        const state = group[offset];
        if (step.done) resolved[state.index] = step.value;
        else {
          state.path = step.value;
          paths.add(step.value);
          next.push(state);
        }
      }
    }
    if (paths.size) found = await input.lookup(paths);
    pending = next;
  }
  return resolved;
}
async function* followLink(entry, input) {
  const directory = entry.path.split("/").slice(0, -1);
  const pending = [];
  let links = 0;
  let target;
  function fail(reason) {
    const destination = target === void 0 ? "has a target" : `points to "${target}",`;
    throw input.invalid(
      `Tracked symlink "${entry.path}" ${destination} which is ${reason}. Commit the file it points to or list the symlink in .kodyignore.`
    );
  }
  async function expand(link) {
    if (++links > 40 || (link.size ?? 0) > 4096)
      fail("a circular or excessively long link");
    const blob = await input.readTarget(link);
    if (blob.size > 4096) fail("an excessively long link");
    const bytes = await blob.arrayBuffer();
    let next;
    try {
      next = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true
      }).decode(bytes);
    } catch {
      fail("not valid UTF-8");
    }
    if (links === 1) target = next;
    if (!next || next.includes("\0")) fail("an invalid target");
    if (next.startsWith("/")) fail("outside the repo");
    pending.push(...next.split("/").reverse());
  }
  await expand(entry);
  while (pending.length) {
    const part = pending.pop();
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!directory.pop()) fail("outside the repo");
      continue;
    }
    if (part === ".git") fail("outside the repo");
    const current = yield [...directory, part].join("/");
    if (!current) fail("missing from the commit");
    if (current.type === "symlink") {
      await expand(current);
    } else if (current.type === "tree") {
      directory.push(part);
    } else {
      if (current.type === "gitlink") fail("a submodule");
      if (pending.length) fail("not a directory");
      return current;
    }
  }
  return fail("a directory");
}

// src/local-publish-build.ts
import { execFile } from "node:child_process";
import { createHash as createHash2 } from "node:crypto";
import { mkdtemp as mkdtemp2, readFile as readFile2, rm as rm2 } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

// src/publish-builder-artifact.ts
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// ../shared/src/publish-builder-artifact.ts
var publishBuilderDiscoveryPath = "/v1/publish-builders/v3/current.json";
var publishBuilderDigestPattern = /^[a-f0-9]{64}$/;
function publishBuilderArtifactPath(digest) {
  return `/v1/publish-builders/v3/${digest}.bin`;
}

// src/publish-builder-artifact.ts
var maxArtifactBytes = 24 * 1024 * 1024;
var maxUnpackedBytes = 64 * 1024 * 1024;
var wasmNamePattern = /^[a-zA-Z0-9_-]+\.wasm$/;
var PublishBuilderNotFoundError = class extends Error {
  constructor() {
    super("The advertised publish builder is not yet available (HTTP 404).");
  }
};
function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
async function extractPublishBuilder(bytes, directory) {
  const artifact = JSON.parse(
    gunzipSync(bytes, { maxOutputLength: maxUnpackedBytes }).toString("utf8")
  );
  if (typeof artifact?.entry !== "string" || !artifact.wasm || typeof artifact.wasm !== "object" || Array.isArray(artifact.wasm)) {
    throw new Error("Invalid publish builder artifact.");
  }
  const wasm = Object.entries(artifact.wasm);
  if (wasm.some(
    ([name, data]) => !wasmNamePattern.test(name) || typeof data !== "string"
  )) {
    throw new Error("Invalid publish builder Wasm module.");
  }
  await writeFile(
    join(directory, "publish-builder.js"),
    artifact.entry,
    "base64"
  );
  await Promise.all(
    wasm.map(
      ([name, data]) => writeFile(join(directory, name), data, "base64")
    )
  );
  return wasm.map(([name]) => name);
}
async function readCached(path2) {
  try {
    return await readFile(path2);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
async function writeAtomic(directory, name, content) {
  await mkdir(directory, { mode: 448, recursive: true });
  const temp = await mkdtemp(join(directory, ".next-"));
  try {
    await writeFile(join(temp, name), content, { mode: 384 });
    await rename(join(temp, name), join(directory, name));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
async function readBoundedResponse(response, maxBytes) {
  if (!response.ok || !response.body) {
    throw new Error(
      `Could not download publish builder (HTTP ${response.status}).`
    );
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Publish builder download is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
function parseDigest(value) {
  if (typeof value !== "string" || !publishBuilderDigestPattern.test(value)) {
    throw new Error("Invalid advertised publish builder digest.");
  }
  return value;
}
async function offlineBuilder(directory, explicit = false) {
  const current = await readCached(join(directory, "current"));
  const fallback = { fallback: "offline" };
  if (!current) return fallback;
  const digest = current.toString("utf8");
  if (explicit && !publishBuilderDigestPattern.test(digest)) return fallback;
  const bytes = await readCached(join(directory, parseDigest(digest)));
  if (!bytes || sha256(bytes) !== digest) {
    if (explicit) return fallback;
    throw new Error("The cached publish builder does not match its digest.");
  }
  return { bytes };
}
async function resolvePublishBuilderArtifact(input) {
  const origin = new URL(input.apiUrl).origin;
  const directory = join(
    input.cacheDir ?? userCacheDir(),
    "publish-builders",
    sha256(origin)
  );
  if (input.mode === "offline-check") return offlineBuilder(directory, true);
  const fetchFn = input.fetchFn ?? fetch;
  const get = (path2, timeout) => fetchFn(new URL(path2, origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(timeout)
  });
  let digest;
  if (input.digest !== void 0) {
    digest = parseDigest(input.digest);
  } else {
    let response;
    try {
      response = await get(publishBuilderDiscoveryPath, 5e3);
    } catch (error) {
      if (input.mode === "publish") throw error;
      return offlineBuilder(directory);
    }
    if (response.status === 404) return { fallback: "old-server" };
    const descriptor = JSON.parse(
      (await readBoundedResponse(response, 1024)).toString("utf8")
    );
    digest = parseDigest(descriptor?.digest);
    if (input.mode === "publish") {
      throw new Error(
        "Kody did not pin a builder digest for this publish. Request a fresh build and try again."
      );
    }
  }
  let bytes = await readCached(join(directory, digest));
  if (!bytes || sha256(bytes) !== digest) {
    const response = await get(publishBuilderArtifactPath(digest), 6e4);
    if (input.mode === "publish" && response.status === 404) {
      await response.body?.cancel();
      throw new PublishBuilderNotFoundError();
    }
    bytes = await readBoundedResponse(response, maxArtifactBytes);
    if (sha256(bytes) !== digest) {
      throw new Error(
        "The downloaded publish builder does not match its advertised digest."
      );
    }
    await writeAtomic(directory, digest, bytes);
  }
  await writeAtomic(directory, "current", digest);
  return { bytes };
}

// src/local-publish-build.ts
var execFileAsync = promisify(execFile);
var gitMissingMessage = "Publish builds need git, and this machine has none on PATH. Install git, or publish on Kody cloud with `--context cloud`.";
var publishBuildChunkBytes = 4 * 1024 * 1024;
var publishBuildUploadConcurrency = 4;
function sha256Hex(bytes) {
  return createHash2("sha256").update(bytes).digest("hex");
}
function builderWorkerdConfig(input) {
  const wasm = input.wasmModules.map(
    (name) => `    (name = ${JSON.stringify(name)}, wasm = embed ${JSON.stringify(name)}),`
  ).join("\n");
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .builder) ],
  sockets = [ (name = "http", address = "127.0.0.1:0", http = (), service = "main") ],
);

const builder :Workerd.Worker = (
  modules = [
    (name = "publish-builder.js", esModule = embed "publish-builder.js"),
${wasm}
  ],
  compatibilityDate = "2026-04-16",
  compatibilityFlags = ["nodejs_compat"],
);
`;
}
async function loadPublishBuilder(input) {
  const { fileURLToPath } = await import("node:url");
  const artifact = input ? await resolvePublishBuilderArtifact(input) : void 0;
  const override = input === void 0 ? process.env.KODY_PUBLISH_BUILDER_DIR : void 0;
  if (artifact && "fallback" in artifact) {
    const reason = artifact.fallback === "offline" ? "offline with no cached builder" : "the server does not advertise a publish builder";
    (input?.log ?? console.error)(
      `Using the embedded v3 publish builder because ${reason}.`
    );
  }
  const workDir = await mkdtemp2(path.join(tmpdir(), "kody-publish-builder-"));
  try {
    let wasmModules;
    if (override) {
      const { copyFile, readdir } = await import("node:fs/promises");
      const wasmDir = path.join(override, "publish-builder-wasm");
      wasmModules = await readdir(wasmDir).catch(() => []);
      await copyFile(
        path.join(override, "publish-builder.js"),
        path.join(workDir, "publish-builder.js")
      );
      await Promise.all(
        wasmModules.map(
          (name) => copyFile(path.join(wasmDir, name), path.join(workDir, name))
        )
      );
    } else {
      const bytes = artifact && "bytes" in artifact ? artifact.bytes : await readFile2(
        path.join(
          path.dirname(fileURLToPath(import.meta.url)),
          "publish-builder-v3.bin"
        )
      ).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return readFile2(
          new URL("../publish-builder-fallback/v3.bin", import.meta.url)
        );
      });
      wasmModules = await extractPublishBuilder(bytes, workDir);
    }
    return await startPublishBuilder({
      wasmModules,
      workDir,
      offline: input?.mode === "offline-check",
      ...input?.onOutput ? { onOutput: input.onOutput } : {}
    });
  } catch (error) {
    await rm2(workDir, { recursive: true, force: true });
    throw error;
  }
}
function decodeBuilderTarget(entry) {
  return {
    target: entry.target,
    mainModule: entry.mainModule,
    modules: Object.fromEntries(
      Object.entries(entry.modules).map(([modulePath, base64]) => [
        modulePath,
        new Uint8Array(Buffer.from(base64, "base64"))
      ])
    )
  };
}
function formatBuilderTransportError(error, stderr) {
  const parts = [];
  if (error instanceof Error) {
    parts.push(error.message);
    const cause = error.cause;
    if (cause instanceof Error && cause.message && cause.message !== error.message) {
      parts.push(cause.message);
    } else if (typeof cause === "string" && cause) {
      parts.push(cause);
    }
  } else {
    parts.push(String(error));
  }
  const detail = parts.join(": ");
  const trimmedStderr = stderr.trim();
  return trimmedStderr ? `The local publish builder stopped: ${detail}
${trimmedStderr}` : `The local publish builder stopped: ${detail}`;
}
function postPublishBuilderRequest(input) {
  return new Promise((resolvePromise, rejectPromise) => {
    const payloadBuffer = Buffer.from(input.payload, "utf8");
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: input.port,
        path: "/",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(payloadBuffer.byteLength)
        }
      },
      (res) => {
        res.setTimeout(0);
        res.setEncoding("utf8");
        let buffer = "";
        let files = null;
        const targets = [];
        let done = false;
        let settled = false;
        const finishError = (err) => {
          if (settled) return;
          settled = true;
          rejectPromise(err);
        };
        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          const event = JSON.parse(trimmed);
          if (event.type === "files") {
            files = event.files;
          } else if (event.type === "target") {
            targets.push(decodeBuilderTarget(event));
            input.onOutput?.(
              "Built " + event.target.entryPoint + " (" + event.target.bundleKind + ")."
            );
          } else if (event.type === "error") {
            input.onOutput?.("[error] " + event.message);
            finishError(new Error(event.message));
          } else if (event.type === "done") {
            done = true;
          }
        };
        res.on("data", (chunk) => {
          if (settled) return;
          buffer += chunk;
          for (; ; ) {
            const newline = buffer.indexOf("\n");
            if (newline === -1) break;
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            try {
              handleLine(line);
            } catch (error) {
              finishError(
                new Error(
                  formatBuilderTransportError(error, input.getStderr())
                )
              );
              res.destroy();
              return;
            }
          }
        });
        res.on("end", () => {
          if (settled) return;
          try {
            if (buffer.trim()) handleLine(buffer);
          } catch (error) {
            finishError(
              new Error(formatBuilderTransportError(error, input.getStderr()))
            );
            return;
          }
          if (settled) return;
          if (!done || files === null) {
            finishError(
              new Error(
                formatBuilderTransportError(
                  new Error("builder stream ended before completion"),
                  input.getStderr()
                )
              )
            );
            return;
          }
          settled = true;
          resolvePromise({ files, targets });
        });
        res.on("error", (error) => {
          finishError(
            new Error(formatBuilderTransportError(error, input.getStderr()))
          );
        });
      }
    );
    req.setTimeout(0);
    req.on("error", (error) => {
      rejectPromise(
        new Error(formatBuilderTransportError(error, input.getStderr()))
      );
    });
    req.end(payloadBuffer);
  });
}
async function startPublishBuilder(input) {
  const { writeFile: writeFile2 } = await import("node:fs/promises");
  const { ensureWorkerdBinary } = await import("./workerd-binary-34DGNZ64.js");
  const { startWorkerd } = await import("./workerd-process-FSZBYDMD.js");
  const { wasmModules, workDir, onOutput } = input;
  const configPath = path.join(workDir, "config.capnp");
  await writeFile2(configPath, builderWorkerdConfig({ wasmModules }));
  const workerdPath = await ensureWorkerdBinary({ offline: input.offline });
  let stderr = "";
  const workerd = await startWorkerd({
    workerdPath,
    configPath,
    cwd: workDir,
    env: { PATH: process.env.PATH ?? "" },
    onStdoutLine: (line) => onOutput?.(line),
    onStderrLine: (line) => {
      onOutput?.(line);
      stderr = `${stderr}${line}
`.slice(-4e3);
    }
  });
  const close = async () => {
    await workerd.kill();
    await rm2(workDir, { recursive: true, force: true });
  };
  return {
    publishBuilderVersion,
    close,
    async buildPublishTargets(input2) {
      return await postPublishBuilderRequest({
        port: workerd.port,
        payload: JSON.stringify(input2),
        getStderr: () => stderr,
        ...onOutput ? { onOutput } : {}
      });
    }
  };
}
async function git(cwd, args, {
  env,
  maxBuffer = 256 * 1024 * 1024
} = {}) {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      env: packageGitEnv(env),
      maxBuffer,
      encoding: "buffer"
    });
    return stdout;
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(gitMissingMessage, { cause: error });
    }
    throw error;
  }
}
async function assertCleanWorkingTree(dir) {
  const status = (await git(dir, ["status", "--porcelain"])).toString("utf8");
  if (status.trim()) {
    throw new Error(
      "Local publish builds need a clean working tree. Commit or stash your changes and try again."
    );
  }
}
async function gitText(dir, args) {
  return (await git(dir, args)).toString("utf8").trim();
}
async function pushHeadForPublish(dir, mintRemote, log = () => {
}) {
  await assertCleanWorkingTree(dir);
  const head = await gitText(dir, ["rev-parse", "HEAD"]);
  const branch = await gitText(dir, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD"
  ]).catch(() => "");
  const mergeRef = branch ? await gitText(dir, ["config", `branch.${branch}.merge`]).catch(() => "") : "";
  if (!mergeRef) {
    throw new Error(
      "Local publish builds push HEAD to its upstream branch on the package's Kody remote, and this checkout has none. Check out the branch and set its upstream (git push -u <kody remote> HEAD), then try again."
    );
  }
  const minted = await mintRemote();
  const env = gitExtraHeaderEnv(minted.git_extra_header);
  const noStoredCredential = ["-c", "credential.helper="];
  const remoteHead = (await git(
    dir,
    [...noStoredCredential, "ls-remote", minted.remote, mergeRef],
    { env }
  )).toString("utf8").split(/\s/)[0];
  if (remoteHead === head) return { head, pushed: false };
  log(`Pushing ${head.slice(0, 12)} to ${mergeRef}\u2026`);
  await git(
    dir,
    [
      ...noStoredCredential,
      "push",
      "--quiet",
      minted.remote,
      `HEAD:${mergeRef}`
    ],
    { env }
  );
  return { head, pushed: true };
}
function gitExtraHeaderEnv(header) {
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: header
  };
}
async function assertCleanCheckoutAt(dir, commit) {
  await assertCleanWorkingTree(dir);
  const head = (await git(dir, ["rev-parse", "HEAD"])).toString("utf8").trim();
  if (head !== commit) {
    throw new Error(
      `Local HEAD ${head.slice(0, 12)} is not the pushed commit ${commit.slice(0, 12)}. Push HEAD (git push) or check out ${commit.slice(0, 12)}, then try again.`
    );
  }
}
var InvalidPinnedSymlink = class extends Error {
};
async function readCommitTree(dir, commit, options) {
  const listing = (await git(dir, ["ls-tree", "-rtz", commit])).toString("utf8").split("\0").filter(Boolean);
  const entries = /* @__PURE__ */ new Map();
  for (const line of listing) {
    const tab = line.indexOf("	");
    const [mode, type, object] = line.slice(0, tab).split(" ");
    const file = line.slice(tab + 1);
    if (options.prebuiltDirectory && file.startsWith(options.prebuiltDirectory + "/"))
      throw new Error(
        "Expected an untracked assets directory matching the committed manifest."
      );
    if (!object || !type) throw new Error("Invalid Git tree listing.");
    entries.set(file, {
      path: file,
      type: mode === "120000" ? "symlink" : type === "commit" ? "gitlink" : type,
      object
    });
  }
  async function read(entry) {
    const [resolved] = await resolvePinnedGitFiles([entry], {
      lookup: async () => entries,
      async readTarget(link) {
        try {
          const bytes = await git(dir, ["cat-file", "blob", link.object], {
            maxBuffer: 4096
          });
          return new Blob([Uint8Array.from(bytes)]);
        } catch (error) {
          if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            throw new InvalidPinnedSymlink(
              `Tracked symlink "${link.path}" has an excessively long target.`,
              { cause: error }
            );
          throw error;
        }
      },
      invalid: (message) => new InvalidPinnedSymlink(message)
    });
    return git(dir, ["cat-file", "blob", resolved.object]);
  }
  const root = options.sourceRoot.replace(/^(?:\.\/|\/)+|\/+$/g, "");
  const prefix = root && root !== "." ? root + "/" : "";
  const ignorePath = prefix + ".kodyignore";
  const ignoreEntry = entries.get(ignorePath);
  const ignore = ignoreEntry && (ignoreEntry.type === "blob" || ignoreEntry.type === "symlink") ? await read(ignoreEntry) : null;
  const ignored = createKodyIgnoreMatcher(ignore?.toString("utf8"));
  const files = [];
  const buildInputs = [];
  for (const [file, entry] of entries) {
    if (entry.type !== "blob" && entry.type !== "symlink") continue;
    if (file.startsWith(prefix) && ignored?.(file.slice(prefix.length))) {
      if (options.includeBuildInputs)
        buildInputs.push({
          path: file,
          async readBytes() {
            try {
              return await read(entry);
            } catch (error) {
              if (error instanceof InvalidPinnedSymlink) return null;
              throw error;
            }
          }
        });
      continue;
    }
    files.push({
      path: file,
      bytes: file === ignorePath && ignore ? ignore : await read(entry)
    });
  }
  return { files, buildInputs };
}
function splitChunks(bytes) {
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += publishBuildChunkBytes) {
    chunks.push(bytes.subarray(offset, offset + publishBuildChunkBytes));
  }
  if (chunks.length === 0) chunks.push(new Uint8Array());
  return chunks;
}
function publishBuildUploadUrl(apiUrl, path2) {
  return new URL(path2, apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`).toString();
}
async function ticketFetch(fetchFn, ticket, suffix, init = {}, sleep = (ms, signal) => delay(ms, void 0, { signal })) {
  const signal = init.signal ?? void 0;
  const method = (init.method ?? "GET").toUpperCase();
  const replaySafe = method === "GET" && suffix === "" || method === "PUT" && suffix.startsWith("/blobs/") && !(init.body instanceof ReadableStream) || method === "POST" && suffix === "/seal" && typeof init.body === "string";
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const response = await fetchFn(`${ticket.uploadUrl}${suffix}`, {
      ...init,
      redirect: "error",
      headers: {
        ...init.headers,
        authorization: `Bearer ${ticket.ticket}`,
        ...cliApiHeaders()
      }
    });
    const body = await response.json().catch(() => null);
    if (response.ok || suffix === "/seal" && response.status === 409) {
      return { status: response.status, body: body ?? {} };
    }
    const error = body?.error;
    if (replaySafe && response.status === 503 && error?.details?.reason !== "origin_resource_limit" && attempt < 2) {
      const waitMs = parseRetryAfterMs(response.headers.get("retry-after")) ?? 1e3 * 2 ** attempt;
      signal?.throwIfAborted();
      try {
        await sleep(Math.min(waitMs, 5e3), signal);
      } catch (error2) {
        signal?.throwIfAborted();
        throw error2;
      }
      continue;
    }
    const message = error?.message ?? (typeof body?.message === "string" ? body.message : null) ?? `HTTP ${response.status}`;
    const requestId = response.headers.get("x-kody-request-id") ?? response.headers.get("x-request-id") ?? (typeof body?.request_id === "string" ? body.request_id : void 0) ?? error?.details?.request_id;
    throw Object.assign(
      new Error(
        `Publish build upload failed: ${message}${requestId ? ` (request id ${requestId})` : ""}`
      ),
      { rateLimit: readRateLimit(response, body) }
    );
  }
}
async function uploadPublishBuildChunks(fetchFn, ticket, pending, signal, onOutput) {
  const chunks = pending.entries();
  let lastUpdate = Date.now();
  let done = 0;
  let failed = false;
  const upload = async () => {
    while (!failed) {
      const next = chunks.next();
      if (next.done) return;
      const [sha, chunk] = next.value;
      try {
        await ticketFetch(fetchFn, ticket, `/blobs/${sha}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: chunk,
          ...signal ? { signal } : {}
        });
        done++;
        if (done === pending.size || Date.now() - lastUpdate >= 500) {
          lastUpdate = Date.now();
          const progress = { done, total: pending.size };
          onOutput?.(uploadedMessage(progress), progress);
        }
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(
    Array.from(
      { length: Math.min(pending.size, publishBuildUploadConcurrency) },
      upload
    )
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}
async function runLocalPublishBuild(input) {
  const fetchFn = input.fetchFn ?? fetch;
  const log = input.log ?? (() => {
  });
  if (input.prebuiltDirectory) {
    if (await gitText(input.dir, ["rev-parse", "HEAD"]) !== input.ticket.commit)
      throw new Error("Check out the requested build commit before uploading.");
  } else if (!input.freshClone) {
    await assertCleanCheckoutAt(input.dir, input.ticket.commit);
  }
  const started = Date.now();
  const { files: tree, buildInputs } = await readCommitTree(
    input.dir,
    input.ticket.commit,
    {
      sourceRoot: input.ticket.sourceRoot ?? "/",
      includeBuildInputs: Boolean(
        input.freshClone && input.plan?.assetDirectory && !input.prebuiltDirectory
      ),
      prebuiltDirectory: input.prebuiltDirectory
    }
  );
  if (input.prebuiltDirectory && assetBuildDirectory(
    tree.find((file) => file.path === "package.json")?.bytes.toString() ?? "{}"
  ) !== input.prebuiltDirectory)
    throw new Error(
      "Expected an untracked assets directory matching the committed manifest."
    );
  input.signal?.throwIfAborted();
  log(`Building ${tree.length} files at ${input.ticket.commit.slice(0, 12)}\u2026`);
  const builder = await (input.loadBuilder?.() ?? loadPublishBuilder({
    mode: "publish",
    apiUrl: input.apiUrl,
    ...input.ticket.builderDigest === void 0 ? {} : { digest: input.ticket.builderDigest },
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    ...input.log ? { log: input.log } : {},
    ...input.onOutput ? { onOutput: input.onOutput } : {}
  }));
  const { files, targets: built } = await builder.buildPublishTargets({
    files: tree.map((file) => ({
      path: file.path,
      base64: file.bytes.toString("base64")
    })),
    sourceRoot: input.ticket.sourceRoot ?? "/",
    manifestPath: input.ticket.manifestPath ?? "package.json",
    ...input.plan ? { plan: input.plan } : {},
    rootPackageId: input.ticket.packageId,
    userId: input.ticket.userId,
    baseUrl: input.apiUrl
  }).finally(() => builder.close());
  if (input.buildRequest && createHash2("sha256").update(targetManifest(built.map((entry) => entry.target))).digest("hex") !== input.buildRequest.targetsSha256)
    throw new Error(
      "The built targets do not match the requested package. Publish again from the requested commit."
    );
  const directory = input.prebuiltDirectory ?? (input.freshClone ? input.plan?.assetDirectory : null);
  if (directory) {
    const manifest = tree.find((file) => file.path === "package.json").bytes.toString();
    const { uploadGeneratedAssets } = await import("./publish-assets-OZQMHIO3.js");
    const upload = async (root) => {
      await uploadGeneratedAssets(
        root,
        directory,
        manifest,
        input.ticket,
        fetchFn,
        input.signal,
        input.onOutput
      );
    };
    if (input.prebuiltDirectory) await upload(input.dir);
    else
      await (await import("./build-assets-OBVUUCRA.js")).buildContextAssets({
        ...input.onOutput ? { onOutput: input.onOutput } : {},
        ...input.signal ? { signal: input.signal } : {},
        tree: [...tree, ...buildInputs],
        manifestSha256: input.plan.manifestSha256,
        directory,
        packageId: input.ticket.packageId,
        upload
      });
  }
  const buildMs = Date.now() - started;
  input.signal?.throwIfAborted();
  const requestInit = input.signal ? { signal: input.signal } : {};
  const status = await ticketFetch(fetchFn, input.ticket, "", requestInit);
  const uploaded = new Set(
    Array.isArray(status.body.uploaded_chunks) ? status.body.uploaded_chunks : []
  );
  const pending = /* @__PURE__ */ new Map();
  let reusedChunks = 0;
  function stageBlob(bytes) {
    const chunks = [];
    for (const chunk of splitChunks(bytes)) {
      const sha = sha256Hex(chunk);
      chunks.push(sha);
      if (uploaded.has(sha) || pending.has(sha)) {
        reusedChunks += 1;
        continue;
      }
      pending.set(sha, chunk);
    }
    return {
      sha256: sha256Hex(bytes),
      size: bytes.byteLength,
      chunks
    };
  }
  const targets = [];
  for (const entry of built) {
    const modules = {};
    for (const [modulePath, bytes] of Object.entries(entry.modules)) {
      modules[modulePath] = stageBlob(bytes);
    }
    targets.push({
      kind: entry.target.kind,
      bundleKind: entry.target.bundleKind,
      artifactName: entry.target.artifactName ?? null,
      entryPoint: entry.target.entryPoint,
      mainModule: entry.mainModule,
      modules
    });
  }
  input.signal?.throwIfAborted();
  input.onOutput?.(
    pending.size ? "Uploading " + pending.size + (pending.size === 1 ? " chunk." : " chunks.") + (reusedChunks ? " Reusing " + reusedChunks + "." : "") : "Reusing all uploaded chunks.",
    { done: 0, total: pending.size }
  );
  await uploadPublishBuildChunks(
    fetchFn,
    input.ticket,
    pending,
    input.signal,
    input.onOutput
  );
  input.signal?.throwIfAborted();
  await input.flushOutput?.();
  const sealed = await ticketFetch(fetchFn, input.ticket, "/seal", {
    ...requestInit,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      builderVersion: builder.publishBuilderVersion,
      commit: input.ticket.commit,
      files,
      targets,
      buildMs
    })
  });
  if (sealed.status === 409) {
    if (Array.isArray(sealed.body.missing_chunks)) {
      throw new Error(
        "Kody is missing some uploaded chunks (they may have expired). Run the build again; it resumes from what is already uploaded."
      );
    }
    const error = sealed.body.error;
    throw new Error(
      `Publish build seal failed: ${error?.message ?? "HTTP 409"}`
    );
  }
  return {
    buildId: input.ticket.buildId,
    commit: input.ticket.commit,
    targets: targets.length,
    uploadedChunks: pending.size,
    reusedChunks,
    buildMs
  };
}
function contextCloneGitEnv(token) {
  const password = token.split("?expires=")[0] ?? "";
  return gitExtraHeaderEnv(
    `Authorization: Basic ${Buffer.from(`x:${password}`).toString("base64")}`
  );
}
async function runContextPublishBuild(input) {
  if (input.source.buildRequest)
    checkBuildRequest(input.source.buildRequest, {
      ...input.source,
      assetDirectory: input.source.plan?.assetDirectory ?? null
    });
  if (input.source.builderVersion !== publishBuilderVersion || !input.source.plan) {
    throw new Error(
      "Kody did not supply a supported server publish build plan. Update the Kody CLI on this context to the server-supported version."
    );
  }
  const dir = await mkdtemp2(path.join(tmpdir(), "kody-publish-build-"));
  try {
    input.onOutput?.(
      "Fetching commit " + input.source.commit.slice(0, 12) + "."
    );
    await git(dir, ["init", "--quiet"]);
    await git(
      dir,
      [
        "-c",
        "credential.helper=",
        // This direct Artifacts fetch bypasses Kody's HTTP proxy. V2
        // avoids the extra pack in Artifacts' v0/v1 shallow discovery.
        "-c",
        "protocol.version=2",
        "fetch",
        "--quiet",
        "--depth=1",
        input.source.clone.remote,
        input.source.commit
      ],
      { env: contextCloneGitEnv(input.source.clone.token) }
    );
    return await runLocalPublishBuild({
      dir,
      freshClone: true,
      ...input.onOutput ? { log: input.onOutput, onOutput: input.onOutput } : {},
      ...input.signal ? { signal: input.signal } : {},
      plan: input.source.plan,
      ...input.source.buildRequest ? { buildRequest: input.source.buildRequest } : {},
      apiUrl: input.apiUrl,
      ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
      ...input.loadBuilder ? { loadBuilder: input.loadBuilder } : {},
      ticket: {
        buildId: input.source.buildId,
        packageId: input.source.packageId,
        commit: input.source.commit,
        ...input.source.builderDigest === void 0 ? {} : { builderDigest: input.source.builderDigest },
        ...input.source.sourceRoot ? { sourceRoot: input.source.sourceRoot } : {},
        ...input.source.manifestPath ? { manifestPath: input.source.manifestPath } : {},
        userId: input.userId,
        uploadUrl: publishBuildUploadUrl(
          input.apiUrl,
          input.source.upload.path
        ),
        ticket: input.source.upload.ticket
      }
    });
  } finally {
    await rm2(dir, { recursive: true, force: true });
  }
}
async function buildWorkingTreeLocally(input) {
  const paths = await listPackageCheckPaths(input.dir);
  const files = [];
  for (const file of paths) {
    try {
      const bytes = await readFile2(path.join(input.dir, file));
      files.push({ path: file, base64: bytes.toString("base64") });
    } catch {
    }
  }
  const started = Date.now();
  const builder = await (input.loadBuilder?.() ?? loadPublishBuilder({
    mode: input.offline ? "offline-check" : "check",
    apiUrl: input.apiUrl
  }));
  const built = await builder.buildPublishTargets({
    files,
    sourceRoot: "/",
    manifestPath: "package.json",
    rootPackageId: input.packageId,
    userId: "",
    baseUrl: input.apiUrl
  }).finally(() => builder.close());
  return { targets: built.targets.length, buildMs: Date.now() - started };
}

export {
  checkBuildRequest,
  PublishBuilderNotFoundError,
  gitMissingMessage,
  loadPublishBuilder,
  postPublishBuilderRequest,
  pushHeadForPublish,
  publishBuildUploadUrl,
  ticketFetch,
  runLocalPublishBuild,
  contextCloneGitEnv,
  runContextPublishBuild,
  buildWorkingTreeLocally
};
