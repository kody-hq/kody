import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  windowsFileLaunch
} from "./chunk-4YZLIOJI.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";

// src/cached-npm-install.ts
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { dirname, join } from "node:path";
function cachedPackagesInstalled(root, names) {
  return names.every(
    (name) => existsSync(join(root, "node_modules", name, "package.json"))
  );
}
async function ensureCachedNpmPackages(input) {
  const names = Object.keys(input.dependencies);
  await installCacheDirOnce({
    root: input.root,
    installed: (dir) => cachedPackagesInstalled(dir, names),
    missing: `${names.join(", ")} package.json`,
    onInstall: input.onInstall,
    install: async (staging) => {
      if (input.installInto) {
        await input.installInto(staging);
      } else {
        await npmInstallInto({
          dir: staging,
          dependencies: input.dependencies,
          env: input.env,
          timeoutMs: input.timeoutMs ?? 12e4
        });
      }
    }
  });
}
var unreadableLockGraceMs = 3e4;
var lockMaxAgeMs = 15 * 6e4;
var lockPollMs = 100;
async function installCacheDirOnce(input) {
  if (input.installed(input.root)) return;
  const parent = dirname(input.root);
  await mkdir(parent, { recursive: true });
  const lockDir = `${input.root}.lock`;
  for (; ; ) {
    const lock = await acquireCacheDirLock(lockDir);
    try {
      if (input.installed(input.root)) return;
      input.onInstall?.();
      const staging = await mkdtemp(
        join(parent, `.${input.root.split(/[\\/]/).at(-1) ?? "deps"}-`)
      );
      try {
        await input.install(staging);
        if (!input.installed(staging)) {
          throw new Error(`install finished but ${input.missing} was missing`);
        }
        if (!await lock.owned()) continue;
        await rm(input.root, { recursive: true, force: true });
        await rename(staging, input.root);
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {
        });
      }
    } finally {
      await lock.release();
    }
    if (!input.installed(input.root)) {
      throw new Error(`cache move finished but ${input.missing} was missing`);
    }
    return;
  }
}
async function acquireCacheDirLock(lockDir) {
  const ownerPath = join(lockDir, "pid");
  const owner = `${process.pid} ${randomUUID()}`;
  const owned = () => readFile(ownerPath, "utf8").then(
    (text) => text === owner,
    () => false
  );
  for (; ; ) {
    try {
      await mkdir(lockDir);
      await writeFile(ownerPath, owner);
      return {
        owned,
        release: async () => {
          if (await owned()) await rm(lockDir, { recursive: true, force: true });
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (await cacheDirLockAbandoned(lockDir)) {
      await removeAbandonedLock(lockDir);
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, lockPollMs));
  }
}
async function removeAbandonedLock(lockDir) {
  const guard = `${lockDir}.takeover`;
  try {
    await mkdir(guard);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (await lockOlderThan(guard, unreadableLockGraceMs)) {
      await rm(guard, { recursive: true, force: true });
    }
    return;
  }
  try {
    if (await cacheDirLockAbandoned(lockDir)) {
      await rm(lockDir, { recursive: true, force: true });
    }
  } finally {
    await rm(guard, { recursive: true, force: true });
  }
}
async function cacheDirLockAbandoned(lockDir) {
  if (await lockOlderThan(lockDir, lockMaxAgeMs)) return true;
  const pid = Number(
    (await readFile(join(lockDir, "pid"), "utf8").catch(() => "")).split(
      " "
    )[0]
  );
  if (Number.isInteger(pid) && pid > 0) return !processAlive(pid);
  return await lockOlderThan(lockDir, unreadableLockGraceMs);
}
async function lockOlderThan(path, ageMs) {
  const created = await stat(path).then(
    (info) => info.mtimeMs,
    () => null
  );
  return created !== null && Date.now() - created > ageMs;
}
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
async function npmInstallInto(input) {
  await writeFile(
    join(input.dir, "package.json"),
    `${JSON.stringify(
      {
        name: "kody-cli-cache",
        private: true,
        dependencies: input.dependencies
      },
      null,
      2
    )}
`
  );
  const specs = Object.entries(input.dependencies).map(([name, version]) => `${name}@${version}`).join(" ");
  await new Promise((resolve, reject) => {
    const installEnv = npmInstallEnv(input.env);
    const args = [
      "install",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
      "--no-progress"
    ];
    const launch = process.platform === "win32" ? windowsFileLaunch("npm", args, installEnv) : { file: "npm", argv: args, verbatim: false };
    const child = spawn(launch.file, launch.argv, {
      cwd: input.dir,
      env: installEnv,
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      // Ignore stdout so a full pipe buffer cannot hang npm; keep stderr
      // for the failure message.
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 64e3) stderr = stderr.slice(-64e3);
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(
        new Error(
          `npm install ${specs} timed out after ${Math.round(input.timeoutMs / 1e3)}s`
        )
      );
    }, input.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(
        new Error(
          `could not spawn npm (${error instanceof Error ? error.message : String(error)})`
        )
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim().split("\n").at(-1) ?? `npm exited ${code}`;
      reject(new Error(detail));
    });
  });
}
function npmInstallEnv(env) {
  const keep = /* @__PURE__ */ new Set([
    "PATH",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    // Windows: npm.cmd needs cmd.exe, PATHEXT, and its per-user dirs.
    "PATHEXT",
    "SYSTEMROOT",
    "COMSPEC",
    "APPDATA",
    "LOCALAPPDATA"
  ]);
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === void 0) continue;
    if (keep.has(key.toUpperCase())) out[key] = value;
  }
  if (env.npm_config_registry) out.npm_config_registry = env.npm_config_registry;
  if (env.npm_config_cache) out.npm_config_cache = env.npm_config_cache;
  if (env.NPM_CONFIG_REGISTRY) out.NPM_CONFIG_REGISTRY = env.NPM_CONFIG_REGISTRY;
  if (env.NPM_CONFIG_CACHE) out.NPM_CONFIG_CACHE = env.NPM_CONFIG_CACHE;
  return {
    ...out,
    CI: "true",
    npm_config_yes: "true",
    npm_config_fund: "false",
    npm_config_audit: "false",
    npm_config_update_notifier: "false",
    npm_config_loglevel: "error",
    // Never install into a user project / global prefix.
    npm_config_global: "false"
  };
}

