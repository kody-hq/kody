import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";

// src/execution-context/package-graph-cache.ts
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";
var slotKeyVersion = 2;
function slotKey(scope) {
  const imports = [...new Set(scope.imports)].sort(
    (left, right) => left < right ? -1 : left > right ? 1 : 0
  );
  return createHash("sha256").update(
    JSON.stringify([slotKeyVersion, scope.apiUrl, scope.requester, imports])
  ).digest("hex");
}
function packageGraphCacheDir(cacheDir = userCacheDir()) {
  return join(cacheDir, "package-graphs");
}
function clearPackageGraphCache(dir = packageGraphCacheDir()) {
  rmSync(dir, { recursive: true, force: true });
}
var staleTempFileMs = 6e4;
function createPackageGraphCache(options = {}) {
  const dir = options.dir ?? packageGraphCacheDir();
  const maxEntries = options.maxEntries ?? 32;
  const fileNames = () => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const entryNames = () => fileNames().filter((name) => name.endsWith(".json"));
  const evict = () => {
    for (const name of fileNames().filter((n) => n.endsWith(".tmp"))) {
      try {
        const path = join(dir, name);
        if (Date.now() - statSync(path).mtimeMs > staleTempFileMs) {
          rmSync(path, { force: true });
        }
      } catch {
      }
    }
    const names = entryNames();
    if (names.length <= maxEntries) return;
    const byAge = names.map((name) => {
      try {
        return { name, usedMs: statSync(join(dir, name)).mtimeMs };
      } catch {
        return { name, usedMs: 0 };
      }
    }).sort((left, right) => left.usedMs - right.usedMs);
    for (const { name } of byAge.slice(0, names.length - maxEntries)) {
      rmSync(join(dir, name), { force: true });
    }
  };
  return {
    get size() {
      return entryNames().length;
    },
    slot(scope) {
      const key = slotKey(scope);
      const path = join(dir, `${key}.json`);
      return {
        get: () => {
          let text;
          try {
            text = readFileSync(path, "utf8");
          } catch {
            return void 0;
          }
          const graph = parseStoredGraph(text);
          if (!graph) {
            removeQuietly(path);
            return void 0;
          }
          const now = /* @__PURE__ */ new Date();
          try {
            utimesSync(path, now, now);
          } catch {
          }
          return graph;
        },
        set: (graph) => {
          if (!graph.revision) return;
          const temp = join(dir, `${key}.${randomUUID()}.tmp`);
          try {
            mkdirSync(dir, { recursive: true, mode: 448 });
            writeFileSync(temp, JSON.stringify(toStoredGraph(graph)), {
              mode: 384
            });
            renameSync(temp, path);
            evict();
          } catch {
            removeQuietly(temp);
          }
        }
      };
    }
  };
}
function removeQuietly(path) {
  try {
    rmSync(path, { force: true });
  } catch {
  }
}
function toStoredGraph(graph) {
  const { reused: _reused, modules, ...rest } = graph;
  return {
    ...rest,
    revision: graph.revision,
    modules: modules.map(
      (module) => module.wasm ? {
        name: module.name,
        wasmBase64: Buffer.from(module.wasm).toString("base64")
      } : { name: module.name, esModule: module.esModule }
    )
  };
}
function parseStoredGraph(text) {
  let stored;
  try {
    stored = JSON.parse(text);
  } catch {
    return void 0;
  }
  if (typeof stored?.revision !== "string" || !Array.isArray(stored.modules) || !Array.isArray(stored.imports)) {
    return void 0;
  }
  const modules = [];
  for (const module of stored.modules) {
    if (typeof module?.name !== "string") return void 0;
    if ("wasmBase64" in module && typeof module.wasmBase64 === "string") {
      modules.push({
        name: module.name,
        wasm: new Uint8Array(Buffer.from(module.wasmBase64, "base64"))
      });
    } else if ("esModule" in module && typeof module.esModule === "string") {
      modules.push({ name: module.name, esModule: module.esModule });
    } else {
      return void 0;
    }
  }
  return { ...stored, modules };
}

export {
  packageGraphCacheDir,
  clearPackageGraphCache,
  createPackageGraphCache
};
