import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  defaultApiUrl,
  defaultMcpUrl,
  isPairedApiUrl,
  keyringService
} from "./chunk-G3ETQIRG.js";

// src/store.ts
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

// src/keyring-entry.ts
import { spawn, spawnSync } from "node:child_process";
import { Entry } from "@napi-rs/keyring";

// src/process-tree.ts
import { execFileSync } from "node:child_process";
var windowsHidden = {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  windowsHide: true,
  // PowerShell + CIM cold start takes over 15s on Windows on Arm runners.
  timeout: 6e4
};
function windowsCommandLine(pid) {
  try {
    const text = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}").CommandLine`
      ],
      windowsHidden
    ).trim();
    return text || null;
  } catch {
    return null;
  }
}
function killProcessTree(pid, platform = process.platform) {
  if (platform === "win32") {
    try {
      execFileSync(
        "taskkill.exe",
        ["/PID", String(Math.trunc(pid)), "/T", "/F"],
        windowsHidden
      );
    } catch {
    }
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
  }
}
function raiseSignal(signal, platform = process.platform) {
  if (platform !== "win32") {
    process.kill(process.pid, signal);
    return;
  }
  if (process.listenerCount(signal) > 0) {
    process.emit(signal, signal);
    return;
  }
  process.exit(signal === "SIGINT" ? 130 : 143);
}

// src/child-tracker.ts
var stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"];
function createChildTracker(input = {}) {
  const target = input.target ?? process;
  const raise = input.raise ?? raiseSignal;
  const children = /* @__PURE__ */ new Set();
  let listening = false;
  const killAll = () => {
    for (const child of children) {
      try {
        child.kill("SIGTERM");
      } catch {
      }
    }
    children.clear();
    stopListening();
  };
  const onSignal = (signal) => {
    killAll();
    if (target.listenerCount(signal) === 0) raise(signal);
  };
  function stopListening() {
    if (!listening) return;
    listening = false;
    for (const signal of stopSignals) target.off(signal, onSignal);
    target.off("exit", killAll);
  }
  return {
    track(child) {
      children.add(child);
      const untrack = () => {
        children.delete(child);
        if (children.size === 0) stopListening();
      };
      child.once("close", untrack);
      child.once("error", untrack);
      if (!listening) {
        listening = true;
        for (const signal of stopSignals) target.on(signal, onSignal);
        target.on("exit", killAll);
      }
      return child;
    },
    killAll,
    get size() {
      return children.size;
    }
  };
}
var helperChildren = createChildTracker();