// src/mock/ensure-msw.ts
import { createRequire } from "node:module";
import { dirname as dirname2, join as join2 } from "node:path";
import { pathToFileURL } from "node:url";
var mswPinnedVersion = "3.0.3";
var mswPackageSpec = `msw@${mswPinnedVersion}`;
function cachedMswRoot(cacheDir, version = mswPinnedVersion) {
  return join2(cacheDir, "deps", "msw", version);
}
function cachedMswPackagePath(cacheDir, version = mswPinnedVersion) {
  return join2(cachedMswRoot(cacheDir, version), "node_modules", "msw");
}
async function ensureMsw(input = {}) {
  const env = input.env ?? process.env;
  const cacheDir = input.cacheDir ?? userCacheDir(env);
  const root = cachedMswRoot(cacheDir);
  const packageDir = cachedMswPackagePath(cacheDir);
  if (cachedPackagesInstalled(root, ["msw"])) return packageDir;
  if (!input.cacheDir && !input.installInto) {
    const local = tryResolveLocalMswPackageDir();
    if (local) return local;
  }
  try {
    await ensureCachedNpmPackages({
      root,
      dependencies: { msw: mswPinnedVersion },
      env,
      onInstall: () => input.onInstall?.(mswPackageSpec),
      ...input.installInto ? { installInto: input.installInto } : {}
    });
  } catch (error) {
    throw mswInstallFailedError({
      reason: error instanceof Error ? error.message : String(error),
      packageDir
    });
  }
  return packageDir;
}
function tryResolveLocalMswPackageDir() {
  try {
    const require2 = createRequire(import.meta.url);
    return dirname2(require2.resolve("msw/package.json"));
  } catch {
    return null;
  }
}
async function importMsw(input = {}) {
  const packageDir = await ensureMsw(input);
  const require2 = createRequire(join2(packageDir, "package.json"));
  const entry = require2.resolve("msw");
  return await import(pathToFileURL(entry).href);
}
async function resolveMswEntryHref(input = {}) {
  const packageDir = await ensureMsw(input);
  const require2 = createRequire(join2(packageDir, "package.json"));
  return pathToFileURL(require2.resolve("msw")).href;
}
function mswInstallFailedError(input) {
  return new StructuredCliError({
    code: "bundle_failed",
    message: `Could not install ${mswPackageSpec} for --target mock (${input.reason}).`,
    target: "mock",
    where: input.packageDir,
    fix: `Connect to the network and retry so the CLI can install ${mswPackageSpec} into the Kody cache (${dirname2(input.packageDir)}). Offline? Set KODY_CACHE_DIR to a writable cache and install ${mswPackageSpec} there first, then retry.`,
    details: { package: mswPackageSpec, cachePackageDir: input.packageDir }
  });
}

