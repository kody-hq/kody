import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  listAuthoredPackageAppDefinitions,
  packageAppDefaultId
} from "./chunk-AXHBQLFY.js";
import {
  readPackageAppAssetsDirectoryValue
} from "./chunk-7PQPGAFX.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";

// src/package-manifest.ts
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

// ../shared/src/jobs/package-job-schedule.ts
var removedOnceJobScheduleMessage = `Job schedule type "once" was removed: jobs are recurring (cron or interval). For a one-shot run at a set time, delete this job and start a workflow instead: import { workflows } from 'kody:runtime'; await workflows.create({ exportName: './my-export', runAt: '2027-01-01T16:00:00Z', idempotencyKey: 'my-export:2027-01-01', params: {} }). See https://kody.codes/docs/triggers.`;
var invalidPackageJobScheduleMessage = 'Job schedule must be { "type": "cron", "expression": "<5-field cron>" } or { "type": "interval", "every": "<duration such as 15m>" }.';
function isPlainRecord(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}
function parsePackageJobSchedule(schedule) {
  if (isPlainRecord(schedule) && schedule.type === "once") {
    return {
      ok: false,
      message: removedOnceJobScheduleMessage,
      code: "once_removed"
    };
  }
  if (!isPlainRecord(schedule) || typeof schedule.type !== "string") {
    return {
      ok: false,
      message: invalidPackageJobScheduleMessage,
      code: "invalid"
    };
  }
  switch (schedule.type) {
    case "cron": {
      if (typeof schedule.expression !== "string" || schedule.expression.length < 1) {
        return {
          ok: false,
          message: invalidPackageJobScheduleMessage,
          code: "invalid"
        };
      }
      return {
        ok: true,
        schedule: {
          type: "cron",
          expression: schedule.expression
        }
      };
    }
    case "interval": {
      if (typeof schedule.every !== "string" || schedule.every.length < 1) {
        return {
          ok: false,
          message: invalidPackageJobScheduleMessage,
          code: "invalid"
        };
      }
      return {
        ok: true,
        schedule: {
          type: "interval",
          every: schedule.every
        }
      };
    }
    default:
      return {
        ok: false,
        message: invalidPackageJobScheduleMessage,
        code: "invalid"
      };
  }
}
function formatPackageJobScheduleSummary(schedule) {
  switch (schedule.type) {
    case "cron":
      return schedule.expression;
    case "interval":
      return `every ${schedule.every}`;
    default: {
      const exhaustive = schedule;
      return exhaustive;
    }
  }
}

