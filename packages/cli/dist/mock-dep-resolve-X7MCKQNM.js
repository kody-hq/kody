import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  resolveLocalExecuteBearer
} from "./chunk-QTGZCGZ2.js";
import {
  resolveScopedApiToken
} from "./chunk-BVPGVMHT.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-TYQE62CS.js";
import "./chunk-XC3KBVEO.js";
import {
  defaultApiUrl,
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/mock-dep-resolve.ts
async function tryResolveMockDepResolve(input) {
  const apiUrl = input.apiUrl ?? defaultApiUrl;
  const mcpUrl = input.mcpUrl ?? defaultMcpUrl;
  const scoped = resolveScopedApiToken({
    tokenValues: input.tokenValues,
    apiUrl,
    env: input.env
  });
  if (scoped) {
    return {
      apiUrl,
      token: scoped,
      ...input.org ? { org: input.org } : {}
    };
  }
  try {
    const token = await resolveLocalExecuteBearer({
      tokenValues: input.tokenValues,
      apiUrl,
      mcpUrl,
      purpose: "mock kody:@ dependency resolve",
      ...input.org ? { org: input.org } : {},
      env: input.env
    });
    return {
      apiUrl,
      token,
      ...input.org ? { org: input.org } : {}
    };
  } catch {
    return void 0;
  }
}
export {
  tryResolveMockDepResolve
};