// src/mock/load-package-mocks.ts
import * as esbuild from "esbuild";
import { access, mkdtemp as mkdtemp2, readFile as readFile2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as join3 } from "node:path";
import { pathToFileURL as pathToFileURL2 } from "node:url";
var packageMocksRelativePath = ".kody/mocks.ts";
async function resolvePackageMocksPath(packageRoot) {
  const path = join3(packageRoot, packageMocksRelativePath);
  try {
    await access(path);
    return path;
  } catch {
    return null;
  }
}
async function loadPackageMocks(packageRoot, msw = {}) {
  const path = await resolvePackageMocksPath(packageRoot);
  if (!path) return null;
  const workDir = await mkdtemp2(join3(tmpdir(), "kody-mocks-"));
  const outfile = join3(workDir, "mocks.mjs");
  try {
    const mswHref = await resolveMswEntryHref(msw);
    let result;
    try {
      result = await esbuild.build({
        entryPoints: [path],
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        outfile,
        write: true,
        logLevel: "silent",
        // Leave MSW external; rewrite the import to the cache-resolved absolute URL.
        external: ["msw", "msw/*"]
      });
    } catch (error) {
      throw bundleFailedError(path, error);
    }
    if (result.errors.length > 0) {
      throw bundleFailedError(path, { errors: result.errors });
    }
    const bundled = await readFile2(outfile, "utf8");
    const rewritten = bundled.replace(
      /(from\s*|import\s*\(|require\s*\()\s*(['"])msw\2/g,
      (_match, prefix, quote) => `${prefix}${quote}${mswHref}${quote}`
    );
    await writeFile2(outfile, rewritten);
    const mod = await import(pathToFileURL2(outfile).href);
    const raw = mod.handlers ?? mod.default;
    if (!Array.isArray(raw)) {
      throw new StructuredCliError({
        code: "package_manifest_invalid",
        message: `${packageMocksRelativePath} must export \`handlers\` (or default) as an array of MSW http handlers.`,
        target: "mock",
        where: path,
        fix: `export const handlers = [http.get('https://api.example.com/\u2026', () => HttpResponse.json({ ok: true }))]`
      });
    }
    return { path, handlers: raw };
  } catch (error) {
    if (error instanceof StructuredCliError) throw error;
    throw new StructuredCliError({
      code: "bundle_failed",
      message: `Could not load ${packageMocksRelativePath}.`,
      target: "mock",
      where: path,
      fix: `Ensure the file exports MSW handlers. The CLI installs ${mswPackageSpec} into the Kody cache on first --target mock use that needs MSW.`,
      details: {
        cause: error instanceof Error ? error.message : String(error)
      }
    });
  } finally {
    await rm2(workDir, { recursive: true, force: true });
  }
}
function bundleFailedError(path, error) {
  const formatted = formatEsbuildErrors(path, error);
  return new StructuredCliError({
    code: "bundle_failed",
    message: `Could not bundle ${packageMocksRelativePath} for --target mock.${formatted.summary ? ` ${formatted.summary}` : ""}`,
    target: "mock",
    where: formatted.where ?? path,
    fix: `Fix TypeScript/syntax errors in .kody/mocks.ts and retry. Import handlers from \`msw\` (the CLI installs ${mswPackageSpec} into the Kody cache on demand).`,
    details: { errors: formatted.errors }
  });
}
function formatEsbuildErrors(mocksPath, error) {
  const messages = [];
  if (error && typeof error === "object" && "errors" in error) {
    messages.push(...error.errors);
  }
  if (messages.length === 0) {
    const text = error instanceof Error ? error.message : String(error);
    return { summary: text, errors: [text] };
  }
  const errors = messages.map((item) => {
    const loc = item.location;
    if (loc?.file && typeof loc.line === "number") {
      return `${loc.file}:${loc.line}:${loc.column ?? 0}: ${item.text}`;
    }
    return item.text;
  });
  const first = messages[0]?.location;
  const where = first?.file && typeof first.line === "number" ? `${first.file}:${first.line}:${first.column ?? 0}` : mocksPath;
  return {
    summary: errors[0] ?? "",
    where,
    errors
  };
}

export {
  ensureCachedNpmPackages,
  installCacheDirOnce,
  npmInstallEnv,
  ensureMsw,
  importMsw,
  packageMocksRelativePath,
  loadPackageMocks
};
