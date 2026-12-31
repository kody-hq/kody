import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  orgSlugFromFlag
} from "./chunk-IA54KTZS.js";
import {
  openApiGet
} from "./chunk-AVZBNYZ7.js";
import {
  defaultApiUrl
} from "./chunk-G3ETQIRG.js";

// src/discover-login-identity.ts
async function discoverLoginIdentity(input) {
  const payload = await openApiGet({
    token: input.accessToken,
    apiUrl: input.apiUrl ?? defaultApiUrl,
    path: "v1/me",
    fetchFn: input.fetchFn,
    ...input.org ? { org: input.org } : {}
  });
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(
      "Could not determine the organization for this login (metaGetCurrentUser returned no result)."
    );
  }
  const record = payload;
  const orgSlug = typeof record.org?.slug === "string" ? record.org.slug : null;
  if (!orgSlug) {
    throw new Error(
      "Could not determine the organization for this login (metaGetCurrentUser returned no org.slug)."
    );
  }
  const account = {};
  if (typeof record.display_name === "string" && record.display_name.trim()) {
    account.displayName = record.display_name.trim();
  }
  if (typeof record.email === "string" && record.email.trim()) {
    account.email = record.email.trim();
  }
  if (typeof record.username === "string" && record.username.trim()) {
    account.username = record.username.trim();
  }
  return {
    org: orgSlugFromFlag(orgSlug),
    account,
    ...typeof record.user_id === "string" && /^[a-f0-9]{64}$/.test(record.user_id) ? { personId: record.user_id } : {}
  };
}

export {
  discoverLoginIdentity
};
