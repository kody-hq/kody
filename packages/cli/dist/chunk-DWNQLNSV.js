import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";

// src/dev/process-reaper.ts
import { spawn } from "node:child_process";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import psList from "ps-list";
var devWorkDirPrefix = "kody-dev-";
var ownerFileName = "owner.json";
var legacyDirMinAgeMs = 10 * 6e4;
var reaperScript = `
pids=" "
while IFS= read -r line; do
  case "$line" in
    +*) pids="$pids\${line#+} " ;;
    -*) pids="$(printf '%s' "$pids" | sed "s/ \${line#-} / /g")" ;;
  esac
done
for entry in $pids; do
  case "$entry" in
    g*) /bin/kill -s KILL -- -\${entry#g} 2>/dev/null ;;
    *) /bin/kill -s KILL -- $entry 2>/dev/null ;;
  esac
done
rm -rf "$1"
`;
async function startProcessReaper(input) {
  await writeFile(
    join(input.workDir, ownerFileName),
    JSON.stringify({ pid: process.pid, startedAt: (/* @__PURE__ */ new Date()).toISOString() })
  );
  let reaper;
  try {
    reaper = spawn(
      "/bin/sh",
      ["-c", reaperScript, "kody-dev-reaper", input.workDir],
      {
        stdio: ["pipe", "ignore", "ignore"],
        detached: true
      }
    );
    reaper.on("error", () => {
      reaper = void 0;
    });
    reaper.stdin?.on("error", () => {
    });
    reaper.unref();
    reaper.stdin?.unref?.();
  } catch {
    reaper = void 0;
  }
  const send = (line) => {
    if (reaper?.stdin?.writable) reaper.stdin.write(`${line}
`);
  };
  return {
    track: (pid) => send(`+${pid}`),
    untrack: (pid) => send(`-${pid}`),
    trackGroup: (pid) => send(`+g${pid}`),
    untrackGroup: (pid) => send(`-g${pid}`),
    close: () => {
      reaper?.stdin?.end();
      reaper = void 0;
    }
  };
}
async function sweepStaleDevDirs(input = {}) {
  const tmp = input.tmp ?? tmpdir();
  const now = input.now ?? Date.now();
  const isAlive = input.isAlive ?? isProcessAlive;
  const kill = input.kill ?? ((pid) => process.kill(pid, "SIGKILL"));
  const removed = [];
  const killed = [];
  let entries;
  try {
    entries = (await readdir(tmp)).filter(
      (name) => name.startsWith(devWorkDirPrefix)
    );
  } catch {
    return { removed, killed };
  }
  if (entries.length === 0) return { removed, killed };
  let processes = [];
  try {
    processes = await (input.listProcesses ?? psList)();
  } catch {
    processes = [];
  }
  const byPid = new Map(processes.map((item) => [item.pid, item]));
  for (const name of entries) {
    const dir = join(tmp, name);
    try {
      const owner = await readOwnerPid(dir);
      if (owner !== null && isAlive(owner)) continue;
      const workerds = processes.filter(
        (item) => /workerd/.test(item.name) && (item.cmd ?? "").includes(`${dir}/`)
      );
      if (owner === null) {
        const info = await stat(dir);
        if (now - info.mtimeMs < legacyDirMinAgeMs) continue;
        if (workerds.some((item) => !isOrphaned(item, byPid, isAlive))) continue;
      }
      for (const item of workerds) {
        try {
          kill(item.pid);
          killed.push(item.pid);
        } catch {
        }
      }
      await rm(dir, { recursive: true, force: true });
      removed.push(dir);
    } catch {
    }
  }
  return { removed, killed };
}
function isOrphaned(item, byPid, isAlive) {
  if (item.ppid === void 0) return false;
  if (item.ppid <= 1 || !isAlive(item.ppid)) return true;
  const parent = byPid.get(item.ppid);
  return parent !== void 0 && !/node|kody/i.test(`${parent.name} ${parent.cmd ?? ""}`);
}
async function readOwnerPid(dir) {
  try {
    const parsed = JSON.parse(
      await readFile(join(dir, ownerFileName), "utf8")
    );
    return typeof parsed.pid === "number" ? parsed.pid : null;
  } catch {
    return null;
  }
}
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// src/dev/dev-registry.ts
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile as readFile2, rename, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { isAbsolute, join as join2, relative, resolve, sep } from "node:path";
var devStatusPath = "/__kody/dev/status";
var devOutboxPath = "/__kody/dev/outbox";
var devCallPath = "/__kody/dev/call";
var localKodyStateDirEnvVar = "KODY_DEV_STATE_DIR";
function devRegistryPath(root, target, cacheDir = userCacheDir(), env = process.env) {
  const stateDir = env[localKodyStateDirEnvVar];
  const scope = target === "mock" && stateDir ? `\0${resolve(stateDir)}` : "";
  const key = createHash("sha256").update(`${root}\0${target}${scope}`).digest("hex").slice(0, 16);
  return join2(cacheDir, "dev-servers", `${key}.json`);
}
async function writeDevRegistration(registration, cacheDir) {
  const path = devRegistryPath(registration.root, registration.target, cacheDir);
  await mkdir(join2(path, ".."), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const { localKody, ...publicRegistration } = registration;
    await writeFile2(
      temporary,
      `${JSON.stringify(publicRegistration, null, 2)}
`,
      {
        mode: 384,
        flag: "wx"
      }
    );
    if (localKody && isPrivateRegistration(await lstat(temporary), temporary)) {
      await writeFile2(temporary, `${JSON.stringify(registration, null, 2)}
`);
    }
    await rename(temporary, path);
  } finally {
    await rm2(temporary, { force: true });
  }
  return path;
}
async function removeDevRegistration(root, pid, target, cacheDir) {
  const path = devRegistryPath(root, target, cacheDir);
  try {
    const current = await readRegistration(path);
    if (!current || current.pid !== pid) return;
    await rm2(path, { force: true });
  } catch {
  }
}
async function findRunningDevServer(input) {
  const path = devRegistryPath(input.root, input.target, input.cacheDir);
  const registration = await readRegistration(path);
  if (!registration || registration.root !== input.root) return null;
  if (!isProcessAlive(registration.pid)) {
    const current = await readRegistration(path);
    if (current && current.pid === registration.pid) {
      await rm2(path, { force: true });
    }
    return null;
  }
  if (registration.target !== input.target) return null;
  if (input.appId !== void 0 && (registration.appId ?? "default") !== input.appId) {
    return null;
  }
  try {
    const response = await (input.fetchFn ?? fetch)(
      new URL(devStatusPath, registration.origin),
      { signal: AbortSignal.timeout(input.timeoutMs ?? 1500) }
    );
    if (!response.ok) return null;
    const status = await response.json();
    if (status.package?.root !== input.root || status.target !== input.target)
      return null;
    return { registration, status };
  } catch {
    return null;
  }
}
async function readRegistration(path) {
  try {
    const file = await lstat(path);
    if (!file.isFile()) return null;
    const parsed = JSON.parse(
      await readFile2(path, "utf8")
    );
    if (typeof parsed.pid !== "number" || typeof parsed.origin !== "string" || typeof parsed.root !== "string" || parsed.target !== "mock" && parsed.target !== "prod") {
      return null;
    }
    return {
      pid: parsed.pid,
      origin: parsed.origin,
      port: typeof parsed.port === "number" ? parsed.port : Number(new URL(parsed.origin).port),
      basePath: typeof parsed.basePath === "string" ? parsed.basePath : "",
      target: parsed.target,
      root: parsed.root,
      ...typeof parsed.org === "string" ? { org: parsed.org } : {},
      ...typeof parsed.appId === "string" ? { appId: parsed.appId } : {},
      ...parsed.localKody && typeof parsed.localKody.origin === "string" && typeof parsed.localKody.apiToken === "string" && isPrivateRegistration(file, path) ? { localKody: parsed.localKody } : {}
    };
  } catch {
    return null;
  }
}
function isPrivateRegistration(file, path) {
  if (process.platform === "win32") {
    const defaultCache = resolve(
      userCacheDir({ ...process.env, KODY_CACHE_DIR: void 0 })
    );
    if (resolve(userCacheDir()) !== defaultCache) return false;
    const within = relative(defaultCache, resolve(path));
    return within !== ".." && !within.startsWith(`..${sep}`) && !isAbsolute(within);
  }
  return (file.mode & 511) === 384 && file.uid === process.getuid?.();
}

export {
  devWorkDirPrefix,
  startProcessReaper,
  sweepStaleDevDirs,
  isProcessAlive,
  devStatusPath,
  devOutboxPath,
  devCallPath,
  localKodyStateDirEnvVar,
  writeDevRegistration,
  removeDevRegistration,
  findRunningDevServer
};
