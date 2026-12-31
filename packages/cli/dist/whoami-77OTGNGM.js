import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  callPurposeCommands,
  describeCliCredential,
  noteActiveLoginCredential,
  resolveCliCredential,
  sessionPurposeCommands
} from "./chunk-SDKCMUIB.js";
import "./chunk-TYQE62CS.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/whoami.ts
function credentialJson(candidate, tokenId) {
  const id = tokenId;
  return {
    source: candidate.source,
    label: describeCliCredential(candidate),
    ...id ? { tokenId: id } : {},
    ...candidate.login?.org ? { org: candidate.login.org } : {}
  };
}
function formatShadowedCredentials(input) {
  const { credential, session } = input;
  const lines = [];
  for (const other of credential.shadowed) {
    lines.push(
      `also stored: ${describeCliCredential(other)} (not used: ${describeCliCredential(credential)} takes precedence)`
    );
  }
  if (session && session.source !== credential.source) {
    lines.push(
      `note: ${sessionPurposeCommands} use the ${describeCliCredential(session)} first; ${callPurposeCommands} use the ${describeCliCredential(credential)}.`
    );
  }
  return lines;
}
async function runWhoami(input) {
  const { tokenValues, mcpUrl, apiUrl, org, json, write } = input;
  const resolveInput = {
    tokenValues,
    mcpUrl,
    apiUrl,
    ...org ? { org } : {}
  };
  const session = resolveCliCredential({ ...resolveInput, purpose: "session" });
  let credential = resolveCliCredential(resolveInput);
  const { whoamiWithApiToken } = await import("./open-api-client-JW3KSNKO.js");
  let token;
  let loginOrg = null;
  if (credential?.token) {
    token = credential.token;
  } else {
    const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
    const login = await ensureOpenApiCredentials({ mcpUrl, org, apiUrl });
    noteActiveLoginCredential({ login });
    credential = credential ? { ...credential, login } : { source: "login", token: null, login, purpose: "call", shadowed: [] };
    token = login.accessToken;
    loginOrg = login.org ?? null;
  }
  const identity = await whoamiWithApiToken({
    token,
    apiUrl,
    ...org ? { org } : {}
  });
  const shadowedLines = formatShadowedCredentials({ credential, session });
  const loginStoredOrg = credential.source === "login" ? credential.login?.org ?? null : null;
  const requestedOrgSlug = org ?? loginOrg ?? loginStoredOrg ?? null;
  const serverOrgSlug = identity.org?.slug ?? null;
  const actingOrgSlug = serverOrgSlug ?? requestedOrgSlug;
  const actingOrgKind = identity.org?.kind ?? null;
  const workspaceVerified = serverOrgSlug !== null;
  const ignoredRequestedOrg = requestedOrgSlug && serverOrgSlug && requestedOrgSlug !== serverOrgSlug ? requestedOrgSlug : null;
  const distinctSessionCredential = session != null && session.source !== credential.source;
  const sessionOrgSlug = distinctSessionCredential && session.source === "login" ? session.login?.org ?? null : null;
  const sessionWorkspaceNote = sessionOrgSlug && actingOrgSlug && sessionOrgSlug !== actingOrgSlug ? `search/cloud-execute session credential may still act in @${sessionOrgSlug} (distinct from this call credential's workspace).` : null;
  const workspaceNote = actingOrgSlug ? `workspace: call credential acts in @${actingOrgSlug}${actingOrgKind ? ` (${actingOrgKind})` : ""}${workspaceVerified ? "" : " (local fallback; not server-confirmed)"}${ignoredRequestedOrg ? ` (server ignored requested @${ignoredRequestedOrg})` : ""}. Local execute is a compute venue, not a personal-workspace switch. Credentials cannot be moved between orgs \u2014 reconnect under the right workspace.` : "workspace: pass --org or set KODY_ORG (user-owned tokens default to your personal workspace when omitted). Local execute is a compute venue, not a personal-workspace switch. Credentials cannot be moved between orgs \u2014 reconnect under the right workspace.";
  if (json) {
    write(
      `${JSON.stringify(
        {
          apiUrl: identity.apiUrl,
          credential: credentialJson(credential, identity.token.id),
          otherCredentials: credential.shadowed.map(
            (other) => credentialJson(other)
          ),
          ...session && session.source !== credential.source ? { searchAndCloudExecuteCredential: credentialJson(session) } : {},
          ...actingOrgSlug ? {
            org: actingOrgSlug,
            workspace: {
              slug: actingOrgSlug,
              verified: workspaceVerified,
              ...actingOrgKind ? {
                kind: actingOrgKind,
                personal: actingOrgKind === "personal"
              } : {}
            }
          } : {},
          ...credential.source === "login" ? { scope: identity.token.scopes } : {},
          token: identity.token,
          user: identity.user,
          notes: [
            ...shadowedLines,
            workspaceNote,
            ...sessionWorkspaceNote ? [sessionWorkspaceNote] : []
          ]
        },
        null,
        2
      )}
`
    );
    return 0;
  }
  const userLine = identity.user ? `${identity.user.displayName} <${identity.user.email}>` : credential.source === "login" ? "(no profile)" : "(account:read not on this token)";
  write(
    [
      `api: ${identity.apiUrl}`,
      `credential: ${describeCliCredential(credential)} [${identity.token.id}]`,
      ...actingOrgSlug ? [
        `org: ${actingOrgSlug}${actingOrgKind ? ` (${actingOrgKind} workspace)` : ""}${workspaceVerified ? "" : " (unverified local fallback)"}`
      ] : [],
      `user: ${userLine}`,
      `scopes: ${identity.token.scopes.join(", ") || "(none)"}`,
      `expires: ${identity.token.expiresAt ?? "unknown"}`,
      ...shadowedLines,
      workspaceNote,
      ...sessionWorkspaceNote ? [sessionWorkspaceNote] : [],
      ""
    ].join("\n")
  );
  return 0;
}
export {
  runWhoami
};
