import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import "./chunk-XNDQ27F5.js";

// src/app-commands.ts
import { readFile, writeFile } from "node:fs/promises";
var appFetchOutMaxBytes = 10 * 1024 * 1024;
var appFetchUsage = 'Usage: kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"]... [--body <text | @file>] [--out <file>] [--redirect <follow | manual>] [--synthetic] [--json]';
var appListUsage = "Usage: kody app list [--org <slug>] [--json]";
var appOpenLinkUsage = "Usage: kody app open-link <@org/app | hosted-url> [path] [--json]";
function normalizeOrgSlug(value) {
  return value.trim().replace(/^@/, "").toLowerCase();
}
function appAddressOrg(address) {
  const match = /^@([^/\s]+)\//.exec(address.trim());
  return match?.[1] ? normalizeOrgSlug(match[1]) : null;
}
function parseAppTarget(input, usage) {
  const [app, path, ...extra] = input.positionals;
  if (!app || extra.length > 0) throw new Error(usage);
  const addressOrg = appAddressOrg(app);
  if (input.org && addressOrg !== normalizeOrgSlug(input.org)) {
    throw new Error(
      addressOrg ? `The app address already names the org (@${addressOrg}). Drop --org ${input.org}, or pass the app as @${normalizeOrgSlug(input.org)}/<app>.` : "A hosted URL already names the app and its org. Drop --org."
    );
  }
  return { app, path };
}
function parseAppFetchCommand(input) {
  const { app, path } = parseAppTarget(input, appFetchUsage);
  const headers = {};
  const rawHeaders = Array.isArray(input.values.header) ? input.values.header : [];
  for (const raw of rawHeaders) {
    const separator = raw.indexOf(":");
    const name = separator > 0 ? raw.slice(0, separator).trim() : "";
    if (!name) {
      throw new Error(
        `--header takes "Name: value" (got "${raw}"). Example: --header "Accept: text/html".`
      );
    }
    headers[name] = raw.slice(separator + 1).trim();
  }
  const body = typeof input.values.body === "string" ? input.values.body : void 0;
  const redirect = input.values.redirect;
  if (redirect !== void 0 && redirect !== "follow" && redirect !== "manual") {
    throw new Error(
      `--redirect takes follow or manual (got "${String(redirect)}").`
    );
  }
  return {
    app,
    ...path ? { path } : {},
    ...typeof input.values.method === "string" ? { method: input.values.method } : {},
    ...rawHeaders.length > 0 ? { headers } : {},
    ...body === void 0 ? {} : {
      body: body.startsWith("@") ? { file: body.slice(1) } : { text: body }
    },
    ...typeof input.values.out === "string" ? { out: input.values.out } : {},
    ...redirect ? { redirect } : {},
    synthetic: input.values.synthetic === true
  };
}
function redirectNote(result) {
  if (!result.redirected) return "";
  const hops = result.redirects.map((hop) => `${hop.status} to ${hop.location}`).join(", ");
  return ` after redirect ${hops}`;
}
async function runAppFetchPlan(input) {
  const { plan, json } = input;
  const body = plan.body === void 0 ? void 0 : "file" in plan.body ? await readFile(plan.body.file, "utf8") : plan.body.text;
  const result = await input.call("appFetch", {
    app: plan.app,
    ...plan.path ? { path: plan.path } : {},
    ...plan.method ? { method: plan.method } : {},
    ...plan.headers ? { headers: plan.headers } : {},
    ...body === void 0 ? {} : { body },
    ...plan.synthetic ? { synthetic: true } : {},
    ...plan.redirect ? { redirect: plan.redirect } : {},
    // A body written to `--out` may be large; one printed to a terminal or
    // read by an agent stays at the API's default cap.
    ...plan.out ? { max_bytes: appFetchOutMaxBytes } : {}
  });
  const truncatedNote = result.truncated ? plan.out ? ` The body was cut at the ${appFetchOutMaxBytes} byte limit.` : " The body was cut at 102400 bytes; pass --out <file> for up to 10 MB." : "";
  if (plan.out) {
    const bytes = result.body_encoding === "base64" ? Buffer.from(result.body, "base64") : Buffer.from(result.body, "utf8");
    await writeFile(plan.out, bytes);
    if (json) {
      const { body: _body, body_encoding: _encoding, ...rest } = result;
      input.stdout(
        `${JSON.stringify({ ...rest, out: plan.out, bytes: bytes.byteLength }, null, 2)}
`
      );
    } else {
      input.stdout(
        `HTTP ${result.status}${redirectNote(result)}. Wrote ${bytes.byteLength} bytes to ${plan.out}.${truncatedNote}
`
      );
    }
    return 0;
  }
  if (json) {
    input.stdout(`${JSON.stringify(result, null, 2)}
`);
    return 0;
  }
  input.stderr(
    `HTTP ${result.status}${redirectNote(result)}${result.body_encoding === "base64" ? " (binary body, shown as base64; pass --out <file> to save it)" : ""}.${truncatedNote}
`
  );
  input.stdout(result.body.endsWith("\n") ? result.body : `${result.body}
`);
  return 0;
}
async function runAppList(input) {
  const apps = [];
  let cursor = null;
  do {
    const page = await input.call("appList", {
      // `org` in a query selects the token's org; `owner` is the filter.
      ...input.org ? { owner: normalizeOrgSlug(input.org) } : {},
      ...cursor ? { cursor } : {}
    });
    apps.push(...page.apps);
    cursor = page.next_cursor;
  } while (cursor);
  if (input.json) return `${JSON.stringify({ apps }, null, 2)}
`;
  if (apps.length === 0) {
    return input.org ? `No apps you can run in @${normalizeOrgSlug(input.org)}.
` : "No apps you can run yet. Publish a package app, or ask an app owner to share one with you.\n";
  }
  return `${apps.map(
    (app) => `${app.app}  ${app.hosted_url}  ${app.visibility}${app.shared ? ", shared with you" : ""}`
  ).join("\n")}
`;
}
function parseAppOpenLinkCommand(input) {
  const { app, path } = parseAppTarget(input, appOpenLinkUsage);
  return { app, ...path ? { path } : {} };
}
async function runAppOpenLinkPlan(input) {
  const result = await input.call("appOpenLink", {
    app: input.plan.app,
    ...input.plan.path ? { path: input.plan.path } : {}
  });
  if (input.json) {
    input.stdout(`${JSON.stringify(result, null, 2)}
`);
    return 0;
  }
  input.stderr(
    `Open this link in a browser within ${Math.round(result.expires_in_seconds / 60)} minutes. It works once and signs that browser in to ${result.app} for ${Math.round(result.session_seconds / 60)} minutes. Treat it like a password until then.
`
  );
  input.stdout(`${result.url}
`);
  return 0;
}
export {
  appFetchOutMaxBytes,
  appFetchUsage,
  appListUsage,
  parseAppFetchCommand,
  parseAppOpenLinkCommand,
  runAppFetchPlan,
  runAppList,
  runAppOpenLinkPlan
};