// src/package-manifest.ts
async function loadPackageManifest(cwd = process.cwd(), options = {}) {
  const foundPackageJsonPath = await findPackageJson(cwd);
  const root = await realpath(dirname(foundPackageJsonPath));
  const packageJsonPath = join(root, basename(foundPackageJsonPath));
  let raw;
  try {
    raw = JSON.parse(await readFile(packageJsonPath, "utf8"));
  } catch (error) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: `Could not read package.json at ${packageJsonPath}.`,
      where: packageJsonPath,
      fix: "Run `kody dev` from a package directory with a valid package.json.",
      details: {
        cause: error instanceof Error ? error.message : String(error)
      }
    });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "package.json must be a JSON object.",
      where: packageJsonPath
    });
  }
  const pkg = raw;
  const name = typeof pkg.name === "string" ? pkg.name : "";
  const kody = asRecord(pkg.kody) ?? {};
  const kodyId = typeof kody.id === "string" && kody.id.trim() ? kody.id.trim() : name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name || "local-package";
  const exportsField = normalizeExports(pkg.exports);
  const selectedApp = selectAuthoredApp(
    kody.app,
    packageJsonPath,
    options.ignoreAppSelection ? void 0 : process.env[packageAppSelectionEnvName]?.trim()
  );
  const app = parseApp(selectedApp?.definition, packageJsonPath);
  const dev = parseDev(kody.dev, packageJsonPath);
  const jobs = parseJobs(kody.jobs, packageJsonPath);
  const webhooks = parseWebhooks(kody.webhooks, packageJsonPath);
  const subscriptions = parseSubscriptions(kody.subscriptions, packageJsonPath);
  return {
    packageJsonPath,
    root,
    name: name || `@local/${kodyId}`,
    kodyId,
    description: typeof kody.description === "string" ? kody.description : void 0,
    exports: exportsField,
    app,
    ...selectedApp ? { appId: selectedApp.appId, appIds: selectedApp.appIds } : {},
    dev,
    jobs,
    webhooks,
    subscriptions
  };
}
async function findPackageJson(start) {
  let dir = resolve(start);
  for (; ; ) {
    const candidate = join(dir, "package.json");
    try {
      await readFile(candidate);
      return candidate;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) {
        throw new StructuredCliError({
          code: "package_manifest_invalid",
          message: `No package.json found from ${start}.`,
          fix: "cd into a Kody package directory (one with package.json and a kody block)."
        });
      }
      dir = parent;
    }
  }
}
function normalizeExports(exportsField) {
  const out = {};
  if (typeof exportsField === "string") {
    out["."] = exportsField;
    return out;
  }
  if (!exportsField || typeof exportsField !== "object" || Array.isArray(exportsField)) {
    return out;
  }
  for (const [key, value] of Object.entries(
    exportsField
  )) {
    if (typeof value === "string") {
      out[key] = value;
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const cond = value;
      const pick = typeof cond.default === "string" && cond.default || typeof cond.import === "string" && cond.import || typeof cond.require === "string" && cond.require;
      if (pick) out[key] = pick;
    }
  }
  return out;
}
var packageAppSelectionEnvName = "KODY_APP";
function selectAuthoredApp(raw, where, requested) {
  const serverApps = listAuthoredPackageAppDefinitions(raw).filter(
    ({ definition }) => definition.type !== "mcp"
  );
  if (serverApps.length === 0) return null;
  const appIds = serverApps.map(({ appId }) => appId);
  const selected = requested ? serverApps.find(({ appId }) => appId === requested) : serverApps.find(({ appId }) => appId === packageAppDefaultId);
  if (!selected) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: requested ? `${packageAppSelectionEnvName}=${requested} is not an app of this package.` : 'kody.app declares no "default" app.',
      where,
      fix: requested ? `Set ${packageAppSelectionEnvName} to one of: ${appIds.join(", ")}.` : 'Name one app "default": it is served at the package URL without an app name.'
    });
  }
  return { appId: selected.appId, appIds, definition: selected.definition };
}
function parseApp(raw, where) {
  if (raw === void 0 || raw === null) return void 0;
  const record = asRecord(raw);
  if (!record || typeof record.entry !== "string" || !record.entry.trim()) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.app.entry must be a non-empty string path.",
      where,
      fix: 'Set `"kody": { "app": { "entry": "./app/router.ts" } }` in package.json.'
    });
  }
  let client;
  let clientExternals;
  if (record.client !== void 0 && record.client !== null) {
    if (typeof record.client === "string") {
      if (!record.client.trim()) {
        throw new StructuredCliError({
          code: "package_manifest_invalid",
          message: "kody.app.client must be a non-empty string path or { entry, externals? }.",
          where,
          fix: 'Set `"client": "./app/client.ts"` or `"client": { "entry": "./app/client.ts" }`.'
        });
      }
      client = record.client;
    } else {
      const clientRecord = asRecord(record.client);
      if (!clientRecord || typeof clientRecord.entry !== "string" || !clientRecord.entry.trim()) {
        throw new StructuredCliError({
          code: "package_manifest_invalid",
          message: "kody.app.client.entry must be a non-empty string path.",
          where,
          fix: 'Set `"client": { "entry": "./app/client.ts", "externals": ["preact"] }`.'
        });
      }
      client = clientRecord.entry;
      clientExternals = Array.isArray(clientRecord.externals) ? clientRecord.externals.filter(
        (item) => typeof item === "string"
      ) : void 0;
    }
  }
  return {
    entry: record.entry,
    client,
    ...clientExternals?.length ? { clientExternals } : {},
    assets: readPackageAppAssetsDirectoryValue(record.assets)
  };
}
function parseDev(raw, where) {
  if (raw === void 0 || raw === null) return { ignore: [] };
  const record = asRecord(raw);
  if (!record) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.dev must be an object.",
      where,
      fix: 'Use `"kody": { "dev": { "prebuild": "node scripts/build-assets.mjs", "ignore": ["public/generated"] } }`.'
    });
  }
  if (record.prebuild !== void 0 && (typeof record.prebuild !== "string" || !record.prebuild.trim())) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.dev.prebuild must be a non-empty shell command string.",
      where
    });
  }
  if (record.ignore !== void 0 && (!Array.isArray(record.ignore) || !record.ignore.every((item) => typeof item === "string"))) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.dev.ignore must be an array of root-relative path prefixes.",
      where
    });
  }
  return {
    ...typeof record.prebuild === "string" ? { prebuild: record.prebuild.trim() } : {},
    ignore: record.ignore ?? []
  };
}
function parseJobs(raw, where) {
  if (raw === void 0 || raw === null) return {};
  const record = asRecord(raw);
  if (!record) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.jobs must be an object.",
      where
    });
  }
  const out = {};
  for (const [name, value] of Object.entries(record)) {
    const job = asRecord(value);
    if (!job || typeof job.entry !== "string" || !job.entry.trim()) {
      throw new StructuredCliError({
        code: "package_manifest_invalid",
        message: `kody.jobs.${name} requires a non-empty entry string.`,
        where,
        fix: 'Set `"entry": "./jobs/hourly.ts"` and a schedule `{ "type": "cron", "expression": "\u2026" }` or `{ "type": "interval", "every": "15m" }`.'
      });
    }
    const schedule = parseJobSchedule(job.schedule, name, where);
    out[name] = {
      entry: job.entry,
      schedule: schedule.normalized,
      scheduleRaw: schedule.raw,
      timezone: typeof job.timezone === "string" ? job.timezone : void 0,
      enabled: typeof job.enabled === "boolean" ? job.enabled : void 0
    };
  }
  return out;
}
function parseJobSchedule(raw, jobName, where) {
  const parsed = parsePackageJobSchedule(raw);
  if (!parsed.ok) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: `kody.jobs.${jobName}: ${parsed.message}`,
      where,
      fix: 'Use `"schedule": { "type": "cron", "expression": "0 * * * *" }` or `"schedule": { "type": "interval", "every": "15m" }` (same as production).'
    });
  }
  return {
    normalized: formatPackageJobScheduleSummary(parsed.schedule),
    raw: parsed.schedule
  };
}
function parseWebhooks(raw, where) {
  if (raw === void 0 || raw === null) return {};
  if (Array.isArray(raw)) {
    const out2 = {};
    for (const item of raw) {
      const webhook = asRecord(item);
      if (!webhook || typeof webhook.name !== "string" || typeof webhook.export !== "string") {
        throw new StructuredCliError({
          code: "package_manifest_invalid",
          message: "Each kody.webhooks[] entry needs name and export.",
          where
        });
      }
      out2[webhook.name] = {
        export: webhook.export,
        description: typeof webhook.description === "string" ? webhook.description : void 0,
        inputMode: webhook.inputMode === "params" ? "params" : "request"
      };
    }
    return out2;
  }
  const record = asRecord(raw);
  if (!record) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.webhooks must be an object or array.",
      where
    });
  }
  const out = {};
  for (const [name, value] of Object.entries(record)) {
    const webhook = asRecord(value);
    if (!webhook || typeof webhook.export !== "string") {
      throw new StructuredCliError({
        code: "package_manifest_invalid",
        message: `kody.webhooks.${name} requires an export string.`,
        where
      });
    }
    out[name] = {
      export: webhook.export,
      description: typeof webhook.description === "string" ? webhook.description : void 0,
      inputMode: webhook.inputMode === "params" ? "params" : "request"
    };
  }
  return out;
}
function parseSubscriptions(raw, where) {
  if (raw === void 0 || raw === null) return {};
  const record = asRecord(raw);
  if (!record) {
    throw new StructuredCliError({
      code: "package_manifest_invalid",
      message: "kody.subscriptions must be an object keyed by event topic.",
      where
    });
  }
  const out = {};
  for (const [topic, value] of Object.entries(record)) {
    const sub = asRecord(value);
    if (!sub || typeof sub.handler !== "string") {
      throw new StructuredCliError({
        code: "package_manifest_invalid",
        message: `kody.subscriptions[${JSON.stringify(topic)}] requires a handler path.`,
        where
      });
    }
    out[topic] = {
      handler: sub.handler,
      description: typeof sub.description === "string" ? sub.description : void 0,
      filters: sub.filters
    };
  }
  return out;
}
function asRecord(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  return value;
}
function resolvePackagePath(manifest, relativePath) {
  return resolve(manifest.root, relativePath);
}
function resolveExportModulePath(manifest, exportRef, options = {}) {
  const trimmed = exportRef.trim();
  if (!trimmed) {
    throw new StructuredCliError({
      code: "dev_surface_missing",
      message: "Export reference is empty.",
      fix: "Pass an export key from package.json#exports (e.g. `.` or `./on-user-deleted`)."
    });
  }
  if (trimmed in manifest.exports) {
    return resolvePackagePath(manifest, manifest.exports[trimmed]);
  }
  const withDot = trimmed.startsWith("./") ? trimmed : `./${trimmed}`;
  if (withDot in manifest.exports) {
    return resolvePackagePath(manifest, manifest.exports[withDot]);
  }
  if (!options.exportsOnly && (trimmed.startsWith(".") || trimmed.startsWith("/"))) {
    return resolvePackagePath(manifest, trimmed);
  }
  throw new StructuredCliError({
    code: "dev_surface_missing",
    message: `No package export ${JSON.stringify(trimmed)}.`,
    where: manifest.packageJsonPath,
    fix: `Known exports: ${Object.keys(manifest.exports).join(", ") || "(none)"}.`
  });
}

export {
  loadPackageManifest,
  resolvePackagePath,
  resolveExportModulePath
};
