import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  resolveLocalKodySession
} from "./chunk-Q37KTU7R.js";
import {
  defaultMockSessionId,
  resetMockStorage
} from "./chunk-FWZKAGYG.js";
import "./chunk-DWNQLNSV.js";
import {
  runRemoteExecuteWithToken
} from "./chunk-RK7Z2O74.js";
import {
  loadPackageManifest
} from "./chunk-JZVYLD6I.js";
import "./chunk-AXHBQLFY.js";
import "./chunk-7PQPGAFX.js";
import "./chunk-KHZYP6U4.js";
import {
  withLocalRanOn
} from "./chunk-4IXWCA3X.js";
import {
  resolveExecuteInvokeCode
} from "./chunk-C5IMDLY7.js";
import "./chunk-AVZBNYZ7.js";
import "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/dev/execute-local-package.ts
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
async function findLocalPackageExport(input) {
  let manifest;
  try {
    manifest = await loadPackageManifest(input.cwd);
  } catch {
    return null;
  }
  if (!input.modulePath) return null;
  const raw = JSON.parse(await readFile(manifest.packageJsonPath, "utf8"));
  const exports = typeof raw.exports === "string" ? { ".": raw.exports } : raw.exports ?? {};
  const modulePath = await realpath(
    resolve(input.cwd ?? process.cwd(), input.modulePath)
  );
  const exportKey = input.exportKey?.trim().replace(/^\.\//, "");
  for (const [key, target] of Object.entries(exports)) {
    const conditional = target;
    const path = typeof target === "string" ? target : conditional?.import ?? conditional?.default;
    if (typeof path !== "string") continue;
    if (exportKey !== void 0) {
      if (key.replace(/^\.\//, "") === exportKey) return { manifest, key };
      continue;
    }
    const exportedPath = await realpath(resolve(manifest.root, path)).catch(
      () => null
    );
    if (exportedPath === modulePath) return { manifest, key };
  }
  return null;
}
async function executeLocalPackageExport(input) {
  if (input.resetStorage) {
    await resetMockStorage({
      sessionId: defaultMockSessionId(),
      cwd: input.export.manifest.root,
      onStatus: input.onStatus
    });
  }
  const session = await resolveLocalKodySession({
    manifest: input.export.manifest,
    onStatus: input.onStatus,
    passthroughHosts: input.passthroughHosts,
    allowPrivateNetwork: input.allowPrivateNetwork
  });
  if (!session) {
    throw new Error("Local Kody is unavailable for package export execution.");
  }
  try {
    if (!session.api) {
      throw new Error(
        "Restart kody dev to register a private local Kody API session. On Windows, use the default per-user cache under LOCALAPPDATA, without a KODY_CACHE_DIR override pointing elsewhere."
      );
    }
    await session.sync();
    const suffix = input.export.key === "." ? "" : `/${input.export.key.replace(/^\.\//, "")}`;
    const code = resolveExecuteInvokeCode(
      `kody:${input.export.manifest.name}${suffix}`
    );
    const result = await runRemoteExecuteWithToken({
      code,
      params: input.params,
      conversationId: input.conversationId,
      credentials: input.credentials,
      apiUrl: session.api.origin,
      token: session.api.apiToken
    });
    const structured = result.structuredContent;
    if (result.isError && structured && typeof structured.error === "string" && typeof structured.errorCode === "string") {
      const { error: message, errorCode: code2, ...rest } = structured;
      result.structuredContent = { ...rest, error: { code: code2, message } };
    }
    return withLocalRanOn(result, session.ranOn);
  } finally {
    await session.close();
  }
}
export {
  executeLocalPackageExport,
  findLocalPackageExport
};
