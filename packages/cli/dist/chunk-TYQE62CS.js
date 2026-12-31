import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  KeychainTimeoutError,
  createFileBackend,
  createKeyringEntry,
  fileCredentialStoreForced
} from "./chunk-XC3KBVEO.js";
import {
  defaultApiUrl
} from "./chunk-G3ETQIRG.js";

// src/api-token-store.ts
import { homedir } from "node:os";
import { join } from "node:path";
function accountForApiUrl(apiUrl) {
  return `cli-api-token:${new URL(apiUrl).origin}`;
}
function apiTokenFileStorePath(apiUrl, home = homedir()) {
  const origin = new URL(apiUrl).host.replace(/[^a-zA-Z0-9.-]/g, "_");
  const base = process.platform === "win32" ? join(process.env.APPDATA || join(home, "AppData", "Roaming"), "kody") : process.platform === "darwin" ? join(home, "Library", "Application Support", "kody") : join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "kody");
  return join(base, `api-token-${origin}.json`);
}
function createApiTokenKeyringBackend(apiUrl) {
  const entry = createKeyringEntry(accountForApiUrl(apiUrl));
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
function fileBackendFor(apiUrl, resolution) {
  const path = resolution?.fileStorePath?.(apiUrl) ?? apiTokenFileStorePath(apiUrl);
  return createFileBackend(path);
}
function resolveApiTokenBackend(apiUrl, preferred, resolution) {
  if (preferred) return preferred;
  if (!resolution?.createKeyring && fileCredentialStoreForced()) {
    return fileBackendFor(apiUrl, resolution);
  }
  try {
    return (resolution?.createKeyring ?? createApiTokenKeyringBackend)(apiUrl);
  } catch {
    return fileBackendFor(apiUrl, resolution);
  }
}
function parseStoredApiToken(raw) {
  const parsed = JSON.parse(raw);
  if (parsed.version !== 1 || typeof parsed.token !== "string" || !parsed.token.startsWith("kody_at_") || typeof parsed.apiUrl !== "string" || typeof parsed.tokenId !== "string") {
    throw new Error(
      "Stored Kody API token is invalid. Run `kody auth bootstrap --code \u2026` again."
    );
  }
  return parsed;
}
function readParsed(store) {
  const raw = store.get();
  if (!raw) return null;
  return parseStoredApiToken(raw);
}
function loadStoredApiToken(apiUrl = defaultApiUrl, backend, resolution) {
  const store = resolveApiTokenBackend(apiUrl, backend, resolution);
  try {
    const loaded = readParsed(store);
    if (loaded) return loaded;
  } catch (error) {
    if (!(store.kind === "keyring" && !backend)) throw error;
  }
  if (store.kind === "keyring" && !backend) {
    return readParsed(fileBackendFor(apiUrl, resolution));
  }
  return null;
}
function deleteStoredApiToken(apiUrl = defaultApiUrl, backend, resolution) {
  const store = resolveApiTokenBackend(apiUrl, backend, resolution);
  let deleted = false;
  try {
    deleted = store.delete();
  } catch {
    deleted = false;
  }
  if (store.kind === "keyring" && !backend) {
    const file = fileBackendFor(apiUrl, resolution);
    deleted = file.delete() || deleted;
  }
  return { deleted, backend: store };
}

export {
  apiTokenFileStorePath,
  loadStoredApiToken,
  deleteStoredApiToken
};