// src/keyring-entry.ts
var secretServiceKeyringOptions = {
  linux: { store: "secret-service" }
};
var macSecurityPath = "/usr/bin/security";
var itemNotFoundStatus = 44;
var keychainTimeoutEnvVar = "KODY_KEYCHAIN_TIMEOUT_MS";
var defaultKeychainTimeoutMs = 12e4;
var keychainNoticeAfterMs = 1500;
function keychainTimeoutMs(env = process.env) {
  const value = Number(env[keychainTimeoutEnvVar]);
  return Number.isFinite(value) && value > 0 ? value : defaultKeychainTimeoutMs;
}
function keychainWaitNotice(service, account) {
  return `Waiting for macOS Keychain approval for ${service} (${account}). Check for a Keychain dialog, possibly behind other windows.
`;
}
var KeychainTimeoutError = class extends Error {
  constructor(input) {
    const seconds = Math.round(input.timeoutMs / 1e3);
    const fileKey = input.account.startsWith("execution-context:") ? " Or keep this machine key in a file instead of the Keychain: `kody daemon install --key-storage file` moves it after one approval, and `kody connect --name <name> --key-storage file` registers the machine again without the Keychain." : "";
    super(
      `macOS Keychain did not answer within ${seconds}s for ${input.service} (${input.account}), so kody stopped the security process. Approve the Keychain dialog (choose "Always Allow" so it does not ask again) and retry.${fileKey} Set ${keychainTimeoutEnvVar} to wait longer.`
    );
    this.name = "KeychainTimeoutError";
  }
};
function runMacSecuritySync(item, timeoutMs) {
  return (args) => {
    const result = spawnSync(macSecurityPath, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs
    });
    if (result.error?.code === "ETIMEDOUT")
      throw new KeychainTimeoutError({ ...item, timeoutMs });
    if (result.error) throw result.error;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr
    };
  };
}
var realClock = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};
function createMacSecurityAsyncRunner(input) {
  const spawnSecurity = input.spawn ?? spawn;
  const clock = input.clock ?? realClock;
  const notice = input.notice ?? ((text) => process.stderr.write(text));
  const children = input.children ?? helperChildren;
  return (args) => new Promise((resolve, reject) => {
    const timeoutMs = input.timeoutMs ?? keychainTimeoutMs();
    const child = children.track(
      spawnSecurity(macSecurityPath, args, {
        stdio: ["ignore", "pipe", "pipe"]
      })
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const cancelNotice = clock(
      () => notice(keychainWaitNotice(input.service, input.account)),
      keychainNoticeAfterMs
    );
    const cancelTimeout = clock(() => {
      settle();
      child.kill("SIGTERM");
      reject(
        new KeychainTimeoutError({
          service: input.service,
          account: input.account,
          timeoutMs
        })
      );
    }, timeoutMs);
    let settled = false;
    function settle() {
      settled = true;
      cancelNotice();
      cancelTimeout();
    }
    child.once("error", (error) => {
      if (settled) return;
      settle();
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settle();
      resolve({ status: code, stdout, stderr });
    });
  });
}
function securityFailure(args, result) {
  return new Error(
    `security ${args[0]} failed (exit ${result.status}): ${result.stderr.trim()}`
  );
}
function parseMacSecurityPassword(stderr) {
  for (const line of stderr.split("\n")) {
    const hex = /^password: 0x([0-9A-Fa-f]*)(?:\s|$)/.exec(line);
    if (hex) return Buffer.from(hex[1], "hex").toString("utf8");
    const text = /^password: "(.*)"$/.exec(line);
    if (text) return text[1];
    if (line === "password: ") return "";
  }
  return null;
}
function macSecurityCalls(input) {
  const item = ["-s", input.service, "-a", input.account];
  const keychain = input.keychain ? [input.keychain] : [];
  const checked = (args, result) => {
    if (result.status === 0 || result.status === itemNotFoundStatus)
      return result;
    throw securityFailure(args, result);
  };
  const find = ["find-generic-password", ...item, "-g", ...keychain];
  const remove = ["delete-generic-password", ...item, ...keychain];
  return {
    find,
    readPassword(result) {
      checked(find, result);
      if (result.status === itemNotFoundStatus) return null;
      const password = parseMacSecurityPassword(result.stderr);
      if (password === null) throw securityFailure(find, result);
      return password;
    },
    add(value) {
      return [
        "add-generic-password",
        "-U",
        ...item,
        "-X",
        Buffer.from(value, "utf8").toString("hex"),
        ...keychain
      ];
    },
    checkAdded(args, result) {
      if (checked(args, result).status !== 0)
        throw securityFailure(args, result);
    },
    remove,
    deleted(result) {
      return checked(remove, result).status === 0;
    }
  };
}
function createMacSecurityEntry(input) {
  const run = input.run ?? runMacSecuritySync(input, keychainTimeoutMs());
  const calls = macSecurityCalls(input);
  return {
    getPassword() {
      return calls.readPassword(run(calls.find));
    },
    setPassword(value) {
      const args = calls.add(value);
      calls.checkAdded(args, run(args));
    },
    deleteCredential() {
      return calls.deleted(run(calls.remove));
    }
  };
}
function createMacSecurityAsyncEntry(input) {
  const run = input.run ?? createMacSecurityAsyncRunner(input);
  const calls = macSecurityCalls(input);
  return {
    async getPassword() {
      return calls.readPassword(await run(calls.find));
    },
    async setPassword(value) {
      const args = calls.add(value);
      calls.checkAdded(args, await run(args));
    }
  };
}
function createKeyringEntry(account, platform = process.platform) {
  if (platform === "darwin") {
    return createMacSecurityEntry({ service: keyringService, account });
  }
  return new Entry(keyringService, account, secretServiceKeyringOptions);
}
function createAsyncKeyringEntry(account, platform = process.platform) {
  if (platform === "darwin") {
    return createMacSecurityAsyncEntry({ service: keyringService, account });
  }
  const entry = new Entry(keyringService, account, secretServiceKeyringOptions);
  return {
    async getPassword() {
      return entry.getPassword();
    },
    async setPassword(value) {
      entry.setPassword(value);
    }
  };
}

// src/store.ts
var legacyCredentialAccount = "legacy";
var accountSelection = new AsyncLocalStorage();
var credentialAccounts = /* @__PURE__ */ new WeakMap();
function withOwningCredentialAccount(credentials, work) {
  const account = credentialAccounts.get(credentials);
  return account === void 0 ? work() : withCredentialAccount(account, work);
}
function withCredentialAccount(account, work) {
  return accountSelection.run(account, work);
}
function hasCredentialAccountSelection() {
  return accountSelection.getStore() !== void 0;
}
var defaultApiOrigin = new URL(defaultApiUrl).origin;
var defaultMcpOrigin = new URL(defaultMcpUrl).origin;
function normalizeApiOrigin(apiUrl) {
  return new URL(apiUrl).origin;
}
function credentialStoreTarget(mcpUrl = defaultMcpUrl, apiUrl) {
  if (!apiUrl) return mcpUrl;
  const apiOrigin = normalizeApiOrigin(apiUrl);
  if (apiOrigin === defaultApiOrigin) {
    return defaultMcpUrl;
  }
  return apiOrigin;
}
function legacyPairedMcpTarget(mcpUrl, apiUrl) {
  if (!apiUrl) return null;
  const target = credentialStoreTarget(mcpUrl, apiUrl);
  let mcpOrigin;
  let targetOrigin;
  try {
    mcpOrigin = new URL(mcpUrl).origin;
    targetOrigin = new URL(target).origin;
  } catch {
    return null;
  }
  if (mcpOrigin === defaultMcpOrigin) return null;
  if (mcpOrigin === targetOrigin) return null;
  return isPairedApiUrl(apiUrl, mcpUrl) ? mcpUrl : null;
}
function accountForMcpUrl(mcpUrl, apiUrl) {
  const target = credentialStoreTarget(mcpUrl, apiUrl);
  return `cli:${new URL(target).origin}`;
}
function fileStorePath(mcpUrl, home = homedir(), apiUrl) {
  const target = credentialStoreTarget(mcpUrl, apiUrl);
  const origin = new URL(target).host.replace(/[^a-zA-Z0-9.-]/g, "_");
  return join(cliConfigDir(home), `credentials-${origin}.json`);
}
function cliConfigDir(home = homedir()) {
  return process.platform === "win32" ? join(process.env.APPDATA || join(home, "AppData", "Roaming"), "kody") : process.platform === "darwin" ? join(home, "Library", "Application Support", "kody") : join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "kody");
}
function createFileBackend(path) {
  return {
    kind: "file",
    path,
    get() {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    set(value) {
      mkdirSync(dirname(path), { recursive: true, mode: 448 });
      const temp = join(dirname(path), `.kody-${randomUUID()}.tmp`);
      try {
        writeFileSync(temp, value, { mode: 384 });
        try {
          chmodSync(temp, 384);
        } catch {
        }
        renameSync(temp, path);
      } catch (error) {
        try {
          unlinkSync(temp);
        } catch {
        }
        throw error;
      }
    },
    delete() {
      try {
        unlinkSync(path);
        return true;
      } catch {
        return false;
      }
    }
  };
}
function createKeyringBackend(mcpUrl) {
  const entry = createKeyringEntry(accountForMcpUrl(mcpUrl));
  return {
    kind: "keyring",
    get() {
      try {
        return entry.getPassword();
      } catch (error) {
        if (error instanceof KeychainTimeoutError) throw error;
        return null;
      }
    },
    set(value) {
      entry.setPassword(value);
    },
    delete() {
      try {
        return entry.deleteCredential();
      } catch {
        return false;
      }
    }
  };
}
function fileBackendFor(mcpUrl, resolution) {
  const path = resolution?.fileStorePath?.(mcpUrl) ?? fileStorePath(mcpUrl);
  return createFileBackend(path);
}
function fileCredentialStoreForced(env = process.env) {
  return env.KODY_CLI_CREDENTIAL_STORE?.trim().toLowerCase() === "file";
}
function resolveBackend(mcpUrl, preferred, resolution) {
  if (preferred) return preferred;
  if (!resolution?.createKeyring && fileCredentialStoreForced()) {
    return fileBackendFor(mcpUrl, resolution);
  }
  try {
    return (resolution?.createKeyring ?? createKeyringBackend)(mcpUrl);
  } catch {
    return fileBackendFor(mcpUrl, resolution);
  }
}
var heldStoreLocks = /* @__PURE__ */ new Map();
var storeLockWaitMs = () => keychainTimeoutMs() + 3e4;
var storeLockNoPidStaleMs = 1e4;
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function storeLockPath(target, backend, resolution) {
  if (backend) return backend.path ? `${backend.path}.lock` : null;
  return `${fileBackendFor(target, resolution).path}.lock`;
}
function withStoreLock(lockPath, work) {
  if (!lockPath) return work();
  const depth = heldStoreLocks.get(lockPath) ?? 0;
  if (depth === 0) acquireStoreLock(lockPath);
  heldStoreLocks.set(lockPath, depth + 1);
  try {
    return work();
  } finally {
    if (depth === 0) {
      heldStoreLocks.delete(lockPath);
      try {
        unlinkSync(lockPath);
      } catch {
      }
    } else heldStoreLocks.set(lockPath, depth);
  }
}
function acquireStoreLock(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 448 });
  const deadline = Date.now() + storeLockWaitMs();
  let deniedWithoutLockSince;
  for (; ; ) {
    try {
      createStoreLockFile(lockPath, String(process.pid));
      return;
    } catch (error) {
      if (!storeLockContended(error)) throw error;
      if (error.code !== "EEXIST" && !existsSync(lockPath)) {
        deniedWithoutLockSince ??= Date.now();
        if (Date.now() - deniedWithoutLockSince > 2e3) throw error;
      } else deniedWithoutLockSince = void 0;
    }
    try {
      if (reclaimAbandonedStoreLock(lockPath)) continue;
    } catch {
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Another kody process is still updating stored logins (${lockPath}). Retry, or delete that file if no kody process is running.`
      );
    }
    sleepSync(10 + Math.floor(Math.random() * 20));
  }
}
function storeLockContended(error) {
  const code = error.code;
  if (code === "EEXIST") return true;
  return process.platform === "win32" && (code === "EPERM" || code === "EBUSY" || code === "EACCES");
}
function createStoreLockFile(path, content) {
  const fd = openSync(path, "wx", 384);
  try {
    writeFileSync(fd, content);
  } catch (error) {
    closeSync(fd);
    try {
      unlinkSync(path);
    } catch {
    }
    throw error;
  }
  closeSync(fd);
}
function reclaimAbandonedStoreLock(lockPath) {
  const reaper = `${lockPath}.reap`;
  try {
    createStoreLockFile(reaper, String(process.pid));
  } catch (error) {
    if (!storeLockContended(error)) throw error;
    if (storeLockAbandoned(reaper)) unlinkSync(reaper);
    return false;
  }
  try {
    if (!storeLockAbandoned(lockPath)) return false;
    unlinkSync(lockPath);
    return true;
  } finally {
    try {
      unlinkSync(reaper);
    } catch {
    }
  }
}
function storeLockAbandoned(lockPath) {
  const raw = readFileSync(lockPath, "utf8");
  const pid = Number(raw);
  if (!raw || !Number.isInteger(pid) || pid <= 0)
    return Date.now() - statSync(lockPath).mtimeMs > storeLockNoPidStaleMs;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}
function resolvedStoreValue(store, file, mcpUrl, apiUrl) {
  return readableStoreValue(store, mcpUrl, apiUrl) ?? file.get();
}
function readableStoreValue(store, mcpUrl, apiUrl) {
  try {
    const raw = store.get();
    if (raw && readAccountStore({ ...store, get: () => raw }, mcpUrl, apiUrl))
      return raw;
  } catch (error) {
    if (error instanceof KeychainTimeoutError) throw error;
  }
  return null;
}
function commitAccountStore(input) {
  const { store, next } = input;
  const value = next ? serializeAccountStore(next) : null;
  const canFallBack = store.kind === "keyring" && !input.backend;
  const conflict = () => new Error(
    input.operation === "logout" ? "Could not remove the stored login from the OS keyring. Unlock the keyring and retry kody logout." : "Could not update the stored login in the OS keyring, and it still holds an older login that kody would use. Unlock the keyring and retry."
  );
  const fileNotRemoved = (file2) => new Error(
    `Could not remove the stored login from ${file2.path ?? "the credential file"}. Check its permissions and retry kody logout.`
  );
  if (value === null) {
    try {
      store.delete();
    } catch {
    }
    const fileRemains = (file2) => file2.path ? existsSync(file2.path) : file2.get() !== null;
    if (store.kind !== "keyring") {
      if (fileRemains(store)) throw fileNotRemoved(store);
      return store;
    }
    if (readableStoreValue(store, input.mcpUrl, input.apiUrl) !== null)
      throw conflict();
    if (canFallBack) {
      const file2 = fileBackendFor(input.target, input.resolution);
      file2.delete();
      if (fileRemains(file2)) throw fileNotRemoved(file2);
    }
    return store;
  }
  try {
    store.set(value);
    return store;
  } catch (error) {
    if (!canFallBack) throw error;
  }
  const file = fileBackendFor(input.target, input.resolution);
  file.set(value);
  try {
    store.delete();
  } catch {
  }
  if (resolvedStoreValue(store, file, input.mcpUrl, input.apiUrl) !== value)
    throw conflict();
  return file;
}
function withDerivedIssuer(parsed) {
  if (typeof parsed.authorizationServerUrl === "string" && parsed.authorizationServerUrl.trim()) {
    return parsed;
  }
  if (typeof parsed.mcpUrl !== "string" || !parsed.mcpUrl) {
    throw new Error("Stored Kody credentials are invalid. Run `kody login`.");
  }
  return {
    ...parsed,
    authorizationServerUrl: new URL(parsed.mcpUrl).origin
  };
}
function recordToCredentials(mcpUrl, record, org, storeApiUrl) {
  const slug = org ?? record.org;
  const apiUrl = record.apiUrl ?? storeApiUrl;
  return withDerivedIssuer({
    version: 1,
    mcpUrl,
    ...slug ? { org: slug } : {},
    resource: record.resource,
    authorizationServerUrl: record.authorizationServerUrl,
    clientId: record.clientId,
    ...record.clientSecret !== void 0 ? { clientSecret: record.clientSecret } : {},
    accessToken: record.accessToken,
    ...record.refreshToken !== void 0 ? { refreshToken: record.refreshToken } : {},
    tokenType: record.tokenType,
    ...record.expiresAt !== void 0 ? { expiresAt: record.expiresAt } : {},
    ...record.scope !== void 0 ? { scope: record.scope } : {},
    ...apiUrl !== void 0 ? { apiUrl } : {},
    ...record.orgBinding !== void 0 ? { orgBinding: record.orgBinding } : {},
    ...record.oidc !== void 0 ? { oidc: record.oidc } : {}
  });
}
function credentialsToRecord(credentials) {
  return {
    ...credentials.org ? { org: credentials.org } : {},
    resource: credentials.resource,
    authorizationServerUrl: credentials.authorizationServerUrl,
    clientId: credentials.clientId,
    ...credentials.clientSecret !== void 0 ? { clientSecret: credentials.clientSecret } : {},
    accessToken: credentials.accessToken,
    ...credentials.refreshToken !== void 0 ? { refreshToken: credentials.refreshToken } : {},
    tokenType: credentials.tokenType,
    ...credentials.expiresAt !== void 0 ? { expiresAt: credentials.expiresAt } : {},
    ...credentials.scope !== void 0 ? { scope: credentials.scope } : {},
    ...credentials.apiUrl !== void 0 ? { apiUrl: credentials.apiUrl } : {},
    ...credentials.orgBinding !== void 0 ? { orgBinding: credentials.orgBinding } : {},
    ...credentials.oidc !== void 0 ? { oidc: credentials.oidc } : {}
  };
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function parseOrgRecord(value) {
  if (!isRecord(value)) return null;
  if (typeof value.accessToken !== "string" || !value.accessToken) return null;
  if (typeof value.clientId !== "string" || !value.clientId) return null;
  if (typeof value.resource !== "string" || !value.resource) return null;
  if (typeof value.tokenType !== "string" || !value.tokenType) return null;
  const authorizationServerUrl = typeof value.authorizationServerUrl === "string" ? value.authorizationServerUrl : "";
  return {
    ...typeof value.org === "string" && value.org.trim() ? { org: value.org.trim().toLowerCase() } : {},
    resource: value.resource,
    authorizationServerUrl,
    clientId: value.clientId,
    ...typeof value.clientSecret === "string" ? { clientSecret: value.clientSecret } : {},
    accessToken: value.accessToken,
    ...typeof value.refreshToken === "string" ? { refreshToken: value.refreshToken } : {},
    tokenType: value.tokenType,
    ...typeof value.expiresAt === "number" ? { expiresAt: value.expiresAt } : {},
    ...typeof value.scope === "string" ? { scope: value.scope } : {},
    ...typeof value.apiUrl === "string" && value.apiUrl.trim() ? { apiUrl: normalizeApiOrigin(value.apiUrl) } : {},
    ...value.orgBinding === "user" || value.orgBinding === "org" ? { orgBinding: value.orgBinding } : {},
    ...parseOidcExchange(value.oidc) ? { oidc: parseOidcExchange(value.oidc) } : {}
  };
}
function parseOidcExchange(value) {
  if (!isRecord(value)) return null;
  if (typeof value.profile !== "string" || !value.profile) return null;
  if (typeof value.apiUrl !== "string" || !value.apiUrl) return null;
  if (value.source !== "github-actions" && value.source !== "manual")
    return null;
  return { profile: value.profile, apiUrl: value.apiUrl, source: value.source };
}
function parseCredentialStore(raw, fallbackMcpUrl = defaultMcpUrl, fallbackApiUrl) {
  const parsed = JSON.parse(raw);
  if (!isRecord(parsed) || typeof parsed.version !== "number") {
    throw new Error("Stored Kody credentials are invalid. Run `kody login`.");
  }
  if (parsed.version === 2) {
    const mcpUrl = typeof parsed.mcpUrl === "string" && parsed.mcpUrl ? parsed.mcpUrl : fallbackMcpUrl;
    const apiUrl = typeof parsed.apiUrl === "string" && parsed.apiUrl.trim() ? normalizeApiOrigin(parsed.apiUrl) : fallbackApiUrl ? normalizeApiOrigin(fallbackApiUrl) : void 0;
    const orgs = /* @__PURE__ */ Object.create(null);
    if (isRecord(parsed.orgs)) {
      for (const [key, value] of Object.entries(parsed.orgs)) {
        const record = parseOrgRecord(value);
        if (!record) {
          throw new Error(
            "Stored Kody credentials are invalid. Run `kody login`."
          );
        }
        const slug = (record.org ?? key).trim().toLowerCase();
        if (!slug) {
          throw new Error(
            "Stored Kody credentials are invalid. Run `kody login`."
          );
        }
        orgs[slug] = { ...record, org: slug };
      }
    }
    const pending = parsed.pending !== void 0 ? parseOrgRecord(parsed.pending) : void 0;
    if (parsed.pending !== void 0 && !pending) {
      throw new Error("Stored Kody credentials are invalid. Run `kody login`.");
    }
    const activeOrgRaw = typeof parsed.activeOrg === "string" ? parsed.activeOrg.trim().toLowerCase() : null;
    const activeOrg = activeOrgRaw && orgs[activeOrgRaw] ? activeOrgRaw : Object.keys(orgs).sort((a, b) => a.localeCompare(b))[0] ?? null;
    return {
      version: 2,
      mcpUrl,
      ...apiUrl ? { apiUrl } : {},
      activeOrg,
      orgs,
      ...pending ? { pending } : {}
    };
  }
  if (parsed.version === 1) {
    const credentials = parseCredentials(JSON.stringify(parsed));
    const migrated = migrateV1ToMultiOrg(credentials);
    if (fallbackApiUrl && !migrated.apiUrl) {
      return { ...migrated, apiUrl: normalizeApiOrigin(fallbackApiUrl) };
    }
    return migrated;
  }
  throw new Error("Stored Kody credentials are invalid. Run `kody login`.");
}
function migrateV1ToMultiOrg(credentials) {
  const record = credentialsToRecord(withDerivedIssuer(credentials));
  const apiUrl = credentials.apiUrl ? normalizeApiOrigin(credentials.apiUrl) : void 0;
  const slug = typeof credentials.org === "string" && credentials.org.trim() ? credentials.org.trim().toLowerCase() : null;
  if (slug) {
    return {
      version: 2,
      mcpUrl: credentials.mcpUrl,
      ...apiUrl ? { apiUrl } : {},
      activeOrg: slug,
      orgs: { [slug]: { ...record, org: slug } }
    };
  }
  return {
    version: 2,
    mcpUrl: credentials.mcpUrl,
    ...apiUrl ? { apiUrl } : {},
    activeOrg: null,
    orgs: {},
    pending: record
  };
}
function parseCredentials(raw) {
  const parsed = JSON.parse(raw);
  if (parsed.version !== 1 || !parsed.accessToken || !parsed.clientId) {
    throw new Error("Stored Kody credentials are invalid. Run `kody login`.");
  }
  const withOrg = typeof parsed.org === "string" && parsed.org.trim() ? { ...parsed, org: parsed.org.trim().toLowerCase() } : parsed;
  return withDerivedIssuer(withOrg);
}
function readAccountStore(store, mcpUrl, apiUrl) {
  const raw = store.get();
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!isRecord(parsed) || parsed.version !== 3) {
    const entry = isRecord(parsed) && parsed.version === 2 ? parsed.account : void 0;
    const key = isRecord(entry) && typeof entry.key === "string" ? entry.key : legacyCredentialAccount;
    const identity = isRecord(entry) ? parseAccountIdentity(entry.identity) : void 0;
    return {
      version: 3,
      activeAccount: key,
      accounts: {
        [key]: {
          ...identity ? { identity } : {},
          store: parseCredentialStore(raw, mcpUrl, apiUrl)
        }
      }
    };
  }
  if (typeof parsed.activeAccount !== "string" || !isRecord(parsed.accounts)) {
    throw new Error("Stored Kody accounts are invalid. Run `kody login`.");
  }
  const accounts = /* @__PURE__ */ Object.create(null);
  for (const [key, value] of Object.entries(parsed.accounts)) {
    if (!isRecord(value) || !isRecord(value.store)) {
      throw new Error("Stored Kody accounts are invalid. Run `kody login`.");
    }
    const identity = parseAccountIdentity(value.identity);
    accounts[key] = {
      ...identity ? { identity } : {},
      store: parseCredentialStore(JSON.stringify(value.store), mcpUrl, apiUrl)
    };
  }
  return { version: 3, activeAccount: parsed.activeAccount, accounts };
}
function parseAccountIdentity(value) {
  return isRecord(value) && typeof value.id === "string" ? {
    id: value.id,
    ...typeof value.username === "string" ? { username: value.username } : {}
  } : void 0;
}
function serializeAccountStore(snapshot) {
  const entries = Object.entries(snapshot.accounts);
  if (entries.length === 1) {
    const [key, { store, identity }] = entries[0];
    return JSON.stringify(
      key === legacyCredentialAccount && !identity ? store : { ...store, account: { key, identity } }
    );
  }
  return JSON.stringify(snapshot);
}
function selectedAccount(snapshot) {
  return accountSelection.getStore() ?? snapshot?.activeAccount ?? legacyCredentialAccount;
}
function readStore(store, mcpUrl, apiUrl) {
  const snapshot = readAccountStore(store, mcpUrl, apiUrl);
  return snapshot?.accounts[selectedAccount(snapshot)]?.store ?? null;
}
function mergeAccountStore(existing, snapshot, options) {
  const account = selectedAccount(existing);
  const previousIdentity = existing?.accounts[account]?.identity;
  const identity = options?.identity && previousIdentity?.id === options.identity.id ? {
    ...previousIdentity,
    ...options.identity,
    username: options.identity.username ?? previousIdentity.username
  } : options?.identity ?? previousIdentity;
  const accounts = {
    ...existing?.accounts,
    [account]: { store: snapshot, ...identity ? { identity } : {} }
  };
  const legacy = accounts[legacyCredentialAccount];
  if (legacy && !legacy.identity && options?.legacyIdentity)
    accounts[legacyCredentialAccount] = {
      ...legacy,
      identity: options.legacyIdentity
    };
  const activeAccount = options?.activateAccount ? account : existing?.activeAccount ?? account;
  return { version: 3, activeAccount, accounts };
}
function emptyStore(mcpUrl, apiUrl) {
  return {
    version: 2,
    mcpUrl,
    ...apiUrl ? { apiUrl: normalizeApiOrigin(apiUrl) } : {},
    activeOrg: null,
    orgs: {}
  };
}
function loadAccountStoreForTarget(target, mcpUrl, apiUrl, backend, resolution) {
  const store = resolveBackend(target, backend, resolution);
  try {
    const loaded = readAccountStore(store, mcpUrl, apiUrl);
    if (loaded) return loaded;
  } catch (error) {
    if (!(store.kind === "keyring" && !backend)) throw error;
  }
  if (store.kind === "keyring" && !backend) {
    return readAccountStore(fileBackendFor(target, resolution), mcpUrl, apiUrl);
  }
  return null;
}
function loadAccountStore(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const target = credentialStoreTarget(mcpUrl, options?.apiUrl);
  const loaded = loadAccountStoreForTarget(
    target,
    mcpUrl,
    options?.apiUrl,
    backend,
    resolution
  );
  if (loaded) return loaded;
  if (!backend) {
    const legacy = legacyPairedMcpTarget(mcpUrl, options?.apiUrl);
    if (legacy) {
      return loadAccountStoreForTarget(
        legacy,
        mcpUrl,
        options?.apiUrl,
        void 0,
        resolution
      );
    }
  }
  return null;
}
function loadCredentialStore(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const loaded = loadAccountStore(mcpUrl, backend, resolution, options);
  return loaded?.accounts[selectedAccount(loaded)]?.store ?? null;
}
function listStoredAccounts(mcpUrl, backend, resolution, options) {
  const loaded = loadAccountStore(mcpUrl, backend, resolution, options);
  if (!loaded) return [];
  return Object.entries(loaded.accounts).map(([key, { identity }]) => ({
    key,
    ...identity?.username ? { username: identity.username } : {},
    active: key === loaded.activeAccount
  }));
}
function credentialAccountForPerson(mcpUrl, apiUrl, personId) {
  const snapshot = loadAccountStore(mcpUrl, void 0, void 0, { apiUrl });
  return Object.entries(snapshot?.accounts ?? {}).find(
    ([, row]) => row.identity?.id === personId
  )?.[0];
}
function credentialAccountKey(mcpUrl, apiUrl, selector) {
  if (selector === void 0 && accountSelection.getStore())
    return accountSelection.getStore();
  const rows = listStoredAccounts(mcpUrl, void 0, void 0, { apiUrl });
  if (selector === void 0)
    return rows.find((row) => row.active)?.key ?? legacyCredentialAccount;
  const value = selector.replace(/^@/, "").toLowerCase();
  const match = rows.find((row) => row.key === value) ?? rows.find((row) => row.username?.toLowerCase() === value);
  if (!match)
    throw new Error("No saved login for that account. Run `kody account list`.");
  return match.key;
}
function setActiveCredentialAccount(mcpUrl, apiUrl, key, resolution) {
  const target = credentialStoreTarget(mcpUrl, apiUrl);
  withStoreLock(storeLockPath(target, void 0, resolution), () => {
    const snapshot = loadAccountStore(mcpUrl, void 0, resolution, {
      apiUrl
    });
    if (!snapshot || !Object.hasOwn(snapshot.accounts, key))
      throw new Error(
        "No saved login for that account. Run `kody account list`."
      );
    commitAccountStore({
      target,
      store: resolveBackend(target, void 0, resolution),
      backend: void 0,
      resolution,
      next: { ...snapshot, activeAccount: key },
      mcpUrl,
      apiUrl,
      operation: "save"
    });
  });
}
function saveCredentialStore(snapshot, backend, resolution, apiUrl, accountOptions) {
  const target = credentialStoreTarget(
    snapshot.mcpUrl,
    apiUrl ?? snapshot.apiUrl
  );
  return withStoreLock(storeLockPath(target, backend, resolution), () => {
    const existing = loadAccountStore(snapshot.mcpUrl, backend, resolution, {
      apiUrl
    });
    return {
      backend: commitAccountStore({
        target,
        store: resolveBackend(target, backend, resolution),
        backend,
        resolution,
        next: mergeAccountStore(existing, snapshot, accountOptions),
        mcpUrl: snapshot.mcpUrl,
        apiUrl: apiUrl ?? snapshot.apiUrl,
        operation: "save"
      })
    };
  });
}
function loadCredentials(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const accounts = loadAccountStore(
    mcpUrl,
    backend,
    resolution,
    options?.apiUrl ? { apiUrl: options.apiUrl } : void 0
  );
  const account = selectedAccount(accounts);
  const snapshot = accounts?.accounts[account]?.store;
  if (!snapshot) return null;
  const own = (credentials) => {
    if (credentials) credentialAccounts.set(credentials, account);
    return credentials;
  };
  const direct = pickCredentialsFromStore(snapshot, options?.org);
  if (direct || !options?.org || !options?.allowUserOwnedFallback) {
    return own(direct);
  }
  const fallback = pickCredentialsFromStore(snapshot);
  if (fallback && fallback.orgBinding === "user" && fallback.accessToken.startsWith("kody_at_")) {
    return own(fallback);
  }
  return null;
}
function loadPendingCredentials(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const accounts = loadAccountStore(mcpUrl, backend, resolution, options);
  const account = selectedAccount(accounts);
  const snapshot = accounts?.accounts[account]?.store;
  if (!snapshot?.pending) return null;
  const credentials = recordToCredentials(
    snapshot.mcpUrl,
    snapshot.pending,
    void 0,
    snapshot.apiUrl
  );
  credentialAccounts.set(credentials, account);
  return credentials;
}
function pickCredentialsFromStore(snapshot, org) {
  const requested = org?.trim().toLowerCase();
  if (requested) {
    const record = snapshot.orgs[requested];
    if (record) {
      return recordToCredentials(
        snapshot.mcpUrl,
        record,
        requested,
        snapshot.apiUrl
      );
    }
    if (snapshot.pending && Object.keys(snapshot.orgs).length === 0) {
      return recordToCredentials(
        snapshot.mcpUrl,
        snapshot.pending,
        void 0,
        snapshot.apiUrl
      );
    }
    return null;
  }
  if (snapshot.activeOrg && snapshot.orgs[snapshot.activeOrg]) {
    return recordToCredentials(
      snapshot.mcpUrl,
      snapshot.orgs[snapshot.activeOrg],
      snapshot.activeOrg,
      snapshot.apiUrl
    );
  }
  if (snapshot.pending) {
    return recordToCredentials(
      snapshot.mcpUrl,
      snapshot.pending,
      void 0,
      snapshot.apiUrl
    );
  }
  const only = Object.keys(snapshot.orgs);
  if (only.length === 1) {
    const slug = only[0];
    return recordToCredentials(
      snapshot.mcpUrl,
      snapshot.orgs[slug],
      slug,
      snapshot.apiUrl
    );
  }
  return null;
}
function saveCredentials(credentials, backend, resolution, options) {
  const target = credentialStoreTarget(
    credentials.mcpUrl,
    options?.apiUrl ?? credentials.apiUrl
  );
  return withStoreLock(
    storeLockPath(target, backend, resolution),
    () => saveCredentialsLocked(credentials, backend, resolution, options)
  );
}
function saveCredentialsLocked(credentials, backend, resolution, options) {
  const mcpUrl = credentials.mcpUrl;
  const apiUrl = options?.apiUrl ?? credentials.apiUrl;
  const normalizedApiUrl = apiUrl ? normalizeApiOrigin(apiUrl) : void 0;
  const existing = loadCredentialStore(
    mcpUrl,
    backend,
    resolution,
    normalizedApiUrl ? { apiUrl: normalizedApiUrl } : void 0
  ) ?? emptyStore(mcpUrl, normalizedApiUrl);
  const slug = typeof credentials.org === "string" && credentials.org.trim() ? credentials.org.trim().toLowerCase() : null;
  const record = credentialsToRecord({
    ...credentials,
    ...slug ? { org: slug } : {},
    ...normalizedApiUrl ? { apiUrl: normalizedApiUrl } : {},
    authorizationServerUrl: withDerivedIssuer(credentials).authorizationServerUrl
  });
  const activate = options?.activate !== false;
  let next;
  if (slug) {
    const currentActive = typeof existing.activeOrg === "string" && existing.activeOrg.length > 0 && existing.orgs[existing.activeOrg] ? existing.activeOrg : null;
    next = {
      version: 2,
      mcpUrl,
      ...normalizedApiUrl ? { apiUrl: normalizedApiUrl } : existing.apiUrl ? { apiUrl: existing.apiUrl } : {},
      activeOrg: activate || !currentActive ? slug : currentActive,
      orgs: {
        ...existing.orgs,
        [slug]: { ...record, org: slug }
      },
      // Keep an unresolved legacy session unless this save is promoting it
      // (pending tokens matched / were the only login being named).
      // Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
      ...existing.pending && existing.pending.accessToken !== record.accessToken ? { pending: existing.pending } : {}
    };
  } else {
    next = {
      version: 2,
      mcpUrl,
      ...normalizedApiUrl ? { apiUrl: normalizedApiUrl } : existing.apiUrl ? { apiUrl: existing.apiUrl } : {},
      activeOrg: existing.activeOrg,
      orgs: existing.orgs,
      pending: record
    };
  }
  return saveCredentialStore(
    next,
    backend,
    resolution,
    normalizedApiUrl,
    options
  );
}
function saveInteractiveLogin(credentials, input) {
  const { apiUrl, backend, resolution } = input;
  const target = credentialStoreTarget(credentials.mcpUrl, apiUrl);
  return withStoreLock(
    storeLockPath(target, backend, resolution),
    () => saveInteractiveLoginLocked(credentials, input)
  );
}
function saveInteractiveLoginLocked(credentials, input) {
  const { apiUrl, identity, legacyIdentity, backend, resolution } = input;
  const existing = loadAccountStore(credentials.mcpUrl, backend, resolution, {
    apiUrl
  });
  const selected = accountSelection.getStore();
  const known = identity && Object.entries(existing?.accounts ?? {}).find(
    ([, row]) => row.identity?.id === identity.id
  )?.[0];
  const legacy = existing?.accounts[legacyCredentialAccount];
  const legacyId = legacy?.identity?.id ?? legacyIdentity?.id;
  const account = known ?? (identity ? legacyId === identity.id ? legacyCredentialAccount : identity.id : legacyCredentialAccount);
  if (selected && selected !== account)
    throw new Error("This login belongs to a different account.");
  if (input.requireNewAccount && (!identity || known || legacyId === identity.id))
    throw new Error("Choose a different account in the browser to add it.");
  if (!identity && existing && (existing.activeAccount !== legacyCredentialAccount || legacy?.identity))
    throw new Error(
      "Could not identify the account for this login. Please try again."
    );
  input.validateDestination?.(existing?.accounts[account]?.store);
  return withCredentialAccount(
    account,
    () => saveCredentials(credentials, backend, resolution, {
      apiUrl,
      identity,
      legacyIdentity,
      activateAccount: selected === void 0
    })
  );
}
function promotePendingOrg(mcpUrl, org, backend, resolution, options) {
  const target = credentialStoreTarget(mcpUrl, options?.apiUrl);
  return withStoreLock(storeLockPath(target, backend, resolution), () => {
    const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options);
    if (!snapshot?.pending) return snapshot;
    const slug = org.trim().toLowerCase();
    if (!slug) {
      throw new Error(
        "Organization slug is required to finish credential migration."
      );
    }
    const existingNamed = snapshot.orgs[slug];
    const orgs = existingNamed ? snapshot.orgs : {
      ...snapshot.orgs,
      [slug]: { ...snapshot.pending, org: slug }
    };
    const activeIsNamed = typeof snapshot.activeOrg === "string" && snapshot.activeOrg.length > 0 && snapshot.orgs[snapshot.activeOrg] != null;
    const next = {
      version: 2,
      mcpUrl: snapshot.mcpUrl,
      ...snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {},
      activeOrg: activeIsNamed ? snapshot.activeOrg : slug,
      orgs
    };
    saveCredentialStore(next, backend, resolution, options?.apiUrl);
    return next;
  });
}
function setActiveOrg(mcpUrl, org, backend, resolution, options) {
  const target = credentialStoreTarget(mcpUrl, options?.apiUrl);
  return withStoreLock(storeLockPath(target, backend, resolution), () => {
    const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options);
    if (!snapshot) {
      throw new Error("Not logged in. Run `kody login`.");
    }
    const slug = org.trim().toLowerCase();
    if (!snapshot.orgs[slug]) {
      const known = listOrgSlugs(snapshot);
      throw new Error(
        known.length > 0 ? `No login stored for org "${slug}". Logged-in orgs: ${known.join(", ")}. Run \`kody login --org ${slug}\`.` : `No login stored for org "${slug}". Run \`kody login --org ${slug}\`.`
      );
    }
    const next = {
      ...snapshot,
      activeOrg: slug
    };
    saveCredentialStore(next, backend, resolution, options?.apiUrl);
    return next;
  });
}
function listOrgSlugs(snapshot) {
  return Object.keys(snapshot.orgs).sort((a, b) => a.localeCompare(b));
}
function listStoredOrgs(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const snapshot = loadCredentialStore(mcpUrl, backend, resolution, options);
  if (!snapshot) return [];
  const rows = listOrgSlugs(snapshot).map((slug) => ({
    slug,
    active: snapshot.activeOrg === slug
  }));
  if (snapshot.pending && rows.length === 0) {
    rows.push({ slug: "(pending)", active: true, pending: true });
  }
  return rows;
}
function deleteCredentialsForTarget(target, mcpUrl, backend, resolution, options) {
  return withStoreLock(
    storeLockPath(target, backend, resolution),
    () => deleteCredentialsForTargetLocked(
      target,
      mcpUrl,
      backend,
      resolution,
      options
    )
  );
}
function deleteCredentialsForTargetLocked(target, mcpUrl, backend, resolution, options) {
  const store = resolveBackend(target, backend, resolution);
  const snapshot = (() => {
    try {
      return readStore(store, mcpUrl, options?.apiUrl);
    } catch {
      return null;
    }
  })();
  if (!options?.org) {
    if (!snapshot) {
      if (store.kind === "keyring" && !backend) {
        const file = fileBackendFor(target, resolution);
        const fileSnap = readStore(file, mcpUrl, options?.apiUrl);
        if (!fileSnap) return { deleted: false, backend: store, remaining: 0 };
        return deleteCredentialsForTarget(
          target,
          mcpUrl,
          file,
          resolution,
          options
        );
      }
      return { deleted: false, backend: store, remaining: 0 };
    }
    const targetOrg = snapshot.activeOrg ?? (snapshot.pending ? null : listOrgSlugs(snapshot)[0] ?? null);
    if (targetOrg) {
      return deleteOrgFromStore(
        target,
        snapshot,
        targetOrg,
        store,
        backend,
        resolution
      );
    }
    if (snapshot.pending) {
      const next = {
        version: 2,
        mcpUrl: snapshot.mcpUrl,
        ...snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {},
        activeOrg: snapshot.activeOrg,
        orgs: snapshot.orgs
      };
      if (Object.keys(next.orgs).length === 0) {
        return wipeStore(target, store, backend, resolution);
      }
      const landed = commitAccountStore({
        target,
        store,
        backend,
        resolution,
        next: mergeAccountStore(
          readAccountStore(store, next.mcpUrl, next.apiUrl),
          next
        ),
        mcpUrl: next.mcpUrl,
        apiUrl: next.apiUrl,
        operation: "logout"
      });
      return {
        deleted: true,
        backend: landed,
        remaining: Object.keys(next.orgs).length
      };
    }
    return wipeStore(target, store, backend, resolution);
  }
  const slug = options.org.trim().toLowerCase();
  if (!snapshot) {
    if (store.kind === "keyring" && !backend) {
      const file = fileBackendFor(target, resolution);
      const fileSnap = readStore(file, mcpUrl, options?.apiUrl);
      if (!fileSnap) return { deleted: false, backend: store, remaining: 0 };
      return deleteCredentialsForTarget(
        target,
        mcpUrl,
        file,
        resolution,
        options
      );
    }
    return { deleted: false, backend: store, remaining: 0 };
  }
  return deleteOrgFromStore(target, snapshot, slug, store, backend, resolution);
}
function deleteCredentials(mcpUrl = defaultMcpUrl, backend, resolution, options) {
  const target = credentialStoreTarget(mcpUrl, options?.apiUrl);
  return withStoreLock(storeLockPath(target, backend, resolution), () => {
    const result = deleteCredentialsForTarget(
      target,
      mcpUrl,
      backend,
      resolution,
      options
    );
    if (result.deleted || backend) return result;
    const legacy = legacyPairedMcpTarget(mcpUrl, options?.apiUrl);
    if (!legacy) return result;
    return deleteCredentialsForTarget(
      legacy,
      mcpUrl,
      void 0,
      resolution,
      options
    );
  });
}
function deleteOrgFromStore(target, snapshot, slug, store, backend, resolution) {
  if (!snapshot.orgs[slug]) {
    return {
      deleted: false,
      backend: store,
      remaining: Object.keys(snapshot.orgs).length + (snapshot.pending ? 1 : 0)
    };
  }
  const { [slug]: _removed, ...rest } = snapshot.orgs;
  const remainingSlugs = Object.keys(rest);
  if (remainingSlugs.length === 0 && !snapshot.pending) {
    return wipeStore(target, store, backend, resolution);
  }
  const nextActive = snapshot.activeOrg === slug ? remainingSlugs.sort((a, b) => a.localeCompare(b))[0] ?? null : snapshot.activeOrg;
  const next = {
    version: 2,
    mcpUrl: snapshot.mcpUrl,
    ...snapshot.apiUrl ? { apiUrl: snapshot.apiUrl } : {},
    activeOrg: nextActive,
    orgs: rest,
    ...snapshot.pending ? { pending: snapshot.pending } : {}
  };
  const landed = commitAccountStore({
    target,
    store,
    backend,
    resolution,
    next: mergeAccountStore(
      readAccountStore(store, snapshot.mcpUrl, snapshot.apiUrl),
      next
    ),
    mcpUrl: snapshot.mcpUrl,
    apiUrl: snapshot.apiUrl,
    operation: "logout"
  });
  return { deleted: true, backend: landed, remaining: remainingSlugs.length };
}
function wipeStore(target, store, backend, resolution) {
  const snapshot = readAccountStore(store, target);
  const commit = (next) => commitAccountStore({
    target,
    store,
    backend,
    resolution,
    next,
    mcpUrl: target,
    operation: "logout"
  });
  if (snapshot && Object.keys(snapshot.accounts).length > 1) {
    const key = selectedAccount(snapshot);
    const { [key]: removed, ...accounts } = snapshot.accounts;
    if (!removed) return { deleted: false, backend: store, remaining: 0 };
    const landed = commit({
      ...snapshot,
      accounts,
      activeAccount: snapshot.activeAccount === key ? Object.keys(accounts)[0] : snapshot.activeAccount
    });
    return { deleted: true, backend: landed, remaining: 0 };
  }
  const file = store.kind === "keyring" && !backend ? fileBackendFor(target, resolution) : null;
  const deleted = snapshot !== null || (file?.get() ?? null) !== null;
  commit(null);
  return { deleted, backend: store, remaining: 0 };
}

export {
  windowsCommandLine,
  killProcessTree,
  raiseSignal,
  secretServiceKeyringOptions,
  KeychainTimeoutError,
  createKeyringEntry,
  createAsyncKeyringEntry,
  legacyCredentialAccount,
  withOwningCredentialAccount,
  withCredentialAccount,
  hasCredentialAccountSelection,
  accountForMcpUrl,
  fileStorePath,
  cliConfigDir,
  createFileBackend,
  createKeyringBackend,
  fileCredentialStoreForced,
  resolveBackend,
  parseCredentialStore,
  migrateV1ToMultiOrg,
  parseCredentials,
  loadCredentialStore,
  listStoredAccounts,
  credentialAccountForPerson,
  credentialAccountKey,
  setActiveCredentialAccount,
  loadCredentials,
  loadPendingCredentials,
  saveCredentials,
  saveInteractiveLogin,
  promotePendingOrg,
  setActiveOrg,
  listStoredOrgs,
  deleteCredentials
};
