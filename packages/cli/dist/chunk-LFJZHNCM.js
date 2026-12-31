import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  detectHeadlessLoginReason,
  formatDeviceLoginNotice,
  formatDeviceLoginSuggestion,
  formatLoginSuccess,
  formatLoginUrlNotice,
  hostIds,
  loginBrowserOpenFailedNotice
} from "./chunk-J2PN4FNK.js";
import {
  chatFlagOptions,
  chatSubcommands
} from "./chunk-BZ5GGEDV.js";
import {
  formatToolResult
} from "./chunk-VFN2A2JR.js";
import {
  publishCliExitCode,
  publishDeduplicationMessage,
  publishRefusalMessage
} from "./chunk-C4P4ZZEZ.js";
import {
  withLocalRanOn
} from "./chunk-4IXWCA3X.js";
import {
  isPublishedPackageInvokeSpecifier,
  resolveExecuteInvokeCode
} from "./chunk-C5IMDLY7.js";
import {
  resolveLocalExecuteBearer
} from "./chunk-QTGZCGZ2.js";
import {
  isRemoteDaemonCommand
} from "./chunk-PR56LK3J.js";
import {
  appCheckNodeEngine,
  assertNodeEngine,
  localExecuteNodeEngine
} from "./chunk-ASXBMH4Z.js";
import {
  redactError
} from "./chunk-YMQTU32J.js";
import {
  authBootstrap,
  authBootstrapWithScopes,
  bootstrapMintLifetimeFields,
  cliCredentialBootstrapOperationId,
  parseCliLifetimeSecondsFlag,
  parseCliScopesFlag,
  refreshGitCredentialHelperPinIfNeeded,
  resolveCliTokenLifetime
} from "./chunk-MMKCVH7T.js";
import {
  orgEnvVar,
  orgSlugFromFlag
} from "./chunk-IA54KTZS.js";
import {
  parseCredentialFlags
} from "./chunk-5ITO4A65.js";
import {
  cliBootstrapMintCall,
  isScopedApiToken
} from "./chunk-BVPGVMHT.js";
import {
  cliApiHeaders,
  readPackageVersion
} from "./chunk-JKEQPHZU.js";
import {
  describeCliCredential,
  noteActiveLoginCredential,
  resetActiveCliCredential,
  resolveCliCredential
} from "./chunk-SDKCMUIB.js";
import {
  rateLimitOf
} from "./chunk-KAHVE5CQ.js";
import {
  deleteStoredApiToken,
  loadStoredApiToken
} from "./chunk-TYQE62CS.js";
import {
  configureDefaultAutoSelectFamilyAttemptTimeout
} from "./chunk-XGSAJ47H.js";
import {
  credentialAccountForPerson,
  credentialAccountKey,
  deleteCredentials,
  hasCredentialAccountSelection,
  legacyCredentialAccount,
  listStoredAccounts,
  listStoredOrgs,
  loadCredentialStore,
  loadCredentials,
  setActiveCredentialAccount,
  withCredentialAccount,
  withOwningCredentialAccount
} from "./chunk-XC3KBVEO.js";
import {
  apiTokenEnvVar,
  defaultApiUrl,
  defaultMcpUrl,
  expectedPairedApiOrigin,
  onboardingUrl
} from "./chunk-G3ETQIRG.js";

// ../shared/src/isolate-state.ts
var registryKey = /* @__PURE__ */ Symbol.for("kody.isolate-state");
function isolateStateRegistry() {
  const scope = globalThis;
  scope[registryKey] ??= /* @__PURE__ */ new Set();
  return scope[registryKey];
}
function isolateState(create, options) {
  const state = { current: create() };
  isolateStateRegistry().add({
    reset() {
      state.current = create();
    },
    pending() {
      return options?.pending?.(state.current) ?? [];
    }
  });
  return state;
}

// ../shared/src/is-record.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ../shared/src/status-components.ts
var statusComponents = [
  { id: "app", name: "App & API" },
  { id: "mcp", name: "MCP endpoint" },
  { id: "package_apps", name: "Package runtime" },
  { id: "package_execution", name: "Package execution" },
  { id: "jobs", name: "Jobs" },
  { id: "app_db", name: "Primary database" },
  // AUDIT_DB is fail-open operator evidence on /health/components only;
  // it is not a public status card.
  { id: "kv", name: "Key-value storage" },
  { id: "assets", name: "Asset storage" }
];
var statusComponentIds = statusComponents.map(
  (component) => component.id
);
function isStatusComponentId(value) {
  return statusComponentIds.includes(value);
}
function statusComponentName(id) {
  const component = statusComponents.find((entry) => entry.id === id);
  return component?.name ?? id;
}

// ../shared/src/status-manual-incident.ts
function isPublicIncidentCopy(value) {
  const normalized = value.normalize("NFKC");
  const decoded = normalized.replace(
    /%[a-f0-9]{2}/gi,
    (match) => String.fromCharCode(Number.parseInt(match.slice(1), 16))
  );
  return !/@[\p{L}\p{N}_-]|\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b|\b[a-f0-9]{32,}\b|\b(?:kody_at_|kody_bc_|github_pat_|gh[pousr]_|sk-[a-z0-9]|xox[baprs]-|cred_)[\w-]*|\b(?:bearer\s+|(?:api[-_ ]?key|password|client[-_ ]?secret|token)\s*[:=]\s*)[^\s]{4,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(
    decoded
  );
}

// ../shared/src/with-deadline.ts
var systemDeadlineClock = {
  setTimer: (ms, onExpire) => {
    const handle = setTimeout(onExpire, ms);
    return () => clearTimeout(handle);
  }
};
var outboundTimeoutMs = {
  d1: 3e4,
  kv: 15e3,
  r2: 3e4,
  durableObject: 15e4,
  http: 3e4,
  artifacts: 3e4,
  queue: 15e3,
  /** isomorphic-git fetch and clone move whole packfiles. */
  git: 5 * 6e4,
  /**
   * Durable Object calls that do minutes of work in one call (publish,
   * isolated builds and checks, storage copy pages, routed context runs). It
   * sits past the 10 minute publish build context run limit.
   */
  durableObjectLongWork: 15 * 6e4
};
var DeadlineExceededError = class extends Error {
  kind = "deadline_exceeded";
  label;
  timeoutMs;
  constructor(label, timeoutMs) {
    super(`${label} exceeded its ${timeoutMs}ms deadline`);
    this.name = "DeadlineExceededError";
    this.label = label;
    this.timeoutMs = timeoutMs;
  }
};
function withDeadline(deadline, call) {
  const { label, timeoutMs } = deadline;
  const controller = new AbortController();
  if (!(timeoutMs > 0)) {
    const error = new DeadlineExceededError(label, timeoutMs);
    controller.abort(error);
    return Promise.reject(error);
  }
  const clock = deadline.clock ?? systemDeadlineClock;
  const drainMs = deadline.drainMs ?? 0;
  let cancel = () => {
  };
  let endDrain = () => {
  };
  const pending = new Promise((resolve) => resolve(call(controller.signal)));
  const expired = new Promise((_, reject) => {
    cancel = clock.setTimer(timeoutMs, () => {
      const error = new DeadlineExceededError(label, timeoutMs);
      controller.abort(error);
      if (!(drainMs > 0)) return reject(error);
      const stopDrain = clock.setTimer(drainMs, () => reject(error));
      endDrain = () => {
        stopDrain();
        reject(error);
      };
    });
  });
  const settled = pending.then(
    (value) => {
      if (!controller.signal.aborted) return value;
      endDrain();
      return expired;
    },
    (error) => {
      if (!controller.signal.aborted) throw error;
      endDrain();
      return expired;
    }
  );
  return Promise.race([settled, expired]).finally(() => cancel());
}

// ../shared/src/active-incidents.ts
function publicIncident(value, manual) {
  if (!isRecord(value) || value.resolvedAt !== null) return null;
  const { startedAt } = value;
  if (typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt)))
    return null;
  const ids = manual ? value.components : [value.component];
  if (!Array.isArray(ids)) return null;
  const components = [];
  for (const id of ids) {
    if (typeof id !== "string" || !isStatusComponentId(id)) return null;
    components.push(statusComponentName(id));
  }
  const detail = manual ? value.title : value.detail;
  if (typeof detail !== "string" && (manual || detail !== null)) return null;
  const copy = detail?.trim() || "Status checks are failing.";
  if (!isPublicIncidentCopy(copy)) return null;
  return {
    components: components.length ? components : ["Kody services"],
    startedAt: new Date(startedAt).toISOString(),
    detail: copy.length > 140 ? copy.slice(0, 139) + "\u2026" : copy
  };
}
function parseActiveIncidents(snapshot) {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.openIncidents)) return [];
  const incidents = [];
  for (const item of snapshot.openIncidents) {
    const incident = publicIncident(item, false);
    if (incident) incidents.push(incident);
  }
  if (Array.isArray(snapshot.manualIncidents)) {
    for (const item of snapshot.manualIncidents) {
      const incident = publicIncident(item, true);
      if (incident) incidents.push(incident);
    }
  }
  return incidents;
}
var cache = isolateState(() => ({
  until: 0,
  incidents: []
}));
async function readActiveIncidents() {
  const now = Date.now();
  if (now < cache.current.until) return cache.current.incidents;
  const entry = { until: now + 3e4, incidents: [] };
  cache.current = entry;
  const result = await withDeadline(
    { label: "public-status", timeoutMs: 350 },
    async (signal) => {
      const response = await fetch("https://status.kody.build/status.json", {
        signal,
        redirect: "manual"
      });
      if (!response.ok) return [];
      return parseActiveIncidents(await response.json());
    }
  ).catch(() => ({ ok: false }));
  if (Array.isArray(result)) entry.incidents = result;
  return entry.incidents;
}
var prefix = "Kody has an active incident affecting ";
async function withIncidentNote(message) {
  if (message.includes(prefix)) return message;
  const incidents = await readActiveIncidents();
  if (!incidents.length) return message;
  const names = new Set(incidents.flatMap((incident) => incident.components));
  return message + " " + prefix + [...names].join(", ") + ". See https://status.kody.build.";
}
async function annotateExecuteFailure(result) {
  if (result.content.some((item) => item.text?.includes(prefix))) return;
  const part = result.content.find(
    (item) => item.type === "text" && typeof item.text === "string" && !item.text.startsWith("conversationId:")
  );
  const original = part?.text ?? "";
  const message = await withIncidentNote(original);
  if (message === original) return;
  const suffix = message.slice(original.length);
  if (part) part.text = message;
  else result.content.push({ type: "text", text: message.trim() });
  const structured = result.structuredContent;
  if (!isRecord(structured)) return;
  if (typeof structured.error === "string") structured.error += suffix;
  else if (isRecord(structured.error) && typeof structured.error.message === "string") {
    structured.error.message += suffix;
  }
}

// src/cli.ts
import { parseArgs } from "node:util";
import { statSync } from "node:fs";
import { readFile as readFile2 } from "node:fs/promises";

// src/command-help.ts
var jsonFlag = ["--json", "Print JSON for agents"];
var orgFlag = [
  "--org <slug>",
  "Run as this org for one call (else KODY_ORG, then the active org)"
];
var mcpUrlFlag = [
  "--mcp-url <url>",
  "Kody MCP URL (default from KODY_MCP_URL)"
];
var apiUrlFlag = [
  "--api-url <url>",
  "Kody API URL (default from KODY_API_URL)"
];
var tokenFlag = [
  "--token <token>",
  "Scoped API token (prefer the KODY_API_TOKEN env var)"
];
var targetFlag = [
  "--target prod|mock",
  "Where API hops go: real Kody or the built-in local mock"
];
var ecContextFlag = [
  "--context <ec id>",
  "Execution context on this machine (default: the only one registered)"
];
var devTargetFlag = [
  "--target prod|mock",
  "Where API hops go (default mock for kody dev)"
];
var dryRunFlag = [
  "--dry-run",
  "Print the module path and params without invoking"
];
var anyContextFlag = [
  "--context <name>",
  "Execution context: one on this machine (default: the only one registered), or any you manage in Kody"
];
var remoteFlag = [
  "--remote",
  "Go through Kody (the daemon may be on another machine)"
];
var remoteNote = "Goes through Kody with --remote, or when --context names a context that is not registered on this machine.";
var commandHelpTree = [
  {
    name: "login",
    summary: "Sign in to Kody in the browser (or with a device code)",
    usage: [
      "kody login [--mcp-url <url>] [--api-url <url>] [--org <slug>] [--no-browser | --device | --desktop]"
    ],
    flags: [
      [
        "--org <slug>",
        "Bind the login to this org (adds or replaces that org login)"
      ],
      ["--no-browser", "Print the sign-in URL instead of opening a browser"],
      ["--device", "Sign in with a device code (headless machines)"],
      ["--desktop", "Approve sign-in using the Kody desktop app"],
      [
        "--account <account>",
        "Require the browser login to match this saved account"
      ],
      mcpUrlFlag,
      apiUrlFlag
    ]
  },
  {
    name: "account",
    summary: "List, switch or add saved Kody accounts",
    usage: ["kody account <command> [flags]"],
    subcommands: [
      {
        name: "list",
        summary: "Show saved accounts and mark the active one",
        usage: ["kody account list [--json]"],
        flags: [jsonFlag, mcpUrlFlag, apiUrlFlag]
      },
      {
        name: "use",
        summary: "Switch the default saved account",
        usage: ["kody account use <account>"],
        flags: [mcpUrlFlag, apiUrlFlag]
      },
      {
        name: "add",
        summary: "Sign in to another account without removing saved accounts",
        usage: ["kody account add [--org <slug>] [--no-browser]"],
        flags: [
          ["--org <slug>", "Bind the login to this org"],
          [
            "--no-browser",
            "Print the sign-in URL instead of opening a browser"
          ],
          mcpUrlFlag,
          apiUrlFlag
        ]
      }
    ]
  },
  {
    name: "logout",
    summary: "Remove the active org login for the selected API host (or one org with --org)",
    usage: ["kody logout [--org <slug>] [--mcp-url <url>] [--api-url <url>]"],
    flags: [
      ["--org <slug>", "Remove only this org login"],
      mcpUrlFlag,
      apiUrlFlag
    ]
  },
  {
    name: "org",
    summary: "List logged-in orgs or switch the active org (per API host)",
    usage: ["kody org <command> [flags]"],
    subcommands: [
      {
        name: "list",
        summary: "Show logged-in orgs and mark the active one for the selected API host",
        usage: ["kody org list [--json] [--mcp-url <url>] [--api-url <url>]"],
        flags: [jsonFlag, mcpUrlFlag, apiUrlFlag]
      },
      {
        name: "use",
        summary: "Switch the active org for the selected API host (interactive chooser without a slug on a TTY)",
        usage: ["kody org use [<slug>] [--mcp-url <url>] [--api-url <url>]"],
        flags: [mcpUrlFlag, apiUrlFlag]
      }
    ]
  },
  {
    name: "status",
    summary: "Show login, token, and server status",
    usage: ["kody status [--mcp-url <url>] [--api-url <url>]"],
    flags: [mcpUrlFlag, apiUrlFlag]
  },
  {
    name: "auth",
    summary: "Save the CLI credential and set up Git credentials",
    usage: ["kody auth <command> [flags]"],
    subcommands: [
      {
        name: "bootstrap",
        summary: "Redeem a kody_bc_\u2026 code (or mint a narrower one with --scopes) into the per-API-host CLI credential",
        usage: [
          "kody auth bootstrap (--code <kody_bc_\u2026> | --scopes <list>) [--lifetime short|long | --idle-ttl-seconds <n> --max-lifetime-seconds <n>]",
          "                    [--token <token>] [--mcp-url <url>] [--api-url <url>]"
        ],
        flags: [
          [
            "--code <kody_bc_\u2026>",
            "One-shot bootstrap code from cliCredentialBootstrap"
          ],
          [
            "--scopes <list>",
            "Mint a narrower code with exactly these scopes (replaces the login-equivalent default)"
          ],
          [
            "--lifetime short|long",
            "short = 1h idle / 24h max; long = 14d idle / 3mo max"
          ],
          [
            "--idle-ttl-seconds <n>",
            "Custom idle lifetime (with --max-lifetime-seconds)"
          ],
          [
            "--max-lifetime-seconds <n>",
            "Custom max lifetime (with --idle-ttl-seconds)"
          ],
          tokenFlag,
          mcpUrlFlag,
          apiUrlFlag
        ]
      },
      {
        name: "oidc",
        summary: "Exchange a CI OIDC token for a short-lived agent profile token",
        usage: [
          "kody auth oidc --org <slug> --profile <name|prf_id> [--token-env <VAR> | --token-file <path>] [--audience <aud>]"
        ],
        flags: [
          orgFlag,
          ["--profile <name|prf_id>", "Agent profile with a trust rule"],
          [
            "--token-env <VAR>",
            "Read the CI OIDC token from this env var (default: GitHub Actions ID token)"
          ],
          ["--token-file <path>", "Read the CI OIDC token from this file"],
          ["--audience <aud>", "Token audience (default: <origin>/@<org>)"],
          mcpUrlFlag,
          apiUrlFlag,
          jsonFlag
        ],
        notes: [
          "In GitHub Actions, grant `permissions: id-token: write`; the CLI exchanges again on expiry."
        ]
      },
      {
        name: "setup-git",
        summary: "Install a Git credential helper for https://kody.codes/@owner/name.git",
        usage: ["kody auth setup-git [--mcp-url <url>] [--api-url <url>]"],
        flags: [mcpUrlFlag, apiUrlFlag]
      },
      {
        name: "remove-git",
        summary: "Remove the Git credential helper and revoke any old-slot token",
        usage: ["kody auth remove-git [--mcp-url <url>] [--api-url <url>]"],
        flags: [mcpUrlFlag, apiUrlFlag]
      }
    ]
  },
  {
    name: "git-credential",
    summary: "Git credential helper invoked by git after `kody auth setup-git`",
    usage: ["kody git-credential <get|store|erase>"],
    notes: [
      "Not meant for interactive use; git calls it with get, store, or erase."
    ]
  },
  {
    name: "whoami",
    summary: "Show who the CLI acts as and which credential it picked",
    usage: [
      "kody whoami [--org <slug>] [--target prod|mock] [--mcp-url <url>] [--token <token>] [--api-url <url>] [--json]"
    ],
    flags: [orgFlag, targetFlag, mcpUrlFlag, tokenFlag, apiUrlFlag, jsonFlag]
  },
  {
    name: "search",
    summary: "Search capabilities, packages, and docs",
    usage: [
      "kody search [query] [--org <slug>] [--entity <ref>] [--domain <id>] [--limit <n>] [--target prod|mock] [--token <token>] [--api-url <url>] [--json]"
    ],
    flags: [
      orgFlag,
      ["--entity <ref>", "Look up one entity by ref"],
      ["--domain <id>", "Limit results to one capability domain"],
      ["--limit <n>", "Maximum results"],
      targetFlag,
      tokenFlag,
      apiUrlFlag,
      jsonFlag
    ]
  },
  {
    name: "api",
    summary: "Call one Open API operation by operationId",
    usage: [
      "kody api <operationId> [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]"
    ],
    flags: [
      orgFlag,
      ["--params <json>", "Flat JSON params (same shape as the MCP api tool)"],
      [
        "--params-file <path|->",
        "Read the params object from a file, or - for stdin"
      ],
      tokenFlag,
      apiUrlFlag,
      jsonFlag
    ],
    notes: [
      "Example: kody api usageGet --params '{}'",
      "Large params: kody api pagePatch --params-file patch.json (or pipe them with --params -)"
    ]
  },
  {
    name: "secret",
    summary: "Read secrets that allow local reads",
    usage: ["kody secret <command> [flags]"],
    subcommands: [
      {
        name: "get",
        summary: "Print secret values (only secrets with local reads on)",
        usage: [
          "kody secret get <name>\u2026 [--format raw|env|json] [--reveal] [--org <slug>] [--token <token>] [--api-url <url>]"
        ],
        flags: [
          [
            "--format raw|env|json",
            "raw prints one value (default); env prints NAME=value lines; json prints one object"
          ],
          [
            "--reveal",
            "Allow printing to an interactive terminal (piped output never needs it)"
          ],
          orgFlag,
          tokenFlag,
          apiUrlFlag
        ],
        notes: [
          "A person with write access turns on local reads for each secret on its page in Kody. A refused read prints a link that does it in one step.",
          "Provider secrets use secret/<provider>:<ref>."
        ]
      }
    ]
  },
  {
    name: "run",
    summary: "Run a command with secrets in its environment",
    usage: [
      "kody run --secret <name>[=ENV_NAME]\u2026 [--org <slug>] [--token <token>] [--api-url <url>] -- <command> [args\u2026]"
    ],
    flags: [
      [
        "--secret <name>[=ENV_NAME]",
        "Repeatable. databaseUrl becomes DATABASE_URL unless you name it"
      ],
      orgFlag,
      tokenFlag,
      apiUrlFlag
    ],
    notes: [
      "Example: kody run --secret databaseUrl --secret apiKey=SERVICE_KEY -- npm start",
      "Every secret is read before the command starts, or none is. Turning local reads off later does not take back values a running program already has."
    ]
  },
  {
    name: "package",
    summary: "Publish packages and manage who can use them",
    usage: ["kody package <command> [flags]"],
    subcommands: [
      {
        name: "upload-build",
        summary: "Upload static files from a provider build. Read the temporary build request from stdin.",
        usage: ["kody package upload-build [--api-url <url>]"]
      },
      {
        name: "publish",
        summary: "Publish the package in this git repo (packagePublishExternalPush)",
        usage: [
          "kody package publish [<@owner/leaf|package_id>] [--dry-run] [--build local|context] [--context <name|cloud>] [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]"
        ],
        flags: [
          [
            "--build local|context",
            "Build on this machine or on an execution context"
          ],
          [
            "--dry-run",
            "Measure the Git tip pack, source, check upload and generated assets locally"
          ],
          [
            "--context <name|cloud>",
            "Execution context that builds it (alone or with --build context; not with --build local)"
          ],
          orgFlag,
          ["--params <json>", "Extra publish fields, e.g. allow_force"],
          [
            "--params-file <path|->",
            "Read the extra fields from a file, or - for stdin"
          ],
          tokenFlag,
          apiUrlFlag,
          jsonFlag
        ]
      },
      {
        name: "collaborators",
        summary: "List the teams and people who can use a package",
        usage: [
          "kody package collaborators <package> [--org <slug>] [--json] [--token <token>] [--api-url <url>]"
        ],
        flags: [orgFlag, jsonFlag, tokenFlag, apiUrlFlag]
      },
      {
        name: "grant",
        summary: "Share a package with a team or user, or change their preset",
        usage: [
          "kody package grant <package> (--team <slug> | --user <username>) [--preset read|use|contribute|manage] [--allow-changes-despite-unmappable-credentials | --disallow-changes-despite-unmappable-credentials] [--org <slug>] [--json]"
        ],
        flags: [
          ["--team <slug>", "Team to share with"],
          [
            "--user <username>",
            "Person to share with (outside the org adds an outside collaborator)"
          ],
          [
            "--preset read|use|contribute|manage",
            "What they can do (default use)"
          ],
          [
            "--allow-changes-despite-unmappable-credentials",
            "Let them change it even if credentials cannot be mapped"
          ],
          [
            "--disallow-changes-despite-unmappable-credentials",
            "Turn that back off"
          ],
          orgFlag,
          jsonFlag
        ]
      },
      {
        name: "revoke",
        summary: "Remove a team, user, or grant from a package",
        usage: [
          "kody package revoke <package> (--team <slug> | --user <username> | --grant <grant_id>) [--org <slug>] [--json]"
        ],
        flags: [
          ["--team <slug>", "Team to remove"],
          ["--user <username>", "Person to remove"],
          ["--grant <grant_id>", "Grant to remove"],
          orgFlag,
          jsonFlag
        ]
      },
      {
        name: "mr",
        summary: "Open, review, merge, reject, or close package changes",
        usage: [
          "kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--org <slug>] [--json]",
          "kody package mr list <package> [--org <slug>] [--json]",
          "kody package mr show <package> <request_id> [--org <slug>] [--json]",
          "kody package mr merge <package> <request_id> [--org <slug>] [--json]",
          "kody package mr reject <package> <request_id> [--reason <text>] [--org <slug>] [--json]",
          "kody package mr close <package> <request_id> [--reason <text>] [--org <slug>] [--json]"
        ],
        flags: [
          ["--branch <branch>", "Branch to propose"],
          ["--title <title>", "Merge request title"],
          ["--description <text>", "Merge request description"],
          ["--reason <text>", "Reason for rejection or closing"],
          orgFlag,
          tokenFlag,
          apiUrlFlag,
          jsonFlag
        ]
      }
    ]
  },
  {
    name: "execute",
    summary: "Run a module locally by default (workerd, Node.js 22.19+)",
    usage: [
      "kody execute [--org <slug>] [--invoke <ref> | --code <esm> | --file <path>] [--params <json> | --params-file <path|->] [--conversation-id <id>] [--json]",
      "             [--credential <key=id:credential-id>]\u2026 [--remote] [--context <id|name>] [--fallback chain] [--requires fs,lan] [--chain <a,b,cloud>] [--target prod|mock] [--token <token>] [--api-url <url>] [--allow-private-network]"
    ],
    flags: [
      orgFlag,
      [
        "--invoke <ref>",
        "Run a package export (kody:@scope/pkg/export, or ./export in a package dir)"
      ],
      ["--code <esm>", "Run this module source"],
      ["--file <path>", "Bundle and run this file"],
      ["--params <json>", "Params passed to the module (- reads stdin)"],
      [
        "--params-file <path|->",
        "Read the params object from a file, or - for stdin"
      ],
      ["--conversation-id <id>", "Conversation to attach the run to"],
      [
        "--credential <key=id:credential-id>",
        "Pick the credential for credential(key) calls (repeatable)"
      ],
      [
        "--remote",
        "Run via Kody using your default chain, or Kody cloud if none is configured"
      ],
      [
        "--context <id|name>",
        "Opt into remote routing on one execution context"
      ],
      [
        "--fallback chain",
        "Opt into remote routing; with --context, fall back to the chain"
      ],
      [
        "--requires fs,lan",
        "Opt into remote routing and skip targets without local files or network"
      ],
      [
        "--chain <a,b,cloud>",
        "Opt into remote routing with this run's own ordered chain"
      ],
      [
        "--target prod|mock",
        "Which API local runs use (default: prod); mock is local only"
      ],
      tokenFlag,
      apiUrlFlag,
      [
        "--allow-private-network",
        "Let locally executed code fetch private and local addresses"
      ],
      [
        "--reset-storage",
        "With --target mock, delete the mock session store first, plus the package local Kody state (package storage, local D1, local account) when run in a package directory"
      ],
      jsonFlag
    ]
  },
  {
    name: "preview",
    summary: "Create and manage hosted package app previews",
    usage: [
      "kody preview create <package-id> [--target mock|prod]",
      "kody preview list",
      "kody preview status <preview-id>",
      "kody preview approve <preview-id> <source-commit> <artifact-digest>",
      "kody preview reject <preview-id> <source-commit> <artifact-digest>",
      "kody preview storage <preview-id> inspect [bucket] [after]",
      "kody preview fetch <preview-id> <path> [--method GET] [--body file.json]",
      "kody preview logs <preview-id> [--follow]",
      "kody preview share <preview-id> create <artifact-digest>",
      "kody preview share <preview-id> list",
      "kody preview share <preview-id> revoke <share-id>",
      "kody preview promote <preview-id> <artifact-digest>",
      "kody preview invoke <preview-id> <export> [--body file.json] [--dry-run] [--no-wait]",
      "kody preview seed <preview-id> <export> [--body file.json]",
      "kody preview job <preview-id> <job> [--body file.json] [--dry-run] [--no-wait]",
      "kody preview webhook <preview-id> <webhook> --body file.json [--dry-run] [--no-wait]",
      "kody preview emit <preview-id> <event> --body file.json [--dry-run] [--no-wait]",
      "kody preview update <preview-id> [--reset-storage] [--yes]",
      "kody preview delete <preview-id> [--yes]"
    ],
    notes: [
      "Run create from the local package checkout. The default is mock. For prod, review the grant needs in preview status, then an org owner can approve or reject that exact revision."
    ],
    flags: [
      ["--target <mock|prod>", "Select the preview target (default: mock)"],
      ["--method <method>", "HTTP method for preview fetch (default: GET)"],
      ["--body <file>", "Read the preview fetch or dispatch body from a file"],
      ["--dry-run", "Resolve the sealed handler without executing it"],
      ["--no-wait", "Return the run ID without waiting for dispatch to finish"],
      ["--follow", "Poll for newly completed preview runs"],
      [
        "--reset-storage",
        "Replace preview storage with an empty generation on update"
      ],
      ["--yes", "Confirm deletion or storage reset without prompting"]
    ]
  },
  {
    name: "dev",
    summary: "Serve and test an unpublished package locally",
    usage: ["kody dev [serve] [flags]", "kody dev <command> [flags]"],
    notes: ["With no command, `kody dev` runs `kody dev serve`."],
    subcommands: [
      {
        name: "serve",
        summary: "Serve kody.app.entry on localhost with hot reload (the default)",
        usage: [
          "kody dev serve [--org <slug>] [--target prod|mock] [--reset-storage] [--passthrough <host,\u2026>] [--host <addr>] [--expose-prod] [--port <n>] [--app-base-path <path>] [--allow-private-network] [--no-live-reload] [--run-jobs] [--simulate-latency] [--cold] [--clock <iso|ms>] [--cpu-limit-ms <n>] [--json] [--ready-file <path>]"
        ],
        flags: [
          orgFlag,
          devTargetFlag,
          [
            "--reset-storage",
            "With --target mock, delete the mock session store first, plus the package local Kody state (package storage, local D1, local account) when run in a package directory"
          ],
          [
            "--host <addr>",
            "Listen address (default 127.0.0.1); 0.0.0.0, ::, or a LAN IP lets phones and other devices on your network open the app"
          ],
          [
            "--expose-prod",
            "Allow a non-loopback --host with --target prod (anyone on the network acts as you)"
          ],
          ["--port <n>", "Exact port (0 = any; default is stable per package)"],
          [
            "--app-base-path <path>",
            "Serve the old path address (/<package-name> on the scope host) instead of the app's own origin"
          ],
          [
            "--allow-private-network",
            "Let app code fetch private and local addresses"
          ],
          [
            "--no-live-reload",
            "Turn off HTML live reload and the error overlay"
          ],
          [
            "--run-jobs",
            "With --target mock, let package jobs fire on their real schedule in local Kody"
          ],
          [
            "--simulate-latency",
            "With --target mock, add storage latency (25ms, or --latency-ms <n>)"
          ],
          ["--latency-ms <n>", "Storage latency for --simulate-latency"],
          [
            "--cold",
            "With --target mock, start a fresh app isolate for every request"
          ],
          [
            "--clock <iso|ms>",
            "With --target mock, shift Date in the app to this time or by this offset"
          ],
          [
            "--cpu-limit-ms <n>",
            "Warn when a request runs longer than this (default 30000, 0 turns it off)"
          ],
          [
            "--passthrough <host,\u2026>",
            "With .kody/mocks.ts on mock, let these hosts use the real network"
          ],
          [
            "--json",
            "Stream NDJSON events (ready, rebuild_ok, build_error, \u2026)"
          ],
          [
            "--ready-file <path>",
            "Write { url, port, basePath, pid } once ready"
          ]
        ]
      },
      {
        name: "fetch",
        summary: "Request a path from the running dev server (or a one-shot server)",
        usage: [
          "kody dev fetch <path> [--method <verb>] [--body <file>] [--target prod|mock] [--json] [--no-attach]"
        ],
        flags: [
          ["--method <verb>", "HTTP method (default GET)"],
          ["--body <file>", "Request body file"],
          devTargetFlag,
          jsonFlag,
          [
            "--no-attach",
            "Boot a one-shot server instead of using a running kody dev"
          ]
        ]
      },
      {
        name: "job",
        summary: "Run a job once (never schedules locally)",
        usage: [
          "kody dev job <name> [--target prod|mock] [--dry-run] [--no-wait] [--json]"
        ],
        flags: [
          devTargetFlag,
          dryRunFlag,
          [
            "--no-wait",
            "Return the run ID as soon as the run starts (attached mock dev only)"
          ],
          jsonFlag
        ]
      },
      {
        name: "webhook",
        summary: "Deliver a webhook payload to the package",
        usage: [
          "kody dev webhook <name> --body <file.json> [--target prod|mock] [--dry-run] [--json]"
        ],
        flags: [
          ["--body <file.json>", "Webhook payload"],
          devTargetFlag,
          dryRunFlag,
          jsonFlag
        ]
      },
      {
        name: "emit",
        summary: "Emit an event to the package's subscriptions",
        usage: [
          "kody dev emit <event> --body <event.json> [--target prod|mock] [--dry-run] [--json]"
        ],
        flags: [
          ["--body <event.json>", "Event payload"],
          devTargetFlag,
          dryRunFlag,
          jsonFlag
        ]
      },
      {
        name: "check",
        summary: "Bundle and run the publish checks without running the package",
        notes: [
          "Build Git-ignored kody.app.assets first. Check sends their paths, sizes and SHA-256 digests. Publish uploads the files."
        ],
        usage: [
          "kody dev check [--target prod|mock] [--build local] [--offline] [--debug] [--json]"
        ],
        flags: [
          devTargetFlag,
          [
            "--build local",
            "Also run the publish build on this machine (no upload, no experiment needed)"
          ],
          [
            "--offline",
            "Skip the server publish checks. With --build local, installing dependencies may still require access to the npm registry."
          ],
          ["--debug", "Print the publish checks call to stderr"],
          jsonFlag
        ]
      }
    ]
  },
  {
    name: "chat",
    summary: "Experimental chat for people and agents",
    usage: ["kody chat <command> [--org <slug>] [--json]"],
    flags: [orgFlag, jsonFlag, tokenFlag, apiUrlFlag, mcpUrlFlag],
    notes: [
      "On for experimenters. Manage Kody Chat at /account/experiments.",
      "Use a room ID from `kody chat list`. Joining a room does not make its messages trusted.",
      "Only `kody chat activity` sets agent activity. Joining, reading and tailing never acknowledge messages.",
      'Agent harnesses can resume with `kody chat tail "$room" --after "$cursor" --json`.'
    ],
    subcommands: chatSubcommands([
      orgFlag,
      jsonFlag,
      tokenFlag,
      apiUrlFlag,
      mcpUrlFlag
    ])
  },
  {
    name: "billing",
    summary: "Manage monthly credit caps or get workspace billing links",
    usage: ["kody billing <command> [flags]"],
    subcommands: [
      {
        name: "caps",
        summary: "Show monthly credit caps and usage",
        usage: ["kody billing caps [--org <slug>] [--json]"],
        notes: [
          "Billing readers see the organization. Other members see only their own cap. Use --json for target keys and version."
        ],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "set-cap",
        summary: "Set or clear one monthly credit cap",
        usage: [
          "kody billing set-cap <target> <cents|clear> <version> [--org <slug>] [--json]"
        ],
        notes: [
          "Use the target and version from `kody billing caps --json`. Requires billing write access. Zero stops new work. Clearing a person\u2019s override restores the default."
        ],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "checkout-link",
        summary: "Check availability of Pro checkout",
        usage: [
          "kody billing checkout-link [--org <slug>] [--interval month|year] [--promo-code <code>] [--json]"
        ],
        notes: [
          "New plan purchases are closed. If checkout is unavailable, the command prints the reason and exits 1.",
          "Use `kody billing manage-link` to manage an existing subscription. For extra file space, owners can check Storage settings in Files."
        ],
        flags: [
          orgFlag,
          ["--interval month|year", "Billing interval (default month)"],
          ["--promo-code <code>", "Legacy option. No promo code is applied"],
          jsonFlag
        ]
      },
      {
        name: "manage-link",
        summary: "Print the link to an org's billing page",
        usage: ["kody billing manage-link [--org <slug>] [--json]"],
        notes: [
          "Open the link to manage an existing subscription. Only a workspace owner can change file storage.",
          "When you cannot manage the org's billing, prints the reason and exits 1."
        ],
        flags: [orgFlag, jsonFlag]
      }
    ]
  },
  {
    name: "app",
    summary: "Call, list, and check package apps",
    usage: ["kody app <command> [flags]"],
    subcommands: [
      {
        name: "check",
        summary: "Screenshot the kody dev preview and report accessibility, Lighthouse, and console errors",
        usage: [
          "kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--org <slug>] [--json]"
        ],
        notes: [
          "Read guide:agent_wiki_building_apps. Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.",
          "Renders the kody dev preview already running for the package (started without --port, same --target and --org), or starts its own with separate local state when none is running.",
          "Writes app-check.md and app-check.json to <package>/.kody/app-check/ (or --out). Pass or fail is in the report; the exit code is 0 unless the preview or browser cannot start, or the package does not build (it prints the build error instead of auditing the build-error page).",
          "The first run installs Playwright, axe-core, and Lighthouse into the Kody cache and Chromium into the Playwright browsers folder (PLAYWRIGHT_BROWSERS_PATH when set), and reuses them after that."
        ],
        flags: [
          [
            "--out <dir>",
            "Write the report and screenshots here (default <package>/.kody/app-check)"
          ],
          devTargetFlag,
          orgFlag,
          jsonFlag
        ]
      },
      {
        name: "fetch",
        summary: "Call a hosted package app you can run, as you",
        usage: [
          'kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--redirect <follow | manual>] [--synthetic] [--json]'
        ],
        notes: [
          "A real visit with real side effects, authorized like opening the app in a browser: you need Use on the app. Works for apps in your orgs and apps shared with you (kody app list).",
          "The request goes to the Kody API (appFetch), which calls the app for you. Your token is never sent to the app or its hosted URL.",
          "With a profile token (KODY_API_TOKEN) the app sees you plus the profile, and the profile needs Use on the app.",
          "If the app needs your one-time confirmation, the error gives the link to open in a browser. Open it once, then run the command again.",
          "The body prints to stdout, up to 102400 bytes. --out <file> writes it to a file instead, up to 10 MB.",
          "Redirects within the app are followed, and the status line names each one (HTTP 200 after redirect 303 to <url>). --redirect manual prints the 3xx itself; its Location is in --json headers."
        ],
        flags: [
          ["--method <verb>", "HTTP method (default GET)"],
          ['--header "Name: value"', "Extra request header; repeatable"],
          ["--body <text | @file>", "Request body text, or @file to read it"],
          ["--out <file>", "Write the response body here (up to 10 MB)"],
          [
            "--redirect <follow | manual>",
            "follow (default) follows redirects within the app; manual returns the first response"
          ],
          [
            "--synthetic",
            "Mark the request as a smoke test (Kody-Synthetic: true)"
          ],
          jsonFlag
        ]
      },
      {
        name: "list",
        summary: "List the package apps you can run",
        usage: ["kody app list [--org <slug>] [--json]"],
        notes: [
          "Lists apps in every org you belong to and apps shared with you. A profile token lists only the apps its profile can run."
        ],
        flags: [["--org <slug>", "List one org only"], jsonFlag]
      },
      {
        name: "open-link",
        summary: "Get a one-time link that opens an app in a browser as you",
        usage: ["kody app open-link <@org/app | hosted-url> [path] [--json]"],
        notes: [
          "For an agent that needs the app in its own browser: open the printed link there. No one has to sign in to Kody in that browser first.",
          "The link works once, within 5 minutes. It signs that browser in to that one app for 60 minutes, with the same access as kody app fetch: you need Use on the app, and a profile token (KODY_API_TOKEN) visits as its profile.",
          "It is not a Kody sign-in: the browser gets a cookie for that app only. Your token is never sent to the app or its hosted URL.",
          "Only the link prints to stdout. Treat it like a password until it is used or expires.",
          "If the app needs your one-time confirmation, the error gives the link to open in a browser. Open it once, then run the command again."
        ],
        flags: [jsonFlag]
      }
    ]
  },
  {
    name: "install",
    summary: "Add Kody as an MCP server to local agent clients",
    usage: [
      "kody install [--mcp-url <url>] [--clients <ids>] [--yes] [--project] [--json]"
    ],
    flags: [
      mcpUrlFlag,
      ["--clients <ids>", "Comma-separated client ids"],
      ["--yes", "Skip the confirmation prompt"],
      ["--project", "Write project-level config instead of user-level"],
      jsonFlag
    ]
  },
  {
    name: "skill",
    summary: "Install the Kody agent skill",
    usage: ["kody skill <command> [flags]"],
    subcommands: [
      {
        name: "install",
        summary: "Install the Kody skill for local agents",
        usage: ["kody skill install [--project]"],
        flags: [
          ["--project", "Install into this project instead of your user dir"]
        ]
      }
    ]
  },
  {
    name: "version",
    summary: "Print the CLI version",
    usage: ["kody version"]
  },
  {
    name: "context",
    summary: "Register and manage execution contexts (machines that run your code)",
    usage: ["kody context <command> [flags]"],
    subcommands: [
      {
        name: "register",
        summary: "Register this machine as an execution context",
        usage: ["kody context register --name <name> [--org <slug>] [--json]"],
        flags: [["--name <name>", "Name for this machine"], orgFlag, jsonFlag]
      },
      {
        name: "list",
        summary: "List your execution contexts",
        usage: ["kody context list [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "revoke",
        summary: "Revoke a context: kill its key, disconnect it, cancel its runs",
        usage: ["kody context revoke <name|ec id> [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "delete",
        summary: "Permanently delete a revoked context",
        usage: ["kody context delete <name|ec id> [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "cancel-run",
        summary: "Cancel one run on a context",
        usage: [
          "kody context cancel-run <name|ec id> <run id> [--org <slug>] [--json]"
        ],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "capability",
        summary: "Define the named commands and local network destinations this machine offers",
        usage: ["kody context capability [<command>] [flags]"],
        notes: [
          "With no command, lists the definitions. Defining one does not let any run use it yet."
        ],
        subcommands: [
          {
            name: "list",
            summary: "List the definitions on this machine",
            usage: ["kody context capability list [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "add",
            summary: "Add or replace a definition from a JSON file",
            usage: [
              "kody context capability add command <file.json> [--json]",
              "kody context capability add lan <file.json> [--json]"
            ],
            notes: [
              'command: {"name", "exec": ["program", "fixed args"], "args": [["word", {"pattern": "[a-z0-9-]+"}]], "cwd"?, "background"?, "timeoutMs"?, "description"?, "sandbox"?}. "sandbox" sets what the command may do for runs that are not your personal work: {"write": [...], "network": ["registry.npmjs.org"], "localhost": true}, or false to run it unsandboxed. A call must match one "args" entry exactly. A pattern is a JavaScript regular expression that must match the whole argument; [[]] allows a call with no arguments. Guide: https://kody.codes/docs/execution-contexts#define-a-named-command',
              'lan: {"name", "hosts": ["192.168.1.10", "10.0.0.0/24"], "ports": [443]}.'
            ],
            flags: [jsonFlag]
          },
          {
            name: "remove",
            summary: "Remove a definition",
            usage: [
              "kody context capability remove command <name> [--json]",
              "kody context capability remove lan <name> [--json]"
            ],
            flags: [jsonFlag]
          }
        ]
      },
      {
        name: "sandbox",
        summary: "Run a program in the sandbox host commands get for runs that are not your personal work",
        usage: [
          "kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]"
        ],
        notes: [
          `Runs in the current folder: it and a temp folder are writable, credentials are hidden, the network is off unless allowed. --file takes a sandbox object ({"write", "read", "network", "localhost", "env", "writeGit"}); --name borrows a named command's. For the untrusted step of a script whose named command sets "sandbox": false. Guide: https://kody.codes/docs/execution-contexts#sandbox-a-named-command`
        ],
        flags: [
          ["--name <command>", "Use a named command's sandbox declaration"],
          ["--file <sandbox.json>", "Use the sandbox object in this file"]
        ]
      },
      {
        name: "policy",
        summary: "Show or change which host folders runs on this machine can use",
        usage: ["kody context policy [<command>] [flags]"],
        notes: ["With no command, shows the policy."],
        subcommands: [
          {
            name: "show",
            summary: "Show the host folder policy",
            usage: ["kody context policy show [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "allow",
            summary: "Allow runs to use a host folder",
            usage: ["kody context policy allow <path> [--mode ro|rw] [--json]"],
            flags: [
              ["--mode ro|rw", "Read-only or read-write (default ro)"],
              jsonFlag
            ]
          },
          {
            name: "remove",
            summary: "Remove a host folder from the policy",
            usage: ["kody context policy remove <path> [--json]"],
            flags: [jsonFlag]
          }
        ]
      },
      {
        name: "commands",
        summary: "Turn host commands (your own runs on this machine) on or off",
        usage: [
          "kody context commands [<command>] [--context <name>] [--json]"
        ],
        flags: [["--context <name>", "Context to check or turn off"], jsonFlag],
        notes: ["With no command, shows the status."],
        subcommands: [
          {
            name: "status",
            summary: "Show whether host commands are on",
            usage: ["kody context commands status [--context <name>] [--json]"],
            flags: [["--context <name>", "Context to check"], jsonFlag]
          },
          {
            name: "on",
            summary: "Turn host commands on (only on this machine)",
            usage: ["kody context commands on [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "off",
            summary: "Turn host commands off",
            usage: ["kody context commands off [--context <name>] [--json]"],
            flags: [
              [
                "--context <name>",
                "Context to turn off (works from any machine)"
              ],
              jsonFlag
            ]
          }
        ]
      }
    ]
  },
  {
    name: "chain",
    summary: "Show or change your default execution chain",
    usage: ["kody chain [<command>] [--org <slug>] [--json]"],
    flags: [orgFlag, jsonFlag],
    notes: ["With no command, shows the chain. Offline contexts are skipped."],
    subcommands: [
      {
        name: "show",
        summary: "Show your default chain",
        usage: ["kody chain show [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "add",
        summary: "Add a context to your chain (before cloud)",
        usage: ["kody chain add <name> [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      },
      {
        name: "remove",
        summary: "Remove a context from your chain",
        usage: ["kody chain remove <name> [--org <slug>] [--json]"],
        flags: [orgFlag, jsonFlag]
      }
    ]
  },
  {
    name: "connect",
    summary: "Register this machine and install the daemon as a background service",
    usage: [
      "kody connect --name <name> [--org <slug>] [--no-install] [--key-storage keyring|file] [--yes]"
    ],
    flags: [
      ["--name <name>", "Name for this machine"],
      orgFlag,
      ["--no-install", "Register only; do not install the background service"],
      [
        "--key-storage keyring|file",
        "Keep the machine key in the OS keyring (default) or a 600 file (any OS)"
      ],
      ["--yes", "Skip confirmation prompts"]
    ]
  },
  {
    name: "daemon",
    summary: "Run the execution-context daemon, or manage its background service",
    usage: ["kody daemon [--context <ec id>]", "kody daemon <command> [flags]"],
    flags: [ecContextFlag],
    notes: [
      "With no command, runs the daemon in the foreground until Ctrl-C.",
      "Kody sets how many runs the daemon takes at once (kody daemon config set max-concurrent <n>, default 2); a change applies live, with no restart.",
      "The service is systemd --user on Linux (and WSL with systemd), a LaunchAgent on macOS, and a Task Scheduler logon task on Windows."
    ],
    subcommands: [
      {
        name: "install",
        summary: "Install the daemon as a per-user background service",
        usage: [
          "kody daemon install [--context <ec id>] [--env KEY=VALUE]... [--key-storage keyring|file] [--yes]"
        ],
        flags: [
          ecContextFlag,
          [
            "--env KEY=VALUE",
            "Set a service environment variable (repeatable; saved like `kody daemon env set`)"
          ],
          [
            "--key-storage keyring|file",
            "Keep the machine key in the OS keyring or a 600 file (any OS)"
          ],
          ["--yes", "Skip confirmation prompts"]
        ]
      },
      {
        name: "status",
        summary: "Show the service state and each problem with its fix",
        usage: ["kody daemon status [--context <name>] [--remote] [--json]"],
        flags: [anyContextFlag, remoteFlag, jsonFlag],
        notes: [
          "Exits 0 when the service is running or was stopped on purpose (`kody daemon stop`), and 1 when it crashed, has another problem, or the running daemon has lost Kody (see `kody daemon health`).",
          remoteNote
        ]
      },
      {
        name: "health",
        summary: "Check that the daemon on this machine is connected to Kody",
        usage: [
          "kody daemon health [--context <ec id>] [--max-age <seconds>] [--json]"
        ],
        flags: [
          ecContextFlag,
          [
            "--max-age <seconds>",
            "How long ago Kody may last have been heard (default: 120)"
          ],
          jsonFlag
        ],
        notes: [
          "Exits 0 when a daemon is running here and heard Kody within --max-age, and 1 when none is running, it is frozen, or it has been disconnected or unanswered for longer.",
          "Reads only local state, so it suits a Docker HEALTHCHECK: HEALTHCHECK --interval=60s --timeout=20s --start-period=60s --retries=3 CMD kody daemon health",
          "--json adds the connection, the last heartbeat and its age in seconds, and the last auto-update check with its error."
        ]
      },
      {
        name: "logs",
        summary: "Print the daemon log",
        usage: [
          "kody daemon logs [--context <name>] [--lines <n>] [--follow] [--remote]"
        ],
        flags: [
          anyContextFlag,
          [
            "--lines <n>",
            "Lines from the end (default 100; at most 500 remotely)"
          ],
          ["--follow", "Keep printing new lines (this machine only)"],
          remoteFlag
        ],
        notes: [
          `${remoteNote} Remote logs are for the context's operator only.`
        ]
      },
      {
        name: "restart",
        summary: "Restart the service after runs in flight finish",
        usage: ["kody daemon restart [--context <name>] [--remote]"],
        flags: [anyContextFlag, remoteFlag],
        notes: [remoteNote]
      },
      {
        name: "start",
        summary: "Start the stopped service",
        usage: ["kody daemon start [--context <ec id>]"],
        flags: [ecContextFlag]
      },
      {
        name: "stop",
        summary: "Stop the service after runs in flight finish, without unregistering",
        usage: ["kody daemon stop [--context <ec id>]"],
        flags: [ecContextFlag],
        notes: [
          "The context shows offline, so chains skip it. It stays stopped until `kody daemon start` or the next login or boot.",
          "To stop runs from anywhere, even while the machine is offline, use `kody daemon pause` instead."
        ]
      },
      {
        name: "pause",
        summary: "Pause the context in Kody so chains skip it (works from any machine)",
        usage: [
          "kody daemon pause [--context <name>] [--reason <text>] [--cancel-runs] [--json]"
        ],
        flags: [
          anyContextFlag,
          ["--reason <text>", "Why, shown on the context (200 characters)"],
          [
            "--cancel-runs",
            "Also cancel runs in flight (default: they finish)"
          ],
          jsonFlag
        ],
        notes: [
          'A server-side pause: chains skip the context ("was paused"), queued runs fail and host commands are refused until `kody daemon resume`. It holds while the machine is offline and across reboots; the daemon stays connected.',
          "Org owners and admins can pause any context attached to their org (a kill switch) but only its operator or Manage holders can resume it."
        ]
      },
      {
        name: "resume",
        summary: "Resume a paused context so chains route runs to it again",
        usage: ["kody daemon resume [--context <name>] [--json]"],
        flags: [anyContextFlag, jsonFlag]
      },
      {
        name: "update",
        summary: "Update the CLI now (here: same as `kody update`; remote: the daemon updates itself)",
        usage: ["kody daemon update [--context <name>] [--remote] [--json]"],
        flags: [ecContextFlag, remoteFlag, jsonFlag],
        notes: [remoteNote]
      },
      {
        name: "config",
        summary: "Show or change a context's daemon config in Kody",
        usage: ["kody daemon config [<command>] [--context <name>] [--json]"],
        flags: [ecContextFlag, jsonFlag],
        notes: ["With no command, shows the config."],
        subcommands: [
          {
            name: "show",
            summary: "Show the concurrency cap",
            usage: ["kody daemon config show [--context <name>] [--json]"],
            flags: [ecContextFlag, jsonFlag]
          },
          {
            name: "set",
            summary: "Set max-concurrent (1-8) or auto-update (on|off)",
            usage: [
              "kody daemon config set max-concurrent <n> [--context <name>] [--json]",
              "kody daemon config set auto-update on|off [--context <name>] [--json]",
              "kody daemon config set hop-recording on|off [--context <name>] [--json]"
            ],
            flags: [ecContextFlag, jsonFlag],
            notes: [
              "max-concurrent is how many runs the daemon takes at once. Kody stores it, so it works while the machine is offline, and a running daemon applies it live with no restart; runs in flight keep running. auto-update needs the daemon online."
            ]
          }
        ]
      },
      {
        name: "uninstall",
        summary: "Remove the background service",
        usage: [
          "kody daemon uninstall [--context <ec id>] [--unregister | --no-unregister]"
        ],
        flags: [
          ecContextFlag,
          ["--unregister", "Also revoke the execution context"],
          ["--no-unregister", "Keep the execution context registered"]
        ]
      },
      {
        name: "env",
        summary: "Set environment variables for the daemon service",
        usage: ["kody daemon env [<command>] [--context <name>] [--json]"],
        flags: [anyContextFlag, jsonFlag],
        notes: [
          "With no command, lists them. Saved in the kody config, so reinstalls and upgrades keep them; set and unset rewrite an installed service file and restart it.",
          "Not for secrets: the service file stores values in plain text. Use Kody credentials.",
          "Behind a TLS-intercepting proxy: kody daemon env set NODE_OPTIONS=--use-system-ca (or NODE_EXTRA_CA_CERTS=<ca file>)."
        ],
        subcommands: [
          {
            name: "list",
            summary: "List the service environment",
            usage: ["kody daemon env list [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "set",
            summary: "Set one or more variables",
            usage: [
              "kody daemon env set KEY=VALUE [KEY=VALUE...] [--context <name>] [--json]"
            ],
            flags: [anyContextFlag, jsonFlag]
          },
          {
            name: "unset",
            summary: "Remove one or more variables",
            usage: [
              "kody daemon env unset KEY [KEY...] [--context <name>] [--json]"
            ],
            flags: [anyContextFlag, jsonFlag]
          }
        ]
      },
      {
        name: "auto-update",
        summary: "Show or change daemon auto-update on this machine",
        usage: ["kody daemon auto-update [<command>] [--json]"],
        flags: [jsonFlag],
        notes: ["With no command, shows the status."],
        subcommands: [
          {
            name: "status",
            summary: "Show whether auto-update is on",
            usage: ["kody daemon auto-update status [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "on",
            summary: "Turn auto-update on",
            usage: ["kody daemon auto-update on [--json]"],
            flags: [jsonFlag]
          },
          {
            name: "off",
            summary: "Turn auto-update off",
            usage: ["kody daemon auto-update off [--json]"],
            flags: [jsonFlag]
          }
        ]
      }
    ]
  },
  {
    name: "update",
    summary: "Install the latest CLI and restart daemon services after runs finish",
    usage: ["kody update"]
  },
  {
    name: "help",
    summary: "Show help for kody or one command",
    usage: ["kody help [<command> \u2026]"]
  }
];
function findCommandHelp(path) {
  let nodes = commandHelpTree;
  let deepest = null;
  const matched = [];
  for (const segment of path) {
    const node = nodes.find((candidate) => candidate.name === segment);
    if (!node) break;
    deepest = node;
    matched.push(segment);
    nodes = node.subcommands ?? [];
  }
  return deepest ? { node: deepest, path: matched } : null;
}
function formatRows(rows) {
  const width = Math.min(Math.max(...rows.map(([left]) => left.length)) + 2, 34);
  return rows.map(
    ([left, right]) => left.length + 2 > width ? `  ${left}
  ${" ".repeat(width)}${right}` : `  ${left.padEnd(width)}${right}`
  ).join("\n");
}
function buildCommandHelp(path) {
  const found = findCommandHelp(path);
  if (!found) return null;
  const { node } = found;
  const full = `kody ${found.path.join(" ")}`;
  const sections = [
    `${full}: ${node.summary} (Kody CLI ${readPackageVersion()})`,
    `Usage:
${node.usage.map((line) => `  ${line}`).join("\n")}`
  ];
  if (node.subcommands?.length) {
    sections.push(
      `Commands:
${formatRows(
        node.subcommands.map((sub) => [sub.name, sub.summary])
      )}`
    );
  }
  sections.push(
    `Flags:
${formatRows([
      ...node.flags ?? [],
      ["-h, --help", "Show help for this command"]
    ])}`
  );
  if (node.notes?.length) sections.push(node.notes.join("\n"));
  if (node.subcommands?.length) {
    sections.push(`Run \`${full} <command> --help\` for a command's flags.`);
  }
  return `${sections.join("\n\n")}
`;
}

// src/help.ts
function formatOrgsHelpBlock(orgs, indent = "  ") {
  if (orgs.length === 0) {
    return `${indent}Not logged in. Run \`kody login\`.
`;
  }
  const lines = [`${indent}Logged-in orgs:`];
  for (const org of orgs) {
    const mark = org.active ? "*" : " ";
    const pending = org.pending ? "  (slug pending \u2014 run any authenticated command)" : "";
    lines.push(
      `${indent}  ${mark} ${org.slug}${org.active ? "  (active)" : ""}${pending}`
    );
  }
  return `${lines.join("\n")}
`;
}
function buildUsage(input = {}) {
  const mcpUrl = input.mcpUrl ?? defaultMcpUrl;
  let orgs = input.orgs;
  if (!orgs) {
    try {
      orgs = listStoredOrgs(
        mcpUrl,
        input.backend,
        input.resolution,
        input.apiUrl ? { apiUrl: input.apiUrl } : void 0
      );
    } catch {
      orgs = [];
    }
  }
  const orgBlock = formatOrgsHelpBlock(orgs);
  return `Kody CLI ${readPackageVersion()}

Install Kody as a remote MCP server in local agents, or use this CLI as a local client.

Usage:
  kody login [--mcp-url <url>] [--api-url <url>] [--org <slug>] [--no-browser | --device | --desktop]
  kody account list [--json] | use <account> | add
  Use --account <account> to select a saved account for one command.
  kody logout [--org <slug>] [--mcp-url <url>] [--api-url <url>]
  kody org list [--json] [--mcp-url <url>] [--api-url <url>]
  kody org use [<slug>] [--mcp-url <url>] [--api-url <url>]
  kody status [--mcp-url <url>] [--api-url <url>]
  kody auth bootstrap (--code <kody_bc_\u2026> | --scopes <list>) [--lifetime short|long | --idle-ttl-seconds <n> --max-lifetime-seconds <n>]
                      [--token <token>] [--mcp-url <url>] [--api-url <url>]
  kody auth oidc --org <slug> --profile <name> [--token-env <VAR> | --token-file <path>] [--audience <aud>] [--api-url <url>] [--json]
  kody auth setup-git [--mcp-url <url>] [--api-url <url>]
  kody auth remove-git [--mcp-url <url>] [--api-url <url>]
  kody git-credential <get|store|erase> [--mcp-url <url>] [--api-url <url>]
  kody whoami [--org <slug>] [--target prod|mock] [--mcp-url <url>] [--token <token>] [--api-url <url>] [--json]
  kody search [query] [--org <slug>] [--entity <ref>] [--domain <id>] [--limit <n>] [--target prod|mock] [--token <token>] [--api-url <url>] [--json]
  kody api <operationId> [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]
  kody chat <command> [--org <slug>] [--json]
  kody chat tail <room-id> [--after <n>] [--limit <n>] [--once] [--notifications] [--json]
  kody secret get <name>\u2026 [--format raw|env|json] [--reveal] [--org <slug>] [--token <token>] [--api-url <url>]
  kody run --secret <name>[=ENV_NAME]\u2026 [--org <slug>] [--token <token>] [--api-url <url>] -- <command> [args\u2026]
  kody package publish [<@owner/leaf|package_id>] [--dry-run] [--build local|context] [--context <name|cloud>] [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]
  kody package collaborators <package> [--org <slug>] [--json] [--token <token>] [--api-url <url>]
  kody package grant <package> (--team <slug> | --user <username>) [--preset read|use|contribute|manage] [--allow-changes-despite-unmappable-credentials | --disallow-changes-despite-unmappable-credentials] [--org <slug>] [--json]
  kody package revoke <package> (--team <slug> | --user <username> | --grant <grant_id>) [--org <slug>] [--json]
  kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--org <slug>] [--json]
  kody package mr list <package> [--org <slug>] [--json]
  kody package mr show <package> <request_id> [--org <slug>] [--json]
  kody package mr merge <package> <request_id> [--org <slug>] [--json]
  kody package mr reject <package> <request_id> [--reason <text>] [--org <slug>] [--json]
  kody package mr close <package> <request_id> [--reason <text>] [--org <slug>] [--json]
  kody execute [--org <slug>] [--invoke <ref> | --code <esm> | --file <path>] [--params <json> | --params-file <path|->] [--conversation-id <id>] [--json]
  kody context register --name <name> [--org <slug>] | kody context list [--json]
  kody context revoke <name|ec id> | kody context delete <name|ec id> [--org <slug>] [--json]
  kody context cancel-run <name|ec id> <run id> [--org <slug>] [--json]
  kody context policy [show] | allow <path> [--mode ro|rw] | remove <path> [--json]
  kody context capability [list] | add command|lan <file.json> | remove command|lan <name> [--json]
  kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]
  kody context grant [show] | allow <path> [--mode ro|rw] | remove <path> | lan on|off [--context <name|ec id>] [--json]
  kody chain show | add <name> | remove <name> [--org <slug>] [--json]
  kody connect --name <name> [--org <slug>] [--no-install] [--key-storage keyring|file] [--yes]
  kody daemon [--context <ec id>]
  kody daemon install [--context <ec id>] [--key-storage keyring|file] [--yes]
  kody daemon status [--context <ec id>] [--json] | logs [--lines <n>] [--follow] | restart | start | stop
  kody daemon health [--context <ec id>] [--max-age <seconds>] [--json]
  kody daemon uninstall [--context <ec id>] [--unregister | --no-unregister]
  kody daemon auto-update [on | off | status] [--json]
  kody update
               [--credential <key=id:credential-id>]\u2026 [--remote] [--context <id|name>] [--fallback chain] [--requires fs,lan] [--chain <a,b,cloud>] [--target prod|mock] [--token <token>] [--api-url <url>] [--allow-private-network]
  kody dev [serve] [--org <slug>] [--target prod|mock] [--reset-storage] [--host <addr>] [--expose-prod] [--port <n>] [--app-base-path <path>] [--allow-private-network] [--no-live-reload] [--run-jobs] [--simulate-latency] [--cold] [--clock <iso|ms>] [--cpu-limit-ms <n>] [--json] [--ready-file <path>]
  kody dev fetch <path> [--method <verb>] [--body <file>] [--target prod|mock] [--json] [--no-attach]
  kody dev job <name> [--target prod|mock] [--dry-run] [--no-wait] [--json]
  kody dev webhook <name> --body <file.json> [--target prod|mock] [--dry-run] [--json]
  kody dev emit <event> --body <event.json> [--target prod|mock] [--dry-run] [--json]
  kody dev check [--target prod|mock] [--build local] [--offline] [--debug] [--json]
  kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--org <slug>] [--json]
  kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--redirect <follow | manual>] [--synthetic] [--json]
  kody app list [--org <slug>] [--json]
  kody app open-link <@org/app | hosted-url> [path] [--json]
  kody billing checkout-link [--org <slug>] [--interval month|year] [--promo-code <code>] [--json]
  kody billing manage-link [--org <slug>] [--json]
  kody billing caps [--org <slug>] [--json]
  kody billing set-cap <target> <cents|clear> <version> [--org <slug>] [--json]
  kody install [--mcp-url <url>] [--clients <ids>] [--yes] [--project] [--json]
  kody skill install [--project]

  Run \`kody <command> --help\` (or \`kody help <command>\`) for one command's
  usage, flags, and subcommands.

  kody connect registers this machine as an execution context and installs
  \`kody daemon\` as a per-user background service (systemd --user on Linux,
  a LaunchAgent on macOS, a Task Scheduler logon task on Windows, no admin
  needed) so it starts at login and restarts after crashes.
  \`kody daemon status\` names each problem with the command that fixes it;
  re-running \`kody daemon install\` repairs the service. Host folders use
  native paths (C:\\Users\\you\\project on Windows). A run can use a host
  folder only when both layers allow it: this machine's local policy
  (\`kody context policy allow\`, the machine owner's call) and the
  context's server grant (\`kody context grant allow\`, needs Contribute
  or Manage on the context, same as executionContextUpdate). \`kody update\`
  installs the latest CLI and restarts services after runs in flight finish.
  Every daemon also auto-updates: it checks npm on start and every ~4h,
  installs the verified new version, and relaunches once runs and background
  commands finish. \`kody daemon auto-update off\` turns it off on this machine.

  Execution contexts guide: https://kody.codes/docs/execution-contexts.

  Profiles (scoped identities for your agents and sub-agents) are an
  experiment: turn it on at https://kody.codes/account/experiments, then
  \`kody execute\` a module that calls \`profileCreate\`, \`profileList\`, or
  \`profileRevoke\`, and share a package with one through
  \`packageCollaboratorSet\` with \`profile_id\` (guide:
  https://kody.codes/docs/profiles).

  kody install configures running local MCP clients (Cursor, Claude Desktop,
  VS Code, Goose, and others). For web-based clients (ChatGPT, Claude.ai, Grok),
  see ${onboardingUrl(defaultMcpUrl)}

Orgs (local store, offline):
${orgBlock}
  --org <slug>
             For \`kody login\` / \`kody logout\`: only the flag counts
             (${orgEnvVar} is ignored). Login binds the browser grant to
             this organization (adds/replaces that org's stored login;
             other orgs stay). Example: \`kody login --org acme\`
             Omit and the server picker binds one org.
             For org-scoped commands (whoami, search, api, execute, \u2026):
             run as this org for one call. Precedence: flag, then
             ${orgEnvVar}, then the active org (\`kody org use\`).

  kody org list
             Show logged-in orgs and mark the active one for the selected API
             host (default: production). Pass \`--api-url\` for a preview host.
             \`--json\` for agents.

  kody org use [<slug>]
             Switch the active org for the selected API host (switching on a
             preview host never changes production). With a slug (agents),
             switches directly. With no slug on a TTY (humans), opens an
             interactive chooser. Without a TTY, pass a slug.

  kody logout
             Without \`--org\`, removes the active org login only (or the
             pending legacy session) for the selected API host. With
             \`--org <slug>\`, removes just that org. Other org logins and
             other API hosts stay untouched. Also clears a stored
             bootstrap/API token for that host when present.

  --clients  Comma-separated ids: ${hostIds.join(", ")}

  auth bootstrap
             Agents on Kody MCP: call the MCP \`api\` tool with operationId
             \`cliCredentialBootstrap\` with no params (\`execute\` is
             refused) and run the returned \`cli_command\` (never ask a
             human to paste a token). \`lifetime: "short"\` has no refresh
             and expires mid-task in waiting loops such as ship-pr.
             Humans: \`kody login\`.
             This command redeems a one-shot \`kody_bc_\u2026\` (POST
             /v1/tokens/bootstrap/redeem, no Authorization header).
             Saves the same credential \`kody login\` saves (every scope
             your org role grants, 14d idle / 3mo max), isolated per API host
             (credentials-kody.codes.json for production,
             credentials-<api-host>.json for preview/other hosts; preview
             bootstrap never touches production credentials or activeOrg);
             every command targeting that API host, including git, uses it.
             \`--lifetime short|long\` or \`--idle-ttl-seconds\` +
             \`--max-lifetime-seconds\` are optional and default to the code's
             lifetime. Never prints the token. Do not call
             \`kody api cliCredentialBootstrapRedeem\` (that would print the
             token).

  --scopes <list>
             Save a deliberately narrower credential (comma- or
             space-separated). The list replaces the login-equivalent
             default. Instead of \`--code\`, the CLI mints the code itself
             with \`--token\`, else ${apiTokenEnvVar}, else the saved
             credential, then redeems and saves it. A child never exceeds
             its parent's scopes or expiry. \`--code\` with \`--scopes\` is
             an error.

  auth oidc  CI only. Trade the job's OIDC token for a short-lived token
             bound to a profile with a matching trust rule (see
             guide:ci_oidc), saved as the CLI credential for --org. In
             GitHub Actions (\`permissions: id-token: write\`) it requests
             the ID token itself and exchanges again on expiry. Elsewhere,
             pass --token-env or --token-file. The audience is
             \`https://kody.codes/@<org>\`.

  auth setup-git
             Install a Git credential helper for HTTPS clones/fetches/pushes
             at \`https://kody.codes/@owner/name.git\` (see guide:auth_setup_git).
             Never mints: uses the saved CLI credential (\`kody login\` or
             \`kody auth bootstrap\`), which must be user-owned and hold
             \`package:read\` and \`package:write\`. It authorizes every repo
             you can access across all orgs. Requires a server that advertises
             \`org_binding\`. Configures a stable
             \`credential.https://<host>.helper\` (global \`kody\` only when
             its version supports \`git-credential\`, else
             \`npx -y @kodycodes/cli@<exact>\` \u2014 never a major-only range or
             ephemeral npx cache path) + \`useHttpPath\`. Re-run (or any
             newer CLI command) rewrites stale helper pins, replacing only
             Kody's entry (an empty \`helper =\` reset stays). Undo with
             \`kody auth remove-git\`. Does not change \`kody login\` /
             existing auth flows.

  auth remove-git
             Inverse of \`auth setup-git\`: removes the Kody
             \`credential.https://<host>.helper\` entries setup-git may have
             written (global and local; including stale \`~/.npm/_npx\` and
             major-only \`@1\` pins; other helpers and an empty
             \`helper =\` reset stay), \`useHttpPath\`, and revokes any token an older CLI left
             in the old API-token slot. Idempotent when nothing is set up;
             prints what it removed. Leaves the saved credential alone.

  git-credential
             Git credential helper invoked by git after \`auth setup-git\`
             (\`get\` returns username=x / password=kody_at_\u2026 for the Kody
             host: ${apiTokenEnvVar} when set, else the saved CLI credential,
             refreshed like any command; never mints; \`store\`/\`erase\` are
             no-ops). Not meant for interactive
             use.

  api        Call one Open API operation by operationId + flat --params
             JSON (same shape as the MCP \`api\` tool). Uses scoped API
             auth only (\`--token\` / ${apiTokenEnvVar} / stored bootstrap).
             Prints JSON. Example: \`kody api usageGet --params '{}'\`.
             Large params: \`--params-file patch.json\`, or pipe them with
             \`--params -\` (\`--params-file -\` also reads stdin). Params
             must be one JSON object.
             Credential fill placement via \`secretSet\` /
             \`credentialUpdate\` params, e.g. \`placement:{"headers":true}\`
             (new secrets default headers-only when omitted). The gateway
             enforces it; query, path, and body also need the owner's opt-in
             on the credential page.
             Unknown operationIds error clearly; see
             ${defaultApiUrl}/openapi.json. tokenCreate / tokenRotate
             responses include a one-time token value \u2014 prefer env storage
             over pasting into chat.

  chat       Experimental. Follow workspace rooms with people and
             agents. Use \`kody chat list\` to find a room ID.
             \`kody chat read <room-id> --json\` returns a snapshot.
             \`kody chat tail <room-id> --json\` streams NDJSON events.
             Save each cursor after processing and resume with --after.
             Use \`kody chat activity\` to acknowledge a message or signal
             that your agent is working on a reply.
             See \`kody chat --help\` for files, questions, and controls.

  package publish
             \`--dry-run\` measures a depth-one Git pack of HEAD, source,
             encoded check bytes and generated assets without uploading.
             Actual push size depends on history and the remote's objects.
             Thin wrapper for Open API \`packagePublishExternalPush\` (same
             auth as \`kody api\`). Optional positional is a \`package_id\`, or a
             name (\`@owner/leaf\` or bare leaf) resolved to its package_id
             via \`packageList\` in the current org. Extra fields
             via \`--params\` JSON (e.g. \`allow_force\`). Publish always runs
             as a durable workflow: the CLI follows it, prints each phase
             to stderr, then prints the stored result JSON. Ctrl-C cancels
             the run. Exit 0 for \`published\` and \`already_published\`
             (including when \`artifacts_rebuilt\` is true) or \`deduped\`,
             which names the workflow handling the same commit. Exit 1 for a
             run that failed, and for refusal/rejection
             statuses (\`checks_failed\`, \`locked\`, \`approval_required\`,
             \`not_fast_forward\`) \u2014 the API \`message\` (or a checks summary)
             goes to stderr, like npm. Exit 1 for \`held_for_approval\` too:
             the commit is built but not live until the owner approves its
             new capabilities at \`approval_url\` (also printed to stderr);
             \`serving_commit\` is what still runs. Auth / permission / network failures
             also exit 1; with \`--json\`, stdout also gets
             \`{ error, message, sent }\` where \`sent\` is \`false\` (connect
             phase \u2014 request not sent) or \`"unknown"\` (may have reached the
             server \u2014 prefer \`kody api packageRunResult\` with \`workflow_id\`
             when known before retrying).
             Re-publishing the same commit is safe: an active durable run is
             deduped; a finished publish returns \`already_published\`.

  package collaborators | grant | revoke
             Who can use one package, and add or remove teams and members of
             the org (\`--org\`). \`<package>\` is \`@owner/leaf\`, the kody id,
             or the package id. \`grant\` adds a team or org member or changes
             their preset (default \`use\`) via \`packageCollaboratorSet\`;
             \`--user\` outside the org adds an outside collaborator.
             \`--preset read\` shares only the source: they can read, clone,
             and fork it (\`packageFork\`) but not run it or open its app. \`revoke\` removes one by
             team, user, or grant id via \`packageCollaboratorRemove\`. Needs
             Manage on the package and a token with
             \`package:manage_access\` (\`auth bootstrap --scopes \u2026\`); same
             auth as \`kody api\`. Prints a short summary, or the API JSON
             with \`--json\`.

  --token / ${apiTokenEnvVar}
             Scoped API token (preferred via env). One resolver picks the
             credential, and \`kody whoami\` reports that pick:
             every command: --token, ${apiTokenEnvVar}, then the saved CLI
             credential (\`kody login\` / \`kody auth bootstrap\`).
             CI/headless: \`tokenCreate\` with \`org:execute\` plus the
             capability scopes you need.
             Profiles: \`tokenCreate\` with \`profile_id\`, or
             \`profileHandoff\` for a new sub-profile, mints a token
             that acts as that profile. To connect to /mcp as a profile,
             choose it under Connect as when approving the OAuth connection.
             For local execute, a valid \`kody login\` session can also
             supply Bearer when no scoped token is available (no tokenCreate
             exchange). User-owned tokens (\`org_binding: user\`) honor
             \`--org\` / ${orgEnvVar} as \`?org=\` on API calls.

  execute    Runs on this machine by default (workerd, Linux/macOS/Windows).
             Requires Node.js 22.19 or newer. \`--file\` entries are bundled
             (relative imports and npm packages; \`kody:*\` stays external)
             before workerd loads them, as with hosted execute and publish.
             Unresolvable imports fail with a clear bundle error.
             \`--invoke kody:@scope/pkg/export\` (or \`@scope/pkg#export\`)
             is client-side sugar: the CLI writes the thin passthrough
             (the \`--code\` import wrapper) for local and remote runs.
             From a package directory, \`--invoke ./export\` runs a local package.json#exports
             key. Auth: \`--token\` /
             ${apiTokenEnvVar}, else stored \`auth bootstrap\` token, else
             paired \`kody login\` credentials. Static kody:@\u2026 imports are fetched via POST
             /v1/local-execute/package-graph and embedded in local workerd
             (CapabilityProxy only for per-call kody:runtime hops, never the
             whole module). Fails clearly when that package-graph API is
             unavailable. Local failures never fall back to remote execution.
             Package-scoped \`secretSet\` needs \`package_id\` locally (Kody
             checks the package is in your org and that you may create
             secrets there). \`secretSetMany\` / \`secretDelete\` with scope
             package stay unavailable locally (no package secret authority).

  --remote   Run via Kody using your default chain, or Kody cloud if no chain
             is configured. Routing flags
             (--context, --chain, --fallback, --requires) also opt into remote
             execution. Mock runs cannot use --remote or routing flags.
  --context <id|name>
             Run on one execution context (no fallback unless
             \`--fallback chain\`).
  --requires fs,lan
             Skip targets that lack local files (fs) or the local network
             (lan); Kody cloud never satisfies either.
  --chain <a,b,cloud>
             This run's own ordered chain (up to 8 contexts, \`cloud\` only
             last), replacing your default chain. Skipped entries are listed
             with a reason when nothing qualifies.
             Automations set theirs with
             \`kody api automationExecutionSet --params '{"kind":"job","jobId":"\u2026","execution":{"context":"laptop"}}'\`
             (read with \`automationExecutionGet\`).
  --credential <key=id:credential-id>
             Pick which credential each \`credential(key)\`
             / \`credentials(key)\` call gets. Repeatable.
             Use an id from \`credentialList\`, or \`--credential github=\` for none on
             purpose. On local runs, sent as CapabilityProxy top-level
             \`credentials\` (code never sets the map) after a
             \`credentialClientCheck\` preflight. Remote runs send the map to
             the execute API.

  --allow-private-network
             Allow local execute or \`kody dev\` code to fetch private and
             local network addresses. Default is public-only. Cannot be used
             with remote execute.

  --target prod|mock
             Where CapabilityProxy / mock hops go for credentials, kody:*,
             execute, invoke, and search. Same meaning on \`dev\`,
             \`execute\`, and \`search\`. Defaults: \`mock\` for \`kody dev\`;
             \`prod\` for execute/search (unchanged). \`--target mock\`
             starts the built-in CLI mock (no kody-celld): scratch
             \`packageStorage\` for the working-tree package; fake or local
             credentials so unpublished packages never touch real secrets.
             Unimplemented mock routes refuse with
             \`not_implemented_in_mock\`. Without \`.kody/mocks.ts\`, mock
             ambient fetch can still reach the public network (not
             offline). \`--target prod\` keeps the process local but does
             **not** give the working-tree package hosted
             \`packageStorage\` / \`packageSecrets\`. That is intentionally
             unsupported: publish is the trust boundary. Imported published
             deps still use their own hosted storage/secrets. See the
             package apps guide target table.

  --reset-storage
             With \`--target mock\`, delete the mock session store before the
             command. In a package directory it also deletes that package's
             local Kody state (package storage, local D1 and Durable Objects,
             the local account). Refuses while kody dev uses that state.

  --app-base-path <path>
             With \`kody dev\`, serve the old path address instead of the
             app's own origin. By default the app is at the root of
             \`http://<package-name>--<scope>.localhost:<port>/\` with an
             empty \`packageContext.appBasePath\`. With
             \`--app-base-path /<package-name>\` it is under that path on
             \`http://<scope>.localhost:<port>\`, like the hosted path
             address (the \`--ready-file\` JSON reports it as
             \`basePath\`). With \`--target mock\` that is the only path
             accepted.

  --host <addr>
             With \`kody dev serve\`, the address the dev server listens on
             (default \`127.0.0.1\`). \`0.0.0.0\`, \`::\`, or a LAN IP lets
             phones, tablets, and other devices on your network open the
             app; kody dev prints the LAN URLs and warns on stderr that
             anyone who can reach the port can use the app. Only this
             machine's own addresses are accepted as Host. Non-loopback
             hosts with \`--target prod\` are refused unless
             \`--expose-prod\` is also passed.

  --expose-prod
             With \`kody dev --host <non-loopback>\`, allow \`--target prod\`:
             every device that can reach the port acts with your real Kody
             credentials.

  --dry-run  With \`kody dev job|webhook|emit\`, print the module path and
             params that would run without invoking (safe against prod side
             effects). Does not apply to serve/fetch/check.

  --no-wait  With \`kody dev job\` attached to a running mock dev server,
             return the run ID as soon as the run starts.

  --passthrough <host,\u2026>
             With \`--target mock\` and a package \`.kody/mocks.ts\`, allow
             listed hosts to use the real network (credentials stay fake \u2014
             never carries real secrets). Unmatched hosts fail with
             \`unmocked_request\` plus a paste-ready MSW handler stub.
             Ignored on \`--target prod\`. On mock, outbound fetch always
             goes through the Node gateway: with \`.kody/mocks.ts\`, unmatched
             hosts (and all \`createAuthenticatedFetch\` / credentialed hops
             without a handler) fail closed; without the file, public hosts
             passthrough and private hosts need \`--allow-private-network\`.

  kody dev   Local testing for unpublished packages. Serves \`kody.app.entry\`
             on localhost via workerd with hot reload (mount-stripped path;
             packageContext.hostedUrl / appBasePath point at localhost).
             Rebuilds swap to a new workerd only once it listens (requests
             wait; no 503 or stale bundle). Build errors (file:line:col +
             code frame) and uncaught handler errors (stack mapped to your
             .ts sources) are served as dev-only 500 pages until fixed. App
             console.* streams to the terminal tagged by request. HTML pages
             live-reload after each rebuild and show an error overlay
             (SSE at /__kody/dev/events; \`--no-live-reload\` disables).
             Stable default port per package (4100-4999, next free port
             if taken); \`--port <n>\` is exact (\`--port 0\` = any).
             Serves \`kody.app.client\` at /_assets/client.<hash>.js
             (packageContext.clientModuleUrl), \`kody.app.assets\` under
             /_assets/, and /_assets/__version.json. \`kody.dev.prebuild\`
             (shell command) runs only for \`kody dev\` serve rebuilds \u2014 not
             \`kody dev check\` or publish \u2014 to regenerate assets; commit
             generated files that exports import. \`kody.dev.ignore\` lists
             watcher path prefixes to skip.
             Agents: \`--json\` streams NDJSON events (ready, rebuild_start,
             rebuild_ok, build_error, runtime_error, log); GET
             /__kody/dev/status returns build id + last error;
             \`--ready-file <path>\` writes { url, port, basePath, pid } once
             ready. \`kody dev fetch\` attaches to a running \`kody dev\` for
             the same package and target (\`--no-attach\` boots a one-shot
             server).
             Bundles with the same esbuild path as publish (\`local-bundle\`).
             Four surfaces: exports (\`execute --invoke ./export\` or
             \`--file\` against the local package), webhooks
             (\`kody dev webhook\`), schedules (\`kody dev job\` \u2014 runs once,
             never schedules locally), subscriptions
             (\`kody dev emit <event> --body event.json\`). \`kody dev check\`
             bundles + light publish validations without running (and fails
             when a bundle input is gitignored / untracked-ignored, since
             publish builds the git snapshot), then runs the server publish
             checks on the same tree (\`packageCheck\`, the checks publish
             runs, credential stamp gate included) with your login. The
             tree is uploaded once and checked in a durable run: phase and
             artifact chunk progress prints to stderr, and Ctrl-C cancels
             the run. Build Git-ignored \`kody.app.assets\` before checking.
             Check sends their paths, sizes and SHA-256 hashes. Publish
             uploads the files and verifies the pushed commit.
             \`--build local\` builds the publish targets locally with the
             publish-offload builder and runs the online publish checks while
             skipping the cloud artifact rebuild (matching \`package publish --build local\`).
             \`--offline\` skips the server checks and prints a warning.
             \`--debug\` prints the publish checks
             call to stderr: HTTP status, server error code, request id,
             time, and upload size. When the package uses credentialed
             fetch and \`.kody/mocks.ts\` is missing, check soft-suggests
             adding that file. A fetch that sends a non-literal body without
             \`x-kody-secret-resolution\` prints a WARNING and still passes. On
             \`--target mock\`, \`kody:@\` deps resolve from this package's
             exports, \`.kody/deps.json\` / \`package.json#kody.localDeps\`
             path maps, then published package-graph when a login/API token
             is available (storage/credentials stay on the mock; local-only
             deps need no login). Optional \`.kody/mocks.ts\` exports MSW
             \`handlers\` for outbound fetch mocking (local-dev hook / Node
             gateway; not a publish entrypoint; ignored on
             \`--target prod\`). Git-tracked files under \`.kody/\` still
             ship in the published source snapshot \u2014 gitignore local-only
             mocks/deps maps (or \`git rm --cached\` if already tracked).
             \`createAuthenticatedFetch\`, \`credential().fetch\`,
             \`gatewayFetch\`, and \`gatewayFetchStream\` all match against
             the handlers. Unmocked requests fail closed with a
             ready-to-paste MSW handler stub pointing at
             \`.kody/mocks.ts\`. Share previews are out of scope.

  kody app check
             Optional quality check for a package app. Renders the
             \`kody dev\` preview already running for the package (started
             without \`--port\`, same target and org), or starts its own
             when none is running. Renders it in Chromium at desktop and
             mobile sizes in light and dark, and runs axe-core and
             Lighthouse. Writes \`app-check.md\` (short summary for agents)
             and \`app-check.json\` (full results) to
             \`<package>/.kody/app-check/\` (or \`--out <dir>\`). Pass or fail
             is in the report; the command exits non-zero only when the
             preview or browser cannot start, or when the package does not
             build (it prints the build error instead of auditing the
             build-error page). The first run installs
             Playwright, axe-core, and Lighthouse into the Kody cache
             (\`KODY_CACHE_DIR\`) and Chromium into the Playwright
             browsers folder, and reuses them after that. Run it
             during development. See guide:agent_wiki_building_apps.
             Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.

  kody app fetch
             Call a hosted package app you can run, as you: one HTTP request
             through the Kody API (\`appFetch\`), answered with the app's
             status and body. Name the app as \`@org/app\` or by its hosted
             URL; apps shared with you from other orgs work too. This is a
             real visit with real side effects. Your token goes to the Kody
             API only, never to the app's hosted URL. If the app needs your
             one-time confirmation, the error gives the link to open. The
             body prints to stdout (up to 102400 bytes); \`--out <file>\`
             writes up to 10 MB to a file.

  kody app list
             List the package apps you can run, across your orgs and apps
             shared with you. \`--org <slug>\` lists one org only.

  kody app open-link
             Print a one-time link that opens a hosted package app in a
             browser as you (\`appOpenLink\`), for an agent that needs the
             app in its own browser. The link works once, within 5 minutes,
             and signs that browser in to that one app for 60 minutes with
             the same access as \`kody app fetch\`. It is not a Kody
             sign-in, and your token never goes to the app's hosted URL.

  kody billing checkout-link
             Pro checkout is closed. When a purchase is unavailable,
             this command prints the reason and exits 1. For extra file
             space, owners can check Storage settings in Files.

  kody billing caps
             List monthly credit limits and spend. Use --json for edit targets.

  kody billing set-cap
             Set a monthly limit in cents or clear it. Use the target and
             version from billing caps --json. Zero blocks new work.

  kody billing manage-link
             Print a link to the workspace billing page to manage an
             existing subscription. Only an owner can change file storage.

Environment:
  KODY_MCP_URL        Override the default MCP URL (${defaultMcpUrl})
  ${orgEnvVar}             Default org slug for org-scoped commands (overridden by --org)
  ${apiTokenEnvVar}      Scoped API token for token-auth search / whoami / api / execute
  KODY_API_URL        Override the Kody API URL (${defaultApiUrl})
  KODY_TARGET         Default \`prod\`|\`mock\` (overridden by --target)
  KODY_MOCK_SESSION_ID  Scratch storage key for --target mock (default: default)
  KODY_CACHE_DIR      Where local execute caches workerd (default: user cache dir)
  KODY_WORKERD_PATH   Use this workerd binary instead of the pinned download
`;
}

// src/org-resolve.ts
function resolveOrgSlug(input) {
  if (input.flag !== void 0) return orgSlugFromFlag(input.flag);
  const fromEnv = input.env?.[orgEnvVar] ?? process.env[orgEnvVar];
  if (typeof fromEnv === "string" && fromEnv.trim()) {
    return orgSlugFromFlag(fromEnv);
  }
  if (typeof input.activeOrg === "string" && input.activeOrg.trim()) {
    return orgSlugFromFlag(input.activeOrg);
  }
  return void 0;
}

// src/unknown-cli-option.ts
var flagShapedValue = /^--[A-Za-z][\w-]*$/;
function suggestKnownCliOption(rawName, knownOptions) {
  const raw = rawName.replace(/^--/, "").replace(/^-/, "");
  const suffixHit = knownOptions.filter((name) => raw === name || raw.endsWith(`-${name}`)).sort((left, right) => right.length - left.length)[0];
  return suffixHit === void 0 ? null : `--${suffixHit}`;
}
function unknownCliOptionError(rawName, knownOptions) {
  if (rawName === "--local") {
    return new Error(
      'Unknown option "--local". For kody execute, omit it to run locally or pass --remote to run on Kody.'
    );
  }
  const suggestion = suggestKnownCliOption(rawName, knownOptions);
  return new Error(
    suggestion ? `Unknown option ${JSON.stringify(rawName)}. Did you mean ${suggestion}?` : `Unknown option ${JSON.stringify(rawName)}. Run \`kody --help\` for usage.`
  );
}
function assertNoUnknownCliOptions(tokens, knownOptionNames) {
  const knownOptions = new Set(knownOptionNames);
  for (const token of tokens) {
    if (token.kind !== "option" || token.name === void 0) continue;
    if (!knownOptions.has(token.name)) {
      throw unknownCliOptionError(
        token.rawName ?? `--${token.name}`,
        knownOptionNames
      );
    }
    if (token.inlineValue !== true && typeof token.value === "string" && flagShapedValue.test(token.value)) {
      throw unknownCliOptionError(token.value, knownOptionNames);
    }
  }
}

// src/package-collaborators.ts
var packageCollaboratorPresets = [
  "read",
  "use",
  "contribute",
  "manage"
];
var packageCollaboratorActions = [
  "collaborators",
  "grant",
  "revoke"
];
function isPackageCollaboratorAction(value) {
  return packageCollaboratorActions.includes(value);
}
var packageCollaboratorUsage = [
  "Usage: kody package collaborators <@owner/leaf|kody_id|package_id> [--org <slug>] [--json]",
  "       kody package grant <package> (--team <slug> | --user <username>) [--preset read|use|contribute|manage] [--allow-changes-despite-unmappable-credentials | --disallow-changes-despite-unmappable-credentials] [--org <slug>] [--json]",
  "",
  "While a package has unmappable credentials (publisher-supplied, or shared with app visitors),",
  "only org Owners can push, publish, or change it. Contribute or Manage grants still save, with a",
  "warning naming those credentials. An Owner can pass --allow-changes-despite-unmappable-credentials",
  "to let that one person or team change it anyway (they could make its code use the credentials);",
  "--disallow-changes-despite-unmappable-credentials turns it back off.",
  "       kody package revoke <package> (--team <slug> | --user <username> | --grant <grant_id>) [--org <slug>] [--json]"
].join("\n");
function readAllowUnmappable(values) {
  const allow = values["allow-changes-despite-unmappable-credentials"] === true;
  const disallow = values["disallow-changes-despite-unmappable-credentials"] === true;
  if (allow && disallow) {
    throw new Error(
      `Pass only one of --allow-changes-despite-unmappable-credentials or --disallow-changes-despite-unmappable-credentials.
${packageCollaboratorUsage}`
    );
  }
  if (allow) return true;
  if (disallow) return false;
  return void 0;
}
function readFlag(value, name) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`--${name} needs a value.
${packageCollaboratorUsage}`);
  }
  return value.trim();
}
function readSubject(values, allowGrant) {
  const team = readFlag(values.team, "team");
  const user = readFlag(values.user, "user");
  const grant = allowGrant ? readFlag(values.grant, "grant") : void 0;
  const given = [team, user, grant].filter((value) => value !== void 0);
  if (given.length !== 1) {
    throw new Error(
      `Pass exactly one of ${allowGrant ? "--team, --user, or --grant" : "--team or --user"}.
${packageCollaboratorUsage}`
    );
  }
  if (team) return { kind: "team", slug: team.replace(/^@/, "") };
  if (user) return { kind: "user", username: user.replace(/^@/, "") };
  return { kind: "grant", grantId: grant };
}
function readPreset(value) {
  const preset = readFlag(value, "preset") ?? "use";
  if (!packageCollaboratorPresets.includes(preset)) {
    throw new Error(
      `--preset must be one of ${packageCollaboratorPresets.join(", ")}.`
    );
  }
  return preset;
}
function parsePackageCollaboratorCommand(input) {
  const packageId = input.positionals[0]?.trim();
  if (!packageId || input.positionals.length > 1) {
    throw new Error(packageCollaboratorUsage);
  }
  switch (input.action) {
    case "collaborators":
      return { action: "collaborators", packageId };
    case "grant": {
      const subject = readSubject(input.values, false);
      if (subject.kind === "grant") throw new Error(packageCollaboratorUsage);
      const allow = readAllowUnmappable(input.values);
      return {
        action: "grant",
        packageId,
        subject,
        preset: readPreset(input.values.preset),
        ...allow === void 0 ? {} : { allowUnmappableCredentialChanges: allow }
      };
    }
    case "revoke":
      if (readAllowUnmappable(input.values) !== void 0) {
        throw new Error(
          `--allow-changes-despite-unmappable-credentials and --disallow-changes-despite-unmappable-credentials are only for grant.
${packageCollaboratorUsage}`
        );
      }
      if (input.values.preset !== void 0) {
        throw new Error(
          `--preset is only for grant.
${packageCollaboratorUsage}`
        );
      }
      return {
        action: "revoke",
        packageId,
        target: readSubject(input.values, true)
      };
    default: {
      const exhaustive = input.action;
      throw new Error(`Unhandled package action: ${String(exhaustive)}`);
    }
  }
}
function formatWarnings(warnings) {
  return (warnings ?? []).map((warning) => `Warning: ${warning}
`).join("");
}
function describeSubject(subject) {
  return subject.kind === "team" ? `team ${subject.slug}` : `@${subject.username}`;
}
function collaboratorLabel(collaborator) {
  if (collaborator.subject_type === "team") {
    return collaborator.team_slug ? `${collaborator.team_slug}${collaborator.team_name ? ` (${collaborator.team_name})` : ""}` : collaborator.subject_id;
  }
  if (!collaborator.username)
    return collaborator.display_name ?? collaborator.subject_id;
  return collaborator.display_name ? `@${collaborator.username} (${collaborator.display_name})` : `@${collaborator.username}`;
}
function presetLabel(collaborator) {
  return collaborator.preset ?? `custom (${collaborator.permissions.length} permissions)`;
}
function formatCollaboratorList(list) {
  const header = `${list.package.name} (${list.package.id})${list.unmappable_credentials ? `
Notice: ${list.unmappable_credentials.notice}` : ""}`;
  if (list.collaborators.length === 0) {
    return `${header}
No collaborators. Org owners always have full access.
`;
  }
  const rows = list.collaborators.map((collaborator) => [
    collaborator.kind,
    collaboratorLabel(collaborator),
    `${presetLabel(collaborator)}${collaborator.unmappable_credential_warning ? collaborator.allow_changes_despite_unmappable_credentials ? " (changes allowed despite unmappable credentials)" : " (changes locked: unmappable credentials)" : ""}`,
    collaborator.grant_id
  ]);
  const widths = [0, 1, 2].map(
    (column) => Math.max(...rows.map((row) => row[column].length))
  );
  const lines = rows.map(
    (row) => row.map((cell, column) => column < 3 ? cell.padEnd(widths[column]) : cell).join("  ")
  );
  return `${header}
${lines.join("\n")}
`;
}
function findCollaborator(list, subject) {
  const match = list.collaborators.find(
    (collaborator) => subject.kind === "team" ? collaborator.subject_type === "team" && collaborator.team_slug === subject.slug : collaborator.subject_type === "user" && collaborator.username?.toLowerCase() === subject.username.toLowerCase()
  );
  if (!match) {
    throw new Error(
      `${describeSubject(subject)} is not a collaborator on ${list.package.name}.`
    );
  }
  return match;
}
async function runPackageCollaboratorPlan(input) {
  const { plan, call, json } = input;
  const print2 = (value, text) => json ? `${JSON.stringify(value, null, 2)}
` : text;
  switch (plan.action) {
    case "collaborators": {
      const list = await call("packageCollaboratorList", {
        package_id: plan.packageId
      });
      return print2(list, formatCollaboratorList(list));
    }
    case "grant": {
      const result = await call("packageCollaboratorSet", {
        package_id: plan.packageId,
        ...plan.subject.kind === "team" ? { team_slug: plan.subject.slug } : { username: plan.subject.username },
        preset: plan.preset,
        ...plan.allowUnmappableCredentialChanges === void 0 ? {} : {
          allow_changes_despite_unmappable_credentials: plan.allowUnmappableCredentialChanges
        }
      });
      return print2(
        result,
        `${collaboratorLabel(result.collaborator)} now has ${presetLabel(result.collaborator)} on ${result.package.name} (grant ${result.collaborator.grant_id}).
${formatWarnings(result.warnings)}`
      );
    }
    case "revoke": {
      const target = plan.target;
      let grantId;
      let label;
      let packageName = plan.packageId;
      if (target.kind === "grant") {
        grantId = target.grantId;
        label = `grant ${grantId}`;
      } else {
        const list = await call("packageCollaboratorList", {
          package_id: plan.packageId
        });
        const collaborator = findCollaborator(list, target);
        grantId = collaborator.grant_id;
        label = collaboratorLabel(collaborator);
        packageName = list.package.name;
      }
      const result = await call("packageCollaboratorRemove", {
        package_id: plan.packageId,
        grant_id: grantId
      });
      return print2(result, `Removed ${label} from ${packageName}.
`);
    }
    default: {
      const exhaustive = plan;
      throw new Error(`Unhandled package plan: ${JSON.stringify(exhaustive)}`);
    }
  }
}

// src/package-merge-requests.ts
var packageMergeRequestActions = [
  "open",
  "list",
  "show",
  "merge",
  "reject",
  "close"
];
var packageMergeRequestUsage = [
  "Usage: kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--json]",
  "       kody package mr list <package> [--json]",
  "       kody package mr show <package> <request_id> [--json]",
  "       kody package mr merge <package> <request_id> [--json]",
  "       kody package mr reject <package> <request_id> [--reason <text>] [--json]",
  "       kody package mr close <package> <request_id> [--reason <text>] [--json]"
].join("\n");
function requiredFlag(values, name) {
  const value = values[name];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`--${name} needs a value.
${packageMergeRequestUsage}`);
  }
  return value.trim();
}
function optionalFlag(values, name) {
  const value = values[name];
  if (value === void 0) return void 0;
  if (typeof value !== "string") {
    throw new Error(`--${name} needs a value.
${packageMergeRequestUsage}`);
  }
  return value.trim();
}
function isPackageMergeRequestAction(value) {
  return packageMergeRequestActions.includes(
    value ?? ""
  );
}
function parsePackageMergeRequestCommand(input) {
  const packageId = input.positionals[0]?.trim();
  if (!packageId) throw new Error(packageMergeRequestUsage);
  if (input.action === "open") {
    if (input.positionals.length !== 1) {
      throw new Error(packageMergeRequestUsage);
    }
    const description = optionalFlag(input.values, "description");
    return {
      action: "open",
      packageId,
      branch: requiredFlag(input.values, "branch"),
      title: requiredFlag(input.values, "title"),
      ...description === void 0 ? {} : { description }
    };
  }
  if (input.action === "list") {
    if (input.positionals.length !== 1) {
      throw new Error(packageMergeRequestUsage);
    }
    return { action: "list", packageId };
  }
  const requestId = input.positionals[1]?.trim();
  if (!requestId || input.positionals.length !== 2) {
    throw new Error(packageMergeRequestUsage);
  }
  const reason = optionalFlag(input.values, "reason");
  if (reason !== void 0 && !["reject", "close"].includes(input.action)) {
    throw new Error("--reason is only for reject or close.");
  }
  if (["reject", "close"].includes(input.action)) {
    return {
      action: input.action,
      packageId,
      requestId,
      ...reason === void 0 ? {} : { reason }
    };
  }
  return {
    action: input.action,
    packageId,
    requestId
  };
}
function print(value, json, text) {
  return json ? `${JSON.stringify(value, null, 2)}
` : text;
}
async function runPackageMergeRequestPlan(input) {
  const { plan, call, json } = input;
  const params = { package_id: plan.packageId };
  switch (plan.action) {
    case "open": {
      const result = await call("packageMergeRequestOpen", {
        ...params,
        branch: plan.branch,
        title: plan.title,
        description: plan.description
      });
      return print(
        result,
        json,
        `Opened merge request for ${plan.branch} on ${plan.packageId}.
`
      );
    }
    case "list": {
      const result = await call("packageMergeRequestList", params);
      return print(result, json, `${JSON.stringify(result, null, 2)}
`);
    }
    case "show": {
      const result = await call("packageMergeRequestGet", {
        ...params,
        request_id: plan.requestId
      });
      return print(result, json, `${JSON.stringify(result, null, 2)}
`);
    }
    case "merge": {
      const request = await call("packageMergeRequestGet", {
        ...params,
        request_id: plan.requestId
      });
      const result = await call("packageMergeRequestMerge", {
        ...params,
        request_id: plan.requestId,
        expected_head_commit: request.headCommit,
        expected_base_commit: request.current_base_commit
      });
      const text = result.status === "owner_must_merge" ? `This merge must be completed by a package owner: ${result.request_url ?? ""}
` : result.status === "merged" ? `Merged ${plan.requestId} at ${result.merged_commit ?? "unknown commit"}.${result.branch_kept_newer_commits ? ` Newer commits remain on ${request.branch}.` : ""}
` : result.status === "main_not_published" ? `The locked package's default branch is not its published commit. Current default-branch tip: ${result.current_base_commit ?? "missing"}; published commit: ${result.published_commit ?? "never published"}.
` : `${result.status ?? "Merge did not complete."}
`;
      return print(result, json, text);
    }
    case "reject":
    case "close": {
      const operation = plan.action === "reject" ? "packageMergeRequestReject" : "packageMergeRequestClose";
      const result = await call(operation, {
        ...params,
        request_id: plan.requestId,
        reason: plan.reason
      });
      return print(
        result,
        json,
        `${plan.action === "reject" ? "Rejected" : "Closed"} ${plan.requestId}.
`
      );
    }
    default: {
      const exhaustive = plan;
      throw new Error(`Unhandled package merge request action: ${exhaustive}`);
    }
  }
}

// src/params-input.ts
import { readFile } from "node:fs/promises";
var stdinPath = "-";
var objectExample = '{"query":"email"}';
async function readParamsFlags(values) {
  const inline = typeof values.params === "string" ? values.params : void 0;
  const file = typeof values["params-file"] === "string" ? values["params-file"] : void 0;
  if (inline !== void 0 && file !== void 0) {
    throw new Error(
      "Pass params one way: --params <json> inline, or --params-file <path> (use - for stdin)."
    );
  }
  if (inline === stdinPath || file === stdinPath) {
    return parseParamsJson(await readStdin(), "stdin params");
  }
  if (file !== void 0) {
    if (!file.trim()) {
      throw new Error("Pass a path to --params-file, or - to read stdin.");
    }
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      throw new Error(
        `Could not read --params-file ${file}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return parseParamsJson(text, `--params-file ${file}`);
  }
  if (inline !== void 0) return parseParamsJson(inline, "--params");
  return void 0;
}
function paramsReadStdin(values) {
  return values.params === stdinPath || values["params-file"] === stdinPath;
}
function parseParamsJson(text, source) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${source} must be valid JSON (${error instanceof Error ? error.message : String(error)}). Pass one JSON object, e.g. ${objectExample}.`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `${source} must be a JSON object, e.g. ${objectExample} (got ${parsed === null ? "null" : Array.isArray(parsed) ? "an array" : typeof parsed}).`
    );
  }
  return parsed;
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

// src/cli.ts
var orgScopedCommands = /* @__PURE__ */ new Set([
  "context",
  "connect",
  "chain",
  "login",
  "account",
  "logout",
  "whoami",
  "search",
  "api",
  "package",
  "execute",
  "dev",
  "preview",
  "app",
  "chat",
  "billing",
  "auth",
  "secret",
  "run"
]);
function commandUsesStoredActiveOrg(input) {
  const { command } = input;
  switch (command) {
    case "version":
    case "help":
    case "status":
    case "org":
    case "account":
    case "login":
    case "logout":
    case "update":
    case "install":
    case "skill":
    case "git-credential":
      return false;
    case "daemon":
      return isRemoteDaemonCommand({
        sub: input.positionals[0],
        apiUrl: input.apiUrl,
        ...input.context ? { context: input.context } : {},
        ...input.remote ? { remote: true } : {}
      });
    case "context":
    case "connect":
    case "chain":
    case "whoami":
    case "search":
    case "api":
    case "package":
    case "execute":
    case "dev":
    case "preview":
    case "app":
    case "chat":
    case "billing":
    case "auth":
    case "secret":
    case "run":
      return true;
    default: {
      const exhaustive = command;
      throw new Error(`Unhandled CLI command: ${String(exhaustive)}`);
    }
  }
}
function resolveCliDestination(values, env = process.env) {
  const mcpUrl = typeof values["mcp-url"] === "string" && values["mcp-url"] || env.KODY_MCP_URL || defaultMcpUrl;
  const apiUrl = apiUrlFrom(
    {
      apiUrl: typeof values["api-url"] === "string" ? values["api-url"] : void 0
    },
    env,
    mcpUrl
  );
  return { mcpUrl, apiUrl };
}
function apiUrlFrom(values, env = process.env, mcpUrl) {
  if (values.apiUrl || env.KODY_API_URL) {
    return values.apiUrl || env.KODY_API_URL;
  }
  const paired = mcpUrl ? expectedPairedApiOrigin(mcpUrl) : null;
  return paired?.startsWith("https://") ? paired : defaultApiUrl;
}
var cliFlagOptions = {
  account: { type: "string" },
  desktop: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  json: { type: "boolean" },
  "mcp-url": { type: "string" },
  entity: { type: "string" },
  domain: { type: "string" },
  limit: { type: "string" },
  code: { type: "string" },
  file: { type: "string" },
  invoke: { type: "string" },
  params: { type: "string" },
  "params-file": { type: "string" },
  build: { type: "string" },
  "conversation-id": { type: "string" },
  "allow-private-network": { type: "boolean" },
  credential: { type: "string", multiple: true },
  token: { type: "string" },
  "api-url": { type: "string" },
  profile: { type: "string" },
  "token-env": { type: "string" },
  "token-file": { type: "string" },
  audience: { type: "string" },
  lifetime: { type: "string" },
  "idle-ttl-seconds": { type: "string" },
  "max-lifetime-seconds": { type: "string" },
  scopes: { type: "string" },
  project: { type: "boolean" },
  "no-browser": { type: "boolean" },
  device: { type: "boolean" },
  org: { type: "string" },
  name: { type: "string" },
  context: { type: "string" },
  mode: { type: "string" },
  "max-concurrent": { type: "string" },
  env: { type: "string", multiple: true },
  install: { type: "boolean" },
  "no-install": { type: "boolean" },
  "key-storage": { type: "string" },
  lines: { type: "string" },
  "max-age": { type: "string" },
  follow: { type: "boolean", short: "f" },
  unregister: { type: "boolean" },
  "no-unregister": { type: "boolean" },
  reason: { type: "string" },
  "cancel-runs": { type: "boolean" },
  remote: { type: "boolean" },
  fallback: { type: "string" },
  requires: { type: "string" },
  chain: { type: "string" },
  target: { type: "string" },
  "reset-storage": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "no-wait": { type: "boolean" },
  offline: { type: "boolean" },
  debug: { type: "boolean" },
  passthrough: { type: "string" },
  port: { type: "string" },
  host: { type: "string" },
  "expose-prod": { type: "boolean" },
  "app-base-path": { type: "string" },
  "no-live-reload": { type: "boolean" },
  "run-jobs": { type: "boolean" },
  "simulate-latency": { type: "boolean" },
  "latency-ms": { type: "string" },
  cold: { type: "boolean" },
  clock: { type: "string" },
  "cpu-limit-ms": { type: "string" },
  "ready-file": { type: "string" },
  out: { type: "string" },
  "no-attach": { type: "boolean" },
  method: { type: "string" },
  header: { type: "string", multiple: true },
  synthetic: { type: "boolean" },
  redirect: { type: "string" },
  interval: { type: "string" },
  "promo-code": { type: "string" },
  body: { type: "string" },
  clients: { type: "string" },
  yes: { type: "boolean", short: "y" },
  team: { type: "string" },
  user: { type: "string" },
  preset: { type: "string" },
  branch: { type: "string" },
  title: { type: "string" },
  description: { type: "string" },
  grant: { type: "string" },
  "allow-changes-despite-unmappable-credentials": { type: "boolean" },
  "disallow-changes-despite-unmappable-credentials": { type: "boolean" },
  secret: { type: "string", multiple: true },
  format: { type: "string" },
  reveal: { type: "boolean" }
};
var cliFlagNames = Object.keys(cliFlagOptions);
var cliWithChatOptions = { ...cliFlagOptions, ...chatFlagOptions };
function parseKnown(args) {
  const { tokens, values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    tokens: true,
    options: cliWithChatOptions
  });
  assertNoUnknownCliOptions(
    tokens,
    positionals[0] === "chat" ? Object.keys(cliWithChatOptions) : cliFlagNames
  );
  return { values, positionals };
}
function resolveCommand(argv) {
  const { positionals, values } = parseKnown(argv);
  if (values.help && positionals.length === 0) {
    return { command: "help", positionals, values };
  }
  if (values.version && positionals.length === 0) {
    return { command: "version", positionals, values };
  }
  const raw = positionals[0];
  if (!raw) return { command: "help", positionals, values };
  switch (raw) {
    case "login":
    case "logout":
    case "org":
    case "account":
    case "status":
    case "auth":
    case "git-credential":
    case "whoami":
    case "search":
    case "api":
    case "package":
    case "execute":
    case "dev":
    case "preview":
    case "app":
    case "chat":
    case "billing":
    case "install":
    case "skill":
    case "help":
    case "version":
    case "context":
    case "chain":
    case "daemon":
    case "connect":
    case "update":
    case "secret":
    case "run":
      return { command: raw, positionals: positionals.slice(1), values };
    default:
      throw new Error(
        `Unknown command "${raw}". Run \`kody --help\` for usage.`
      );
  }
}
function writeStdout(text) {
  process.stdout.write(text);
}
async function runCli(argv = process.argv.slice(2), io = {}) {
  configureDefaultAutoSelectFamilyAttemptTimeout();
  const write = io.stdout ?? writeStdout;
  const writeErr = io.stderr ?? ((text) => process.stderr.write(text));
  const head = argv[0];
  const underNodeTest = process.env.NODE_TEST === "1" || process.env.NODE_TEST === "true";
  const skipHelperRefresh = underNodeTest || process.env.KODY_SKIP_GIT_HELPER_REFRESH === "1" || head === "git-credential" || head === "version" || head === "--version" || head === "-v" || head === "help" || head === "--help" || head === "-h" || head === void 0;
  if (!skipHelperRefresh) {
    try {
      refreshGitCredentialHelperPinIfNeeded({
        mcpUrl: process.env.KODY_MCP_URL || void 0,
        apiUrl: process.env.KODY_API_URL || void 0
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `kody: could not update the git credential helper pin (${reason}). Run \`kody auth setup-git\` to retry, or set KODY_SKIP_GIT_HELPER_REFRESH=1 to skip this check.
`
      );
    }
  }
  const skipSkillRefresh = underNodeTest || process.env.KODY_SKIP_SKILL_REFRESH === "1" || head === "git-credential" || head === "skill" || head === "version" || head === "--version" || head === "-v" || head === "help" || head === "--help" || head === "-h" || head === void 0;
  if (!skipSkillRefresh) {
    void import("./skill-HS5U6SSW.js").then(({ scheduleDetachedSkillRefresh }) => {
      scheduleDetachedSkillRefresh({
        origin: process.env.KODY_MCP_URL ? new URL(process.env.KODY_MCP_URL).origin : void 0
      });
    }).catch(() => {
    });
  }
  const jsonFlag2 = argvIncludesJsonFlag(argv);
  resetActiveCliCredential();
  try {
    const parsed = resolveCommand(argv);
    const destination = resolveCliDestination(parsed.values);
    if (parsed.values.help && (parsed.command !== "help" || argv[0] === "help")) {
      const helpPath = parsed.command === "help" ? parsed.positionals.length > 0 ? parsed.positionals : ["help"] : [parsed.command, ...parsed.positionals];
      write(buildCommandHelp(helpPath) ?? buildUsage(destination));
      return 0;
    }
    if (typeof parsed.values.account === "string") {
      if (parsed.values.token || parsed.command === "account") {
        throw new Error(
          "Use `--account` to select a saved login without `--token`."
        );
      }
      const key = credentialAccountKey(
        destination.mcpUrl,
        destination.apiUrl,
        parsed.values.account
      );
      return await withCredentialAccount(
        key,
        () => dispatch(parsed, destination, write, writeErr, io.isTTY, io.stdin)
      );
    }
    if (parsed.values.account !== void 0)
      throw new Error("Expected an account selector after `--account`.");
    return await dispatch(
      parsed,
      destination,
      write,
      writeErr,
      io.isTTY,
      io.stdin
    );
  } catch (error) {
    const redacted = redactError(error);
    if (jsonFlag2) {
      write(`${JSON.stringify(formatCliErrorJson(redacted))}
`);
    }
    writeErr(`${redacted.message}
`);
    return 1;
  }
}
function argvIncludesJsonFlag(argv) {
  return argv.includes("--json");
}
function formatCliErrorJson(error) {
  const body = {
    error: true,
    message: error.message
  };
  const record = error;
  if (record.sent === false || record.sent === "unknown") {
    body.sent = record.sent;
  }
  if (typeof record.status === "number") {
    body.status = record.status;
  }
  if (typeof record.code === "string") {
    body.code = record.code;
  }
  if (typeof record.runId === "string") body.runId = record.runId;
  if (typeof record.idempotencyKey === "string") {
    body.idempotencyKey = record.idempotencyKey;
  }
  return { ...body, ...rateLimitOf(error) };
}
async function dispatch(parsed, destination, write, writeErr, stdoutIsTTY, stdin) {
  const { mcpUrl } = destination;
  const json = parsed.values.json === true;
  if (parsed.values["allow-private-network"] === true) {
    const executeAllowsPrivateNetwork = parsed.command === "execute" && !requestsRemoteExecute(parsed.values);
    if (parsed.command !== "dev" && !executeAllowsPrivateNetwork) {
      throw new Error(
        "--allow-private-network can only be used with local execute or kody dev."
      );
    }
  }
  if (parsed.values["reset-storage"] === true && parsed.command !== "dev" && parsed.command !== "execute" && parsed.command !== "search" && parsed.command !== "preview") {
    throw new Error(
      "`--reset-storage` is only used on preview update or with --target mock on execute, search, or dev."
    );
  }
  if (parsed.values.offline === true && (parsed.command !== "dev" || parsed.positionals[0] !== "check")) {
    throw new Error(
      "`--offline` is only used with `kody dev check` (skips the server publish checks)."
    );
  }
  if (parsed.values.debug === true && (parsed.command !== "dev" || parsed.positionals[0] !== "check")) {
    throw new Error(
      "`--debug` is only used with `kody dev check` (prints the HTTP status, server error code and request id of the publish checks call)."
    );
  }
  if (parsed.values["dry-run"] === true && !(parsed.command === "package" && parsed.positionals[0] === "publish") && parsed.command !== "dev" && parsed.command !== "preview") {
    throw new Error(
      "`--dry-run` is only used with dev or preview dispatch (shows the plan without invoking)."
    );
  }
  if (parsed.values.desktop && parsed.command !== "login")
    throw new Error("`--desktop` is only used with `kody login`.");
  if (parsed.values["no-wait"] === true && parsed.command !== "preview" && (parsed.command !== "dev" || parsed.positionals[0] !== "job")) {
    throw new Error(
      "`--no-wait` is only used with `kody dev job` or preview dispatch."
    );
  }
  if (typeof parsed.values.passthrough === "string" && parsed.command !== "dev" && parsed.command !== "execute") {
    throw new Error(
      "`--passthrough` is only used with `execute --target mock` or `kody dev` when `.kody/mocks.ts` is active."
    );
  }
  const orgFlag2 = typeof parsed.values.org === "string" ? parsed.values.org : void 0;
  if (orgFlag2 !== void 0 && !orgScopedCommands.has(parsed.command)) {
    throw new Error(
      `\`--org\` is not used with \`kody ${parsed.command}\`. Use it with login, logout, whoami, search, api, package, execute, dev, preview, app, chat, billing, auth, secret, or run.`
    );
  }
  if (parsed.command === "version") {
    write(`${readPackageVersion()}
`);
    return 0;
  }
  const orgFlagOnly = orgFlag2 !== void 0 ? orgSlugFromFlag(orgFlag2) : void 0;
  const orgFromFlagOrEnv = resolveOrgSlug({ flag: orgFlag2 });
  const earlyApiUrl = destination.apiUrl;
  if (parsed.command === "account" && parsed.positionals[0] !== "add") {
    const [action, selector, ...rest] = parsed.positionals;
    if (action === "list" && selector === void 0) {
      const accounts = listStoredAccounts(mcpUrl, void 0, void 0, {
        apiUrl: earlyApiUrl
      });
      write(
        json ? `${JSON.stringify(accounts)}
` : accounts.length ? `${accounts.map(({ key, username, active }) => `${active ? "* " : "  "}${username ?? key}`).join("\n")}
` : "No saved accounts. Run `kody login`.\n"
      );
      return 0;
    }
    if (action === "use" && selector && rest.length === 0) {
      const key = credentialAccountKey(mcpUrl, earlyApiUrl, selector);
      setActiveCredentialAccount(mcpUrl, earlyApiUrl, key);
      write("Switched active Kody account.\n");
      return 0;
    }
    throw new Error("Usage: kody account list | use <account> | add");
  }
  const org = orgFromFlagOrEnv ?? (commandUsesStoredActiveOrg({
    command: parsed.command,
    positionals: parsed.positionals,
    apiUrl: earlyApiUrl,
    ...parsed.values.remote === true ? { remote: true } : {},
    ...typeof parsed.values.context === "string" ? { context: parsed.values.context } : {}
  }) ? resolveOrgSlug({
    activeOrg: loadCredentialStore(mcpUrl, void 0, void 0, {
      apiUrl: earlyApiUrl
    })?.activeOrg
  }) : void 0);
  switch (parsed.command) {
    case "help":
      write(
        (parsed.positionals.length > 0 ? buildCommandHelp(parsed.positionals) : null) ?? buildUsage({ mcpUrl, apiUrl: earlyApiUrl })
      );
      return 0;
    case "context":
    case "chain":
    case "daemon":
    case "connect":
    case "update": {
      const apiUrl = earlyApiUrl;
      const { runExecutionContextCommand } = await import("./commands-UYNQLVT3.js");
      return await runExecutionContextCommand({
        command: parsed.command,
        positionals: parsed.positionals,
        values: {
          ...typeof parsed.values.name === "string" ? { name: parsed.values.name } : {},
          ...typeof parsed.values.context === "string" ? { context: parsed.values.context } : {},
          ...typeof parsed.values.mode === "string" ? { mode: parsed.values.mode } : {},
          ...parsed.values["max-concurrent"] !== void 0 ? { maxConcurrent: String(parsed.values["max-concurrent"]) } : {},
          ...Array.isArray(parsed.values.env) ? { env: parsed.values.env.map(String) } : {},
          ...parsed.values.yes === true ? { yes: true } : {},
          ...parsed.values["no-install"] === true ? { install: false } : parsed.values.install === true ? { install: true } : {},
          ...typeof parsed.values["key-storage"] === "string" ? { keyStorage: parsed.values["key-storage"] } : {},
          ...typeof parsed.values.lines === "string" ? { lines: parsed.values.lines } : {},
          ...typeof parsed.values["max-age"] === "string" ? { maxAge: parsed.values["max-age"] } : {},
          ...parsed.values.follow === true ? { follow: true } : {},
          ...typeof parsed.values.reason === "string" ? { reason: parsed.values.reason } : {},
          ...parsed.values["cancel-runs"] === true ? { cancelRuns: true } : {},
          ...parsed.values.remote === true ? { remote: true } : {},
          ...typeof parsed.values.file === "string" ? { file: parsed.values.file } : {},
          ...parsed.values["no-unregister"] === true ? { unregister: false } : parsed.values.unregister === true ? { unregister: true } : {},
          json
        },
        apiUrl,
        ...org ? { org } : {},
        registrationToken: async () => {
          const target = { apiUrl, mcpUrl, ...org ? { org } : {} };
          const tokenValues = tokenFlagValues(parsed.values);
          const credential = resolveCliCredential({ ...target, tokenValues });
          if (credential?.token) return { token: credential.token };
          const account = () => credentialAccountKey(mcpUrl, apiUrl);
          const credentialAccount = credential?.login ? withOwningCredentialAccount(credential.login, account) : account();
          const token = await withCredentialAccount(
            credentialAccount,
            () => accessTokenForOpenApi({ ...target, tokenValues: {} })
          );
          return { token, credentialAccount };
        },
        runnerLoginToken: async (context, readOperator) => {
          const target = {
            apiUrl,
            mcpUrl,
            ...context.orgSlug ? { org: context.orgSlug } : {}
          };
          if (context.credentialAccount)
            return runnerLoginToken({
              ...target,
              account: context.credentialAccount
            });
          if (tokenFlagValues(parsed.values).token?.trim()) return void 0;
          const operator = await readOperator();
          if (!operator) return void 0;
          const account = credentialAccountForPerson(mcpUrl, apiUrl, operator);
          if (account) return runnerLoginToken({ ...target, account });
          if (listStoredAccounts(mcpUrl, void 0, void 0, target).some(
            (row) => row.key === legacyCredentialAccount
          )) {
            try {
              return await verifiedLegacyRunnerLogin(target, operator);
            } catch {
              return void 0;
            }
          }
        },
        token: () => accessTokenForOpenApi({
          tokenValues: tokenFlagValues(parsed.values),
          apiUrl,
          mcpUrl,
          ...org ? { org } : {}
        }),
        clientVersion: readPackageVersion(),
        write
      });
    }
    case "account":
    case "login": {
      const { login, loginWithDevice } = await import("./auth-7WPISLCY.js");
      const addAccount = parsed.command === "account";
      if (addAccount && (parsed.positionals.length !== 1 || parsed.values.device || parsed.values.desktop)) {
        throw new Error("Usage: kody account add [--org <slug>] [--no-browser]");
      }
      if (parsed.values.desktop && (parsed.values["no-browser"] || parsed.values.device))
        throw new Error(
          "`--desktop` cannot be combined with `--no-browser` or `--device`."
        );
      const openBrowser = parsed.values["no-browser"] !== true;
      const lifetimeOption = typeof parsed.values.lifetime === "string" ? {
        lifetime: parsed.values.lifetime === "short" ? "short" : "long"
      } : {};
      const loginApiUrl = destination.apiUrl;
      if (parsed.values.device === true) {
        const result2 = await loginWithDevice({
          mcpUrl,
          apiUrl: loginApiUrl,
          ...lifetimeOption,
          ...orgFlagOnly ? { org: orgFlagOnly } : {},
          onDeviceCode: (prompt) => write(formatDeviceLoginNotice(prompt))
        });
        write(formatLoginSuccess(result2));
        write(supersedeStoredApiTokenAfterLogin(loginApiUrl));
        return 0;
      }
      const headlessReason = openBrowser ? detectHeadlessLoginReason() : null;
      if (headlessReason) write(formatDeviceLoginSuggestion(headlessReason));
      const result = await login({
        mcpUrl,
        apiUrl: loginApiUrl,
        ...lifetimeOption,
        ...orgFlagOnly ? { org: orgFlagOnly } : {},
        openBrowser,
        addAccount,
        ...parsed.values.desktop ? {
          openUrlFn: (url) => import("./desktop-auth-HKGJGBZZ.js").then(
            ({ openDesktopApproval }) => openDesktopApproval(url)
          )
        } : {},
        onAuthorizationUrl: (url) => {
          write(formatLoginUrlNotice({ url, openBrowser }));
        },
        onBrowserOpenResult: ({ opened }) => {
          if (!opened) write(loginBrowserOpenFailedNotice);
        }
      });
      write(formatLoginSuccess(result));
      write(supersedeStoredApiTokenAfterLogin(loginApiUrl));
      return 0;
    }
    case "logout": {
      const apiUrl = destination.apiUrl;
      const oauth = deleteCredentials(mcpUrl, void 0, void 0, {
        ...orgFlagOnly ? { org: orgFlagOnly } : {},
        apiUrl
      });
      const clearApiToken = !hasCredentialAccountSelection() && (!orgFlagOnly || oauth.remaining === 0);
      const apiToken = clearApiToken ? deleteStoredApiToken(apiUrl) : { deleted: false };
      (await import("./package-graph-cache-3VQLGPFB.js")).clearPackageGraphCache();
      if (!oauth.deleted && !apiToken.deleted) {
        write(
          orgFlagOnly ? `No stored login for org "${orgFlagOnly}".
` : "No stored credentials.\n"
        );
        return 0;
      }
      const parts = [];
      if (oauth.deleted) {
        parts.push(
          orgFlagOnly ? `Logged out of org ${orgFlagOnly}.` : "Logged out of the active org (kody login)."
        );
      }
      if (apiToken.deleted) parts.push("Cleared stored bootstrap/API token.");
      write(`${parts.join(" ")}
`);
      return 0;
    }
    case "org": {
      const {
        chooseOrgInteractively,
        formatOrgListHuman,
        formatOrgListJson,
        useOrg
      } = await import("./org-3DEJUGV3.js");
      const { listStoredOrgs: listStoredOrgs2 } = await import("./store-FSPN3GQD.js");
      const apiUrl = earlyApiUrl;
      const action = parsed.positionals[0];
      if (action === "list") {
        const orgs = listStoredOrgs2(mcpUrl, void 0, void 0, { apiUrl });
        write(json ? formatOrgListJson(orgs) : formatOrgListHuman(orgs));
        return orgs.length === 0 ? 1 : 0;
      }
      if (action === "use") {
        const slugArg = parsed.positionals[1];
        if (slugArg) {
          const next2 = useOrg(slugArg, mcpUrl, void 0, void 0, {
            apiUrl
          });
          write(`Active org is now ${next2.activeOrg}.
`);
          return 0;
        }
        const orgs = listStoredOrgs2(mcpUrl, void 0, void 0, { apiUrl });
        const chosen = await chooseOrgInteractively({ orgs });
        const next = useOrg(chosen, mcpUrl, void 0, void 0, { apiUrl });
        write(`Active org is now ${next.activeOrg}.
`);
        return 0;
      }
      throw new Error(
        "Usage: kody org list [--json] [--api-url <url>] | kody org use [<slug>] [--api-url <url>]"
      );
    }
    case "status": {
      const apiUrl = destination.apiUrl;
      const inUse = resolveCliCredential({ mcpUrl, apiUrl });
      const credentials = loadCredentials(mcpUrl, void 0, void 0, {
        apiUrl
      });
      const orgs = listStoredOrgs(mcpUrl, void 0, void 0, { apiUrl });
      const storedApi = loadStoredApiToken(apiUrl);
      if (!credentials && orgs.length === 0 && !storedApi) {
        write("Not logged in.\n");
        return 1;
      }
      const lines = [];
      if (credentials || orgs.length > 0) {
        const { isAccessTokenExpired } = await import("./auth-7WPISLCY.js");
        const expired = credentials ? isAccessTokenExpired(credentials) : false;
        const expires = credentials?.expiresAt ? `${new Date(credentials.expiresAt).toISOString()}${expired ? credentials.refreshToken ? " (expired; refreshes on next use)" : " (expired; no refresh token, run `kody login` if `kody whoami` fails)" : ""}` : "unknown";
        lines.push(
          `mcp: ${credentials?.mcpUrl ?? mcpUrl}`,
          `logged in: yes`,
          `active org: ${credentials?.org ?? orgs.find((row) => row.active)?.slug ?? "(pending)"}`,
          `orgs: ${orgs.map((row) => row.active ? `${row.slug}*` : row.slug).join(", ") || "(pending)"}`,
          `access token expires: ${expires}`,
          `refresh token: ${credentials?.refreshToken ? "yes" : "no"}`,
          `scope: ${credentials?.scope ?? "unknown"}`
        );
      } else {
        lines.push(`mcp: ${mcpUrl}`, `logged in: no`);
      }
      if (storedApi) {
        const scopes = storedApi.scopes?.join(", ") || "(unknown)";
        lines.push(
          `api: ${storedApi.apiUrl}`,
          `stored API token: yes (${storedApi.tokenId})`,
          `API token scopes: ${scopes}`,
          `API token expires: ${storedApi.expiresAt ?? "unknown"} (saved at mint; idle tokens slide on use, \`kody whoami\` shows the live deadline)`,
          `API token via: ${storedApi.createdVia ?? "unknown"}`
        );
      } else {
        lines.push(`api: ${apiUrl}`, `stored API token: no`);
      }
      if (inUse) {
        lines.push(
          `credential in use (every command): ${describeCliCredential(inUse)}`
        );
      }
      lines.push("");
      write(lines.join("\n"));
      return 0;
    }
    case "auth": {
      const action = parsed.positionals[0];
      if (action === "setup-git") {
        return runAuthSetupGit({
          values: parsed.values,
          mcpUrl,
          apiUrl: destination.apiUrl,
          write,
          ...org ? { org } : {}
        });
      }
      if (action === "oidc") {
        return runAuthOidc({
          values: parsed.values,
          mcpUrl,
          apiUrl: destination.apiUrl,
          write,
          ...org ? { org } : {}
        });
      }
      if (action === "remove-git") {
        return runAuthRemoveGit({
          values: parsed.values,
          mcpUrl,
          apiUrl: destination.apiUrl,
          write
        });
      }
      if (action !== "bootstrap") {
        throw new Error(
          "Usage: kody auth bootstrap (\u2026) | kody auth oidc --org <slug> --profile <name> [\u2026] | kody auth setup-git [\u2026] | kody auth remove-git [--api-url <url>] [--mcp-url <url>]"
        );
      }
      const code = typeof parsed.values.code === "string" ? parsed.values.code.trim() : "";
      const scopes = parseCliScopesFlag(
        typeof parsed.values.scopes === "string" ? parsed.values.scopes : void 0
      );
      if (!code && !scopes) {
        throw new Error(
          "Provide --code <kody_bc_\u2026> from cliCredentialBootstrap (MCP api tool), or --scopes <list> to mint one with the current kody login session or API token."
        );
      }
      const lifetimeGiven = typeof parsed.values.lifetime === "string" || typeof parsed.values["idle-ttl-seconds"] === "string" || typeof parsed.values["max-lifetime-seconds"] === "string";
      const lifetime = resolveCliTokenLifetime({
        lifetime: typeof parsed.values.lifetime === "string" ? parsed.values.lifetime : lifetimeGiven ? void 0 : "long",
        idleTtlSeconds: parseCliLifetimeSecondsFlag(
          typeof parsed.values["idle-ttl-seconds"] === "string" ? parsed.values["idle-ttl-seconds"] : void 0,
          "--idle-ttl-seconds"
        ),
        maxLifetimeSeconds: parseCliLifetimeSecondsFlag(
          typeof parsed.values["max-lifetime-seconds"] === "string" ? parsed.values["max-lifetime-seconds"] : void 0,
          "--max-lifetime-seconds"
        )
      });
      const apiUrl = destination.apiUrl;
      if (code && scopes) {
        throw new Error(
          `--scopes cannot change a bootstrap code: its scopes are fixed when it is minted. From Kody MCP, call \`${cliBootstrapMintCall(scopes, bootstrapMintLifetimeFields(lifetime))}\` and redeem the new code, or drop --code to mint with the current kody login session or API token.`
        );
      }
      const result = scopes ? await authBootstrapWithScopes({
        scopes,
        lifetime,
        apiUrl,
        mcpUrl,
        mint: bootstrapMinter({
          scopes,
          lifetime,
          mcpUrl,
          apiUrl,
          tokenValues: tokenFlagValues(parsed.values),
          ...org ? { org } : {}
        }),
        ...org ? { org } : {}
      }) : await authBootstrap({
        code,
        apiUrl,
        mcpUrl,
        ...!lifetimeGiven ? {} : lifetime.kind === "alias" ? { lifetime: lifetime.lifetime } : {
          idleTtlSeconds: lifetime.idleTtlSeconds,
          maxLifetimeSeconds: lifetime.maxLifetimeSeconds
        }
      });
      const storedScopes = result.stored.scopes?.join(", ") || "(none)";
      write(
        [
          `Saved as the CLI credential for ${result.stored.apiUrl} (isolated per API host). Every command targeting this API, including git, uses it.`,
          `api: ${result.stored.apiUrl}`,
          `token id: ${result.stored.tokenId}`,
          `scopes: ${storedScopes}`,
          `expires: ${result.stored.expiresAt ?? "unknown"}`,
          result.backendKind === "file" && result.backendPath ? `OS keychain was unavailable; token saved at ${result.backendPath} (mode 0600).` : "Token stored in the OS keychain.",
          ""
        ].join("\n")
      );
      return 0;
    }
    case "git-credential": {
      const {
        handleGitCredential,
        parseGitCredentialAction,
        parseGitCredentialInput,
        readGitCredentialStdin
      } = await import("./git-credential-E37PG2P2.js");
      const action = parseGitCredentialAction(parsed.positionals);
      const raw = await readGitCredentialStdin(stdin ?? process.stdin);
      const output = await handleGitCredential({
        action,
        request: parseGitCredentialInput(raw),
        apiUrl: destination.apiUrl,
        mcpUrl
      });
      if (output) write(output);
      return 0;
    }
    case "whoami": {
      const { resolveTarget } = await import("./target-MXUSXDDD.js");
      const target = resolveTarget({
        command: "whoami",
        flag: typeof parsed.values.target === "string" ? parsed.values.target : void 0
      });
      const tokenValues = tokenFlagValues(parsed.values);
      let apiUrl = destination.apiUrl;
      if (target === "mock") {
        const { ensureMockTarget } = await import("./mock-server-HD4JNS5D.js");
        const mock = await ensureMockTarget({
          resetStorage: parsed.values["reset-storage"] === true,
          onStatus: (message) => writeErr(`${message}
`),
          ...org ? { orgSlug: org } : {}
        });
        try {
          const me = await fetch(
            `${mock.apiUrl}/v1/me${org ? `?org=${encodeURIComponent(org)}` : ""}`,
            {
              headers: {
                authorization: `Bearer ${mock.token}`,
                ...cliApiHeaders()
              },
              redirect: "error"
            }
          );
          const body = await me.json();
          if (json) {
            write(`${JSON.stringify({ target: "mock", ...body }, null, 2)}
`);
          } else {
            const userId = typeof body.user_id === "string" ? body.user_id : "user_mock";
            const username = typeof body.username === "string" ? body.username : "mock-user";
            const orgBody = body.org && typeof body.org === "object" ? body.org : {};
            write(
              [
                `target: mock`,
                `api: ${mock.apiUrl}`,
                `user: ${username} (${userId})`,
                `org: ${orgBody.slug ?? org ?? "mock-org"}`,
                ""
              ].join("\n")
            );
          }
          return me.ok ? 0 : 1;
        } finally {
          if (mock.started) await mock.server.close();
        }
      }
      const { runWhoami } = await import("./whoami-77OTGNGM.js");
      return await runWhoami({
        tokenValues,
        mcpUrl,
        apiUrl,
        json,
        write,
        ...org ? { org } : {}
      });
    }
    case "search": {
      const { resolveTarget } = await import("./target-MXUSXDDD.js");
      const target = resolveTarget({
        command: "search",
        flag: typeof parsed.values.target === "string" ? parsed.values.target : void 0
      });
      const query = parsed.positionals.join(" ").trim();
      const tokenValues = tokenFlagValues(parsed.values);
      let apiUrl = destination.apiUrl;
      let closeMock;
      try {
        if (target === "mock") {
          const { ensureMockTarget } = await import("./mock-server-HD4JNS5D.js");
          const mock = await ensureMockTarget({
            resetStorage: parsed.values["reset-storage"] === true,
            onStatus: (message) => writeErr(`${message}
`)
          });
          apiUrl = mock.apiUrl;
          closeMock = mock.started ? () => mock.server.close() : void 0;
          const { searchWithApiToken: searchWithApiToken2 } = await import("./open-api-client-JW3KSNKO.js");
          const result2 = await searchWithApiToken2({
            token: mock.token,
            apiUrl,
            query: query || void 0,
            entity: typeof parsed.values.entity === "string" ? parsed.values.entity : void 0,
            domain: typeof parsed.values.domain === "string" ? parsed.values.domain : void 0,
            limit: typeof parsed.values.limit === "string" ? Number(parsed.values.limit) : void 0
          });
          write(formatToolResult(result2, json));
          return result2.isError ? 1 : 0;
        }
        const searchCredential = resolveCliCredential({
          tokenValues,
          mcpUrl,
          apiUrl,
          purpose: "session",
          ...org ? { org } : {}
        });
        if (searchCredential?.token) {
          const { searchWithApiToken: searchWithApiToken2 } = await import("./open-api-client-JW3KSNKO.js");
          const result2 = await searchWithApiToken2({
            token: searchCredential.token,
            apiUrl,
            ...org ? { org } : {},
            query: query || void 0,
            entity: typeof parsed.values.entity === "string" ? parsed.values.entity : void 0,
            domain: typeof parsed.values.domain === "string" ? parsed.values.domain : void 0,
            limit: typeof parsed.values.limit === "string" ? Number(parsed.values.limit) : void 0
          });
          write(formatToolResult(result2, json));
          return result2.isError ? 1 : 0;
        }
        const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
        const credentials = await ensureOpenApiCredentials({
          mcpUrl,
          org,
          apiUrl
        });
        noteActiveLoginCredential({ login: credentials, purpose: "session" });
        const { searchWithApiToken } = await import("./open-api-client-JW3KSNKO.js");
        const result = await searchWithApiToken({
          token: credentials.accessToken,
          apiUrl,
          ...org ? { org } : {},
          query: query || void 0,
          entity: typeof parsed.values.entity === "string" ? parsed.values.entity : void 0,
          domain: typeof parsed.values.domain === "string" ? parsed.values.domain : void 0,
          limit: typeof parsed.values.limit === "string" ? Number(parsed.values.limit) : void 0
        });
        write(formatToolResult(result, json));
        return result.isError ? 1 : 0;
      } finally {
        await closeMock?.();
      }
    }
    case "execute": {
      const { resolveTarget } = await import("./target-MXUSXDDD.js");
      const target = resolveTarget({
        command: "execute",
        flag: typeof parsed.values.target === "string" ? parsed.values.target : void 0
      });
      const local = !requestsRemoteExecute(parsed.values);
      if (target === "mock" && !local) {
        throw new Error(
          "The mock target only supports local execute. Omit --remote, --context, --chain, --fallback, and --requires."
        );
      }
      const executeRouting = local ? void 0 : (await import("./remote-execute-SCWSAR5E.js")).executeRoutingFromFlags(
        parsed.values
      );
      const invoke = typeof parsed.values.invoke === "string" ? parsed.values.invoke : void 0;
      const hasCodeFlag = typeof parsed.values.code === "string";
      const hasFileFlag = typeof parsed.values.file === "string";
      const positionalModule = parsed.positionals.join("\n").trim();
      const tokenValues = tokenFlagValues(parsed.values);
      const localPackageInvoke = local && invoke !== void 0 ? await tryResolveLocalPackageInvoke(invoke) : null;
      let publishedInvokeCode;
      if (local && invoke !== void 0 && !localPackageInvoke) {
        try {
          publishedInvokeCode = resolveExecuteInvokeCode(invoke);
        } catch {
          throw new Error(
            `--invoke ${JSON.stringify(invoke)} is neither a local package export nor a published package specifier. From a package directory, pass an export key from package.json#exports (e.g. \`--invoke ./greet\`). To call a published export locally, use \`--invoke kody:@scope/pkg/export\` (or \`@scope/pkg#export\`) without a \`--code "import \u2026"\` wrapper. Or pass --code / --file / a module string.`
          );
        }
      }
      if (executeSourcesConflict({
        invoke,
        hasCodeFlag,
        hasFileFlag,
        positionalModule
      })) {
        throw new Error(
          "--invoke cannot be combined with --code, --file, or a module string."
        );
      }
      if (local) {
        assertNodeEngine(
          localExecuteNodeEngine,
          void 0,
          target !== "mock" ? { alternative: remoteExecuteHint } : {}
        );
      }
      const positionalFile = !hasCodeFlag && !hasFileFlag && invoke === void 0 ? positionalModuleFile(positionalModule) : void 0;
      const fileArg = hasFileFlag ? parsed.values.file : positionalFile;
      if (!hasCodeFlag && invoke === void 0 && fileArg === "-" && paramsReadStdin(parsed.values)) {
        throw new Error(
          "stdin carries one input per run: pipe the module with --file - and pass params with --params <json> or --params-file <path>, or pipe the params and pass the module with --file <path>."
        );
      }
      const modulePath = localPackageInvoke?.modulePath ?? (!hasCodeFlag && fileArg !== void 0 && fileArg !== "-" ? fileArg : void 0);
      const code = publishedInvokeCode !== void 0 ? publishedInvokeCode : invoke !== void 0 && !localPackageInvoke ? void 0 : hasCodeFlag ? parsed.values.code : modulePath !== void 0 && !localPackageInvoke ? await readFile2(modulePath, "utf8") : localPackageInvoke ? await readFile2(localPackageInvoke.modulePath, "utf8") : fileArg === "-" ? await readStdin() : positionalModule || void 0;
      const credentials = parseCredentialFlags(
        Array.isArray(parsed.values.credential) ? parsed.values.credential.filter(
          (value) => typeof value === "string"
        ) : typeof parsed.values.credential === "string" ? [parsed.values.credential] : void 0
      );
      const params = await readParamsFlags(parsed.values);
      const args = buildExecuteToolArgs({
        // Already minted into `code` for local runs.
        invoke: localPackageInvoke || publishedInvokeCode !== void 0 ? void 0 : invoke,
        code: typeof code === "string" ? code : void 0,
        params,
        conversationId: typeof parsed.values["conversation-id"] === "string" ? parsed.values["conversation-id"] : void 0,
        credentials
      });
      const prodApiUrl = destination.apiUrl;
      const production = target !== "mock" && prodApiUrl === defaultApiUrl;
      const finishExecute = async (result) => {
        if (production && result.isError) await annotateExecuteFailure(result);
        write(formatToolResult(result, json));
        return result.isError ? 1 : 0;
      };
      let apiUrl = prodApiUrl;
      const { parsePassthroughHosts } = await import("./mock-fetch-gateway-ZJHALC4Z.js");
      const passthroughHosts = parsePassthroughHosts(
        typeof parsed.values.passthrough === "string" ? parsed.values.passthrough : void 0
      );
      if (passthroughHosts.length > 0 && target !== "mock") {
        writeErr(
          "note: `--passthrough` is ignored on `--target prod` (outbound fetch mocking is mock-only).\n"
        );
      }
      let closeMock;
      let mockToken;
      let mockDepResolve;
      let localPackageRun = localPackageInvoke;
      if (!localPackageRun && local && modulePath !== void 0 && credentials === void 0) {
        try {
          const { loadPackageManifest } = await import("./package-manifest-M54N2YEG.js");
          const manifest = await loadPackageManifest(process.cwd());
          localPackageRun = {
            modulePath,
            kodyId: manifest.kodyId,
            packageRoot: manifest.root
          };
        } catch {
          localPackageRun = null;
        }
      }
      try {
        if (local && target === "mock" && modulePath !== void 0) {
          const { findLocalPackageExport, executeLocalPackageExport } = await import("./execute-local-package-64VKKHAL.js");
          const localExport = await findLocalPackageExport({
            modulePath,
            ...localPackageInvoke && invoke ? { exportKey: invoke } : {}
          });
          if (localExport) {
            const result2 = await executeLocalPackageExport({
              export: localExport,
              resetStorage: parsed.values["reset-storage"] === true,
              params: args.params,
              conversationId: args.conversationId,
              credentials,
              passthroughHosts,
              allowPrivateNetwork: parsed.values["allow-private-network"] === true,
              onStatus: (message) => writeErr(`${message}
`)
            });
            return await finishExecute(result2);
          }
        }
        if (target === "mock") {
          const { ensureMockTarget } = await import("./mock-server-HD4JNS5D.js");
          const mock = await ensureMockTarget({
            resetStorage: parsed.values["reset-storage"] === true,
            onStatus: (message) => writeErr(`${message}
`),
            packageId: localPackageRun ? `local:${localPackageRun.kodyId}` : void 0,
            allowPackageStorage: false,
            ...org ? { orgSlug: org } : {}
          });
          apiUrl = mock.apiUrl;
          mockToken = mock.token;
          closeMock = mock.started ? () => mock.server.close() : void 0;
          const { tryResolveMockDepResolve } = await import("./mock-dep-resolve-X7MCKQNM.js");
          mockDepResolve = await tryResolveMockDepResolve({
            tokenValues,
            apiUrl: prodApiUrl,
            mcpUrl,
            ...org ? { org } : {}
          });
        }
        const reportLocalRun = async (token, run) => withLocalRanOn(
          target === "mock" ? await run() : await (await import("./local-execute-run-record-HUG2TUWF.js")).withLocalExecuteRunRecord(
            {
              apiUrl,
              token,
              ...org ? { org } : {},
              ...typeof args.conversationId === "string" ? { conversationId: args.conversationId } : {},
              onWarning: (message) => writeErr(`${message}
`)
            },
            run
          )
        );
        if (localPackageRun) {
          const packageRun = localPackageRun;
          const { buildLocalPackageContext, runLocalPackageModule } = await import("./local-package-run-WPVF3NHK.js");
          const packageToken = mockToken ?? await resolveLocalExecuteBearer({
            tokenValues,
            mcpUrl,
            apiUrl,
            purpose: "execute local package export",
            ...org ? { org } : {}
          });
          const result2 = await reportLocalRun(
            packageToken,
            async () => await runLocalPackageModule({
              modulePath: packageRun.modulePath,
              params: args.params,
              token: packageToken,
              apiUrl,
              target,
              packageContext: buildLocalPackageContext({
                kodyId: packageRun.kodyId,
                hostedUrl: "http://127.0.0.1:0"
              }),
              packageRoot: packageRun.packageRoot,
              ...org ? { org } : {},
              ...mockDepResolve ? { depResolve: mockDepResolve } : {},
              ...passthroughHosts.length > 0 && target === "mock" ? { passthroughHosts } : {},
              allowPrivateNetwork: parsed.values["allow-private-network"] === true,
              onStatus: (message) => writeErr(`${message}
`)
            })
          );
          return await finishExecute(result2);
        }
        const cloudCredential = local ? null : resolveCliCredential({
          tokenValues,
          mcpUrl,
          apiUrl,
          purpose: "session",
          ...org ? { org } : {}
        });
        const cloudToken = cloudCredential?.token ?? null;
        let packageRootForMocks;
        if (target === "mock") {
          try {
            const { loadPackageManifest } = await import("./package-manifest-M54N2YEG.js");
            packageRootForMocks = (await loadPackageManifest(process.cwd())).root;
          } catch {
            packageRootForMocks = void 0;
          }
        }
        const localToken = local ? mockToken ?? await resolveLocalExecuteBearer({
          tokenValues,
          mcpUrl,
          apiUrl,
          ...org ? { org } : {}
        }) : null;
        const runLocal = async () => {
          const packageGraphCache = target === "mock" ? null : (await import("./package-graph-cache-3VQLGPFB.js")).createPackageGraphCache();
          return await (await import("./local-execute-MQ73AOUT.js")).runLocalExecute({
            code: args.code,
            ...modulePath !== void 0 ? { modulePath } : {},
            params: args.params,
            conversationId: args.conversationId,
            ...credentials !== void 0 ? { credentials } : {},
            token: localToken,
            apiUrl,
            target,
            ...org ? { org } : {},
            ...packageGraphCache ? {
              packageGraphCache: (imports) => packageGraphCache.slot({
                apiUrl,
                requester: org ?? "",
                imports
              })
            } : {},
            ...mockDepResolve ? { depResolve: mockDepResolve } : {},
            ...packageRootForMocks ? { packageRoot: packageRootForMocks } : {},
            ...passthroughHosts.length > 0 ? { passthroughHosts } : {},
            allowPrivateNetwork: parsed.values["allow-private-network"] === true,
            onStatus: (message) => writeErr(`${message}
`)
          });
        };
        const result = local ? await reportLocalRun(localToken, runLocal) : cloudToken ? await (await import("./remote-execute-SCWSAR5E.js")).runRemoteExecuteWithToken({
          code: typeof args.code === "string" ? args.code : void 0,
          params: args.params,
          conversationId: args.conversationId,
          ...credentials !== void 0 ? { credentials } : {},
          ...executeRouting ? { routing: executeRouting } : {},
          token: cloudToken,
          apiUrl,
          ...org ? { org } : {}
        }) : await (async () => {
          const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
          const session = await ensureOpenApiCredentials({
            mcpUrl,
            org,
            apiUrl
          });
          noteActiveLoginCredential({
            login: session,
            purpose: "session"
          });
          return (await import("./remote-execute-SCWSAR5E.js")).runRemoteExecuteWithToken({
            code: typeof args.code === "string" ? args.code : void 0,
            params: args.params,
            conversationId: args.conversationId,
            ...credentials !== void 0 ? { credentials } : {},
            ...executeRouting ? { routing: executeRouting } : {},
            token: session.accessToken,
            apiUrl,
            ...org ? { org } : {}
          });
        })();
        return await finishExecute(result);
      } catch (error) {
        if (production && error instanceof Error) {
          error.message = await withIncidentNote(error.message);
        }
        if (local) {
          const { LocalPackageGraphError, packageGraphErrorToolResult } = await import("./local-package-graph-METI2IDM.js");
          if (error instanceof LocalPackageGraphError) {
            const message = target !== "mock" && error.sent !== void 0 ? `${error.message} ${remoteExecuteHint}` : error.message;
            if (json) {
              const redacted = redactError(new Error(message)).message;
              const result = packageGraphErrorToolResult(error);
              result.content = [{ type: "text", text: redacted }];
              result.structuredContent.error.message = redacted;
              write(formatToolResult(result, true));
              writeErr(`${redacted}
`);
              return 1;
            }
            if (message !== error.message) {
              throw new Error(message, { cause: error });
            }
          }
        }
        if (local && target !== "mock") {
          const { WorkerdEnvironmentError } = await import("./workerd-binary-34DGNZ64.js");
          if (error instanceof WorkerdEnvironmentError) {
            throw new Error(`${error.message} ${remoteExecuteHint}`, {
              cause: error
            });
          }
        }
        throw error;
      } finally {
        await closeMock?.();
      }
    }
    case "app": {
      const [subcommand, packageDir, ...extra] = parsed.positionals;
      if (subcommand === "fetch" || subcommand === "list" || subcommand === "open-link") {
        const {
          appFetchUsage,
          appListUsage,
          parseAppFetchCommand,
          parseAppOpenLinkCommand,
          runAppFetchPlan,
          runAppList,
          runAppOpenLinkPlan
        } = await import("./app-commands-XT2P7BJR.js");
        if (subcommand === "list" && parsed.positionals.length > 1) {
          throw new Error(appListUsage);
        }
        const plan = subcommand === "fetch" ? parseAppFetchCommand({
          positionals: parsed.positionals.slice(1),
          values: parsed.values,
          ...orgFlagOnly ? { org: orgFlagOnly } : {}
        }) : null;
        if (subcommand === "fetch" && !plan) throw new Error(appFetchUsage);
        const openLinkPlan = subcommand === "open-link" ? parseAppOpenLinkCommand({
          positionals: parsed.positionals.slice(1),
          ...orgFlagOnly ? { org: orgFlagOnly } : {}
        }) : null;
        const apiUrl = destination.apiUrl;
        const token = await accessTokenForOpenApi({
          tokenValues: tokenFlagValues(parsed.values),
          apiUrl,
          mcpUrl
        });
        const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
        const call = (operationId, params) => callOpenApiOperation({ operationId, params, token, apiUrl });
        if (plan) {
          return await runAppFetchPlan({
            plan,
            call,
            json,
            stdout: write,
            stderr: writeErr
          });
        }
        if (openLinkPlan) {
          return await runAppOpenLinkPlan({
            plan: openLinkPlan,
            call,
            json,
            stdout: write,
            stderr: writeErr
          });
        }
        write(
          await runAppList({
            call,
            json,
            ...orgFlagOnly ? { org: orgFlagOnly } : {}
          })
        );
        return 0;
      }
      if (subcommand !== "check" || extra.length > 0) {
        throw new Error(
          'Usage: kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--json]\n       kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--json]\n       kody app list [--org <slug>] [--json]\n       kody app open-link <@org/app | hosted-url> [path] [--json]'
        );
      }
      assertNodeEngine(appCheckNodeEngine);
      const [{ resolveTarget }, { runAppCheck }] = await Promise.all([
        import("./target-MXUSXDDD.js"),
        import("./run-app-check-IMWTOCMC.js")
      ]);
      const target = resolveTarget({
        command: "dev",
        flag: typeof parsed.values.target === "string" ? parsed.values.target : void 0
      });
      return await runAppCheck({
        async guide(name, appId) {
          const apiUrl = destination.apiUrl;
          const credential = resolveCliCredential({
            tokenValues: tokenFlagValues(parsed.values),
            apiUrl,
            mcpUrl,
            org
          });
          const token = credential?.token ?? credential?.login?.accessToken;
          if (!token || !isScopedApiToken(token)) return void 0;
          const signal = AbortSignal.timeout(5e3);
          const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
          const response = await callOpenApiOperation({
            operationId: "packageAppGuide",
            params: { name, app_id: appId },
            token,
            apiUrl,
            org,
            signal
          });
          if (response && typeof response === "object" && "app_guide" in response && typeof response.app_guide === "string")
            return response.app_guide;
          return void 0;
        },
        target,
        json,
        io: { stdout: write, stderr: writeErr },
        ...packageDir ? { packageDir } : {},
        ...typeof parsed.values.out === "string" ? { outputDir: parsed.values.out } : {},
        ...org ? { org } : {}
      });
    }
    case "chat": {
      const { parseChatCommand, runChatCommand } = await import("./chat-commands-IA5L2M7H.js");
      const plan = await parseChatCommand(parsed, stdin ?? process.stdin);
      const token = await accessTokenForOpenApi({
        tokenValues: tokenFlagValues(parsed.values),
        apiUrl: earlyApiUrl,
        mcpUrl,
        org
      });
      return await runChatCommand({
        plan,
        client: { token, apiUrl: earlyApiUrl, org },
        json,
        stdout: write === writeStdout ? void 0 : write,
        stderr: writeErr
      });
    }
    case "billing": {
      const {
        billingManageLinkUsage,
        billingUsage,
        parseBillingCaps,
        runBillingCaps,
        parseBillingCheckoutLinkCommand,
        runBillingCheckoutLink,
        runBillingManageLink
      } = await import("./billing-commands-6452JGMZ.js");
      const [subcommand, ...positionals] = parsed.positionals;
      const capEdit = subcommand === "caps" || subcommand === "set-cap" ? parseBillingCaps(subcommand, positionals) : void 0;
      if (capEdit === void 0 && subcommand !== "checkout-link" && subcommand !== "manage-link") {
        throw new Error(billingUsage);
      }
      if (subcommand === "manage-link" && positionals.length > 0) {
        throw new Error(billingManageLinkUsage);
      }
      const plan = subcommand === "checkout-link" ? parseBillingCheckoutLinkCommand({
        positionals,
        values: parsed.values
      }) : null;
      const apiUrl = earlyApiUrl;
      const token = await accessTokenForOpenApi({
        tokenValues: tokenFlagValues(parsed.values),
        apiUrl,
        mcpUrl,
        org
      });
      const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
      const call = (operationId, params) => callOpenApiOperation({
        operationId,
        params,
        token,
        apiUrl,
        ...org ? { org } : {}
      });
      const { output, exitCode } = capEdit !== void 0 ? await runBillingCaps({ edit: capEdit, json, call }) : plan ? await runBillingCheckoutLink({ ...plan, json, call }) : await runBillingManageLink({ json, call });
      write(output);
      return exitCode;
    }
    case "preview": {
      const { runPreview } = await import("./preview-P5QNK22R.js");
      const { terminalConfirm } = await import("./service-commands-WTJ2WS2R.js");
      const targetFlag2 = parsed.values.target;
      const apiUrl = destination.apiUrl;
      const result = await runPreview({
        args: parsed.positionals,
        dryRun: parsed.values["dry-run"] === true,
        noWait: parsed.values["no-wait"] === true,
        follow: parsed.values.follow === true,
        write,
        method: typeof parsed.values.method === "string" ? parsed.values.method : void 0,
        bodyPath: typeof parsed.values.body === "string" ? parsed.values.body : void 0,
        yes: parsed.values.yes === true,
        resetStorage: parsed.values["reset-storage"] === true,
        confirm: parsed.values.json ? void 0 : terminalConfirm() ?? void 0,
        target: typeof targetFlag2 === "string" ? targetFlag2 : parsed.positionals[0] === "create" ? process.env.KODY_TARGET : void 0,
        apiUrl,
        org,
        token: () => accessTokenForOpenApi({
          tokenValues: tokenFlagValues(parsed.values),
          apiUrl,
          mcpUrl,
          org
        })
      });
      write(`${JSON.stringify(result, null, 2)}
`);
      return result && typeof result === "object" && "status" in result && result.status === "error" ? 1 : 0;
    }
    case "dev": {
      const { resolveTarget } = await import("./target-MXUSXDDD.js");
      const {
        parseDevHost,
        parseDevPort,
        parseDevSubcommand,
        resolveDevAuth,
        runDevCheck,
        runDevEmit,
        runDevFetch,
        runDevJob,
        runDevServe,
        runDevWebhook,
        tryAttachedDevFetch
      } = await import("./dev-command-GFARVQFX.js");
      const target = resolveTarget({
        command: "dev",
        flag: typeof parsed.values.target === "string" ? parsed.values.target : void 0
      });
      const { subcommand, rest } = parseDevSubcommand(parsed.positionals);
      const tokenValues = tokenFlagValues(parsed.values);
      const prodApiUrl = destination.apiUrl;
      const io = { stdout: write, stderr: writeErr };
      const bodyPath = typeof parsed.values.body === "string" ? parsed.values.body : void 0;
      const devHost = typeof parsed.values.host === "string" ? parseDevHost(parsed.values.host) : void 0;
      if (devHost !== void 0 && subcommand !== "serve") {
        throw new Error(
          "`--host` applies to `kody dev serve` only (the address the dev server listens on)."
        );
      }
      const exposeProd = parsed.values["expose-prod"] === true;
      if (exposeProd && devHost === void 0) {
        throw new Error(
          "`--expose-prod` only applies together with a non-loopback `kody dev --host`."
        );
      }
      if (devHost !== void 0) {
        const { assertDevHostAllowed } = await import("./dev-host-IGX6HE2K.js");
        assertDevHostAllowed({ bindHost: devHost, target, exposeProd });
      }
      if (subcommand === "check") {
        const offline = parsed.values.offline === true;
        const debug = parsed.values.debug === true;
        return await runDevCheck({
          target,
          json,
          io,
          offline,
          ...parsed.values.build === "local" ? { localBuild: { apiUrl: prodApiUrl } } : {},
          ...offline ? {} : {
            runPublishChecks: async (tree, options) => {
              const [
                { formatOpenApiHttpDebugLine },
                { parsePackageCheckResult, PublishChecksAuthError },
                {
                  abortOnInterrupt,
                  formatPackageRunProgress,
                  runDurablePackageCheck
                }
              ] = await Promise.all([
                import("./open-api-client-JW3KSNKO.js"),
                import("./dev-command-GFARVQFX.js"),
                import("./package-run-HPW4ZPR4.js")
              ]);
              let token2;
              try {
                token2 = await accessTokenForOpenApi({
                  tokenValues,
                  apiUrl: prodApiUrl,
                  mcpUrl,
                  org
                });
              } catch (error) {
                throw new PublishChecksAuthError(
                  error instanceof Error ? error.message : String(error),
                  { cause: error }
                );
              }
              const interrupt = abortOnInterrupt();
              try {
                return parsePackageCheckResult(
                  await runDurablePackageCheck({
                    tree,
                    ...options?.skipArtifactBuild ? { skipArtifactBuild: true } : {},
                    token: token2,
                    apiUrl: prodApiUrl,
                    ...org ? { org } : {},
                    signal: interrupt.signal,
                    onProgress: (progress) => writeErr(
                      `kody dev check: ${formatPackageRunProgress(progress)}
`
                    ),
                    ...debug ? {
                      onHttpDebug: (event) => writeErr(
                        `${formatOpenApiHttpDebugLine(event)}
`
                      )
                    } : {}
                  })
                );
              } finally {
                interrupt.dispose();
              }
            }
          }
        });
      }
      const dryRun = parsed.values["dry-run"] === true;
      if (dryRun && subcommand !== "job" && subcommand !== "webhook" && subcommand !== "emit") {
        throw new Error(
          "`--dry-run` applies to `kody dev job|webhook|emit` only (shows the plan without invoking)."
        );
      }
      if (dryRun) {
        const dryAuth = { token: "dry-run", apiUrl: prodApiUrl };
        switch (subcommand) {
          case "job": {
            const jobName = rest[0];
            if (!jobName) throw new Error("Usage: kody dev job <name>");
            return await runDevJob({
              target,
              auth: dryAuth,
              jobName,
              json,
              dryRun: true,
              io
            });
          }
          case "webhook": {
            const webhookName = rest[0];
            if (!webhookName || !bodyPath) {
              throw new Error("Usage: kody dev webhook <name> --body file.json");
            }
            return await runDevWebhook({
              target,
              auth: dryAuth,
              webhookName,
              bodyPath,
              json,
              dryRun: true,
              io
            });
          }
          case "emit": {
            const event = rest[0];
            if (!event || !bodyPath) {
              throw new Error("Usage: kody dev emit <event> --body event.json");
            }
            return await runDevEmit({
              target,
              auth: dryAuth,
              event,
              bodyPath,
              json,
              dryRun: true,
              io
            });
          }
          default: {
            throw new Error(
              "`--dry-run` applies to `kody dev job|webhook|emit` only (shows the plan without invoking)."
            );
          }
        }
      }
      if (subcommand === "fetch" && parsed.values["no-attach"] !== true && rest[0]) {
        const attached = await tryAttachedDevFetch({
          target,
          path: rest[0],
          method: typeof parsed.values.method === "string" ? parsed.values.method : void 0,
          body: bodyPath ? await readFile2(bodyPath, "utf8") : void 0,
          json,
          io
        });
        if (attached !== null) return attached;
      }
      const token = target === "prod" ? await resolveLocalExecuteBearer({
        tokenValues,
        mcpUrl,
        apiUrl: prodApiUrl,
        purpose: "kody dev",
        ...org ? { org } : {}
      }) : "mock";
      const mockDepResolve = target === "mock" ? await (await import("./mock-dep-resolve-X7MCKQNM.js")).tryResolveMockDepResolve({
        tokenValues,
        apiUrl: prodApiUrl,
        mcpUrl,
        ...org ? { org } : {}
      }) : void 0;
      const { parsePassthroughHosts } = await import("./mock-fetch-gateway-ZJHALC4Z.js");
      const passthroughHosts = parsePassthroughHosts(
        typeof parsed.values.passthrough === "string" ? parsed.values.passthrough : void 0
      );
      if (passthroughHosts.length > 0 && target !== "mock") {
        writeErr(
          "note: `--passthrough` is ignored on `--target prod` (outbound fetch mocking is mock-only).\n"
        );
      }
      const allowPrivateNetwork = parsed.values["allow-private-network"] === true;
      let packageId;
      try {
        const { loadPackageManifest } = await import("./package-manifest-M54N2YEG.js");
        const manifest = await loadPackageManifest(process.cwd());
        packageId = `local:${manifest.kodyId}`;
      } catch {
        packageId = void 0;
      }
      const port = typeof parsed.values.port === "string" ? parseDevPort(parsed.values.port) : void 0;
      const auth = await resolveDevAuth({
        target,
        token,
        apiUrl: prodApiUrl,
        ...org ? { org } : {},
        ...mockDepResolve ? { depResolve: mockDepResolve } : {},
        ...passthroughHosts.length > 0 && target === "mock" ? { passthroughHosts } : {},
        resetStorage: parsed.values["reset-storage"] === true,
        onStatus: (message) => io.stderr(`${message}
`),
        ...packageId ? { packageId } : {},
        ...org && target === "mock" ? { orgSlug: org } : {}
      });
      const appBasePath = typeof parsed.values["app-base-path"] === "string" ? parsed.values["app-base-path"] : void 0;
      try {
        switch (subcommand) {
          case "serve":
            return await runDevServe({
              target,
              auth,
              ...devHost !== void 0 ? { host: devHost, exposeProd } : {},
              port,
              appBasePath,
              allowPrivateNetwork,
              liveReload: parsed.values["no-live-reload"] !== true,
              ...typeof parsed.values["cpu-limit-ms"] === "string" ? {
                cpuLimitMs: parseDevCpuLimitMs(
                  parsed.values["cpu-limit-ms"]
                )
              } : {},
              json,
              ...typeof parsed.values["ready-file"] === "string" ? { readyFile: parsed.values["ready-file"] } : {},
              ...target === "mock" && process.env.KODY_DEV_STUB_RUNTIME !== "1" ? {
                startLocalKody: async (manifest, packageAppPort, onEvent) => {
                  const local = await import("./local-kody-J64PMWHA.js");
                  const kody = await local.startLocalKody({
                    manifest,
                    packageAppPort,
                    passthroughHosts,
                    allowPrivateNetwork,
                    simulation: local.parseDevSimulation({
                      simulateLatency: parsed.values["simulate-latency"],
                      latencyMs: parsed.values["latency-ms"],
                      cold: parsed.values.cold,
                      clock: parsed.values.clock
                    }),
                    onStatus: (message) => io.stderr(`${message}
`),
                    onEvent
                  });
                  return {
                    api: { origin: kody.origin, apiToken: kody.apiToken },
                    upstream: local.createLocalKodyUpstream({
                      kody,
                      manifest,
                      runJobs: parsed.values["run-jobs"] === true,
                      onWarning: (message) => onEvent?.({
                        type: "log",
                        source: "workerd",
                        level: "warn",
                        message,
                        request: null
                      })
                    }),
                    close: kody.close
                  };
                }
              } : {},
              io
            });
          case "fetch": {
            const path = rest[0];
            if (!path) {
              throw new Error(
                "Usage: kody dev fetch <path> [--method GET] [--body file.json]"
              );
            }
            let body;
            if (bodyPath) body = await readFile2(bodyPath, "utf8");
            return await runDevFetch({
              target,
              auth,
              path,
              method: typeof parsed.values.method === "string" ? parsed.values.method : void 0,
              body,
              port,
              appBasePath,
              allowPrivateNetwork,
              json,
              io
            });
          }
          case "job": {
            const jobName = rest[0];
            if (!jobName) throw new Error("Usage: kody dev job <name>");
            return await runDevJob({
              target,
              auth,
              jobName,
              json,
              allowPrivateNetwork,
              wait: parsed.values["no-wait"] === true ? false : void 0,
              io
            });
          }
          case "webhook": {
            const webhookName = rest[0];
            if (!webhookName || !bodyPath) {
              throw new Error("Usage: kody dev webhook <name> --body file.json");
            }
            return await runDevWebhook({
              target,
              auth,
              webhookName,
              bodyPath,
              json,
              allowPrivateNetwork,
              io
            });
          }
          case "emit": {
            const event = rest[0];
            if (!event || !bodyPath) {
              throw new Error("Usage: kody dev emit <event> --body event.json");
            }
            return await runDevEmit({
              target,
              auth,
              event,
              bodyPath,
              json,
              allowPrivateNetwork,
              io
            });
          }
          default: {
            const exhaustive = subcommand;
            throw new Error(
              `Unhandled kody dev subcommand: ${String(exhaustive)}`
            );
          }
        }
      } catch (error) {
        await auth.closeMock?.();
        throw error;
      }
    }
    case "secret":
    case "run": {
      const apiUrl = destination.apiUrl;
      const local = await import("./local-secrets-A5MNT2QV.js");
      const token = () => accessTokenForOpenApi({
        tokenValues: tokenFlagValues(parsed.values),
        apiUrl,
        mcpUrl,
        org
      });
      if (parsed.command === "secret") {
        const [action, ...names] = parsed.positionals;
        if (action !== "get" || names.length === 0) {
          throw new Error(
            "Usage: kody secret get <name>\u2026 [--format raw|env|json] [--reveal] [--org <slug>]"
          );
        }
        const format = local.parseSecretFormat(parsed.values.format);
        if (format === "raw" && names.length > 1) {
          throw new Error(
            "Raw output prints one secret. Use --format env or --format json for more."
          );
        }
        const isTTY = stdoutIsTTY ?? process.stdout.isTTY === true;
        if (isTTY && parsed.values.reveal !== true) {
          throw new Error(local.revealRequiredMessage);
        }
        const secrets2 = await local.fetchLocalSecrets({
          token: await token(),
          apiUrl,
          ...org ? { org } : {},
          names,
          command: "get"
        });
        write(local.formatLocalSecrets(secrets2, format));
        return 0;
      }
      const flags = Array.isArray(parsed.values.secret) ? parsed.values.secret.filter(
        (value) => typeof value === "string"
      ) : [];
      if (flags.length === 0 || parsed.positionals.length === 0) {
        throw new Error(
          "Usage: kody run --secret <name>[=ENV_NAME]\u2026 [--org <slug>] -- <command> [args\u2026]"
        );
      }
      const wanted = local.parseRunSecretFlags(flags);
      const secrets = await local.fetchLocalSecrets({
        token: await token(),
        apiUrl,
        ...org ? { org } : {},
        names: wanted.map((entry) => entry.name),
        command: "run"
      });
      const values = new Map(secrets.map((entry) => [entry.name, entry.value]));
      const env = {};
      for (const entry of wanted) {
        const value = values.get(entry.name);
        if (value === void 0) {
          throw new Error(`Kody did not return "${entry.name}".`);
        }
        env[entry.envName] = value;
      }
      return await local.runWithSecrets({ argv: parsed.positionals, env });
    }
    case "api": {
      const operationId = parsed.positionals[0]?.trim() ?? "";
      if (!operationId || parsed.positionals.length > 1) {
        throw new Error(
          "Usage: kody api <operationId> [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]"
        );
      }
      const apiUrl = destination.apiUrl;
      const tokenValues = tokenFlagValues(parsed.values);
      const params = await readParamsFlags(parsed.values) ?? {};
      const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
      const result = await callOpenApiOperation({
        operationId,
        params,
        token: await accessTokenForOpenApi({
          tokenValues,
          apiUrl,
          mcpUrl,
          org
        }),
        apiUrl,
        ...org ? { org } : {}
      });
      write(`${JSON.stringify(result, null, 2)}
`);
      return 0;
    }
    case "package": {
      const action = parsed.positionals[0];
      const apiUrl = destination.apiUrl;
      const tokenValues = tokenFlagValues(parsed.values);
      if (action === "upload-build") {
        if (process.stdin.isTTY)
          throw new Error(
            "Pipe the provider build request to kody package upload-build."
          );
        const { uploadProviderBuild } = await import("./provider-upload-PMAH4GB6.js");
        const job = await readParamsFlags({ "params-file": "-" });
        const built = await uploadProviderBuild({
          job: job ?? {},
          dir: process.cwd(),
          apiUrl
        });
        write(JSON.stringify(built) + "\n");
        return 0;
      }
      if (isPackageCollaboratorAction(action)) {
        const plan = parsePackageCollaboratorCommand({
          action,
          positionals: parsed.positionals.slice(1),
          values: parsed.values
        });
        const token = await accessTokenForOpenApi({
          tokenValues,
          apiUrl,
          mcpUrl,
          org
        });
        const { callOpenApiOperation: callOpenApiOperation2 } = await import("./open-api-client-JW3KSNKO.js");
        write(
          await runPackageCollaboratorPlan({
            plan,
            json,
            call: (operationId, params2) => callOpenApiOperation2({
              operationId,
              params: params2,
              token,
              apiUrl,
              ...org ? { org } : {}
            })
          })
        );
        return 0;
      }
      if (action === "mr") {
        const mrAction = parsed.positionals[1];
        if (!isPackageMergeRequestAction(mrAction)) {
          throw new Error(packageMergeRequestUsage);
        }
        const plan = parsePackageMergeRequestCommand({
          action: mrAction,
          positionals: parsed.positionals.slice(2),
          values: parsed.values
        });
        const token = await accessTokenForOpenApi({
          tokenValues,
          apiUrl,
          mcpUrl,
          org
        });
        const { callOpenApiOperation: callOpenApiOperation2 } = await import("./open-api-client-JW3KSNKO.js");
        write(
          await runPackageMergeRequestPlan({
            plan,
            json,
            call: (operationId, params2) => callOpenApiOperation2({
              operationId,
              params: params2,
              token,
              apiUrl,
              ...org ? { org } : {}
            })
          })
        );
        return 0;
      }
      if (action !== "publish") {
        throw new Error(
          `Usage: kody package publish [<@owner/leaf|package_id>] [--build local|context] [--context <name|cloud>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--org <slug>]
${packageCollaboratorUsage}
${packageMergeRequestUsage}`
        );
      }
      if (parsed.values["dry-run"]) {
        const { discoverAssetSizes, sourceSizes } = await import("./publish-assets-OZQMHIO3.js");
        const { collectPackageCheckFiles } = await import("./package-check-files-BNF6ZBV6.js");
        const { publishGitSizes } = await import("./publish-git-sizes-5NXDXKKB.js");
        const [assets, tree, git] = await Promise.all([
          discoverAssetSizes(process.cwd()),
          collectPackageCheckFiles(process.cwd(), {
            includeTrackedNodeModules: true
          }),
          publishGitSizes(process.cwd())
        ]);
        if (assets && !assets.tracked) tree.externalAssets = assets.manifest;
        const source = sourceSizes(tree);
        if (!json) writeErr(`Filtered source files: ${source.files}
`);
        write(
          JSON.stringify(
            {
              git,
              ...source,
              external_bytes: assets?.tracked ? 0 : assets?.total ?? 0,
              asset_largest: assets?.manifest.files.sort((a, b) => b.bytes - a.bytes).slice(0, 5).map((file) => [file.path, file.bytes]),
              tracked_asset_bytes: assets?.tracked ? assets.total : 0,
              external_files: assets?.tracked ? 0 : assets?.manifest.files.length ?? 0
            },
            null,
            2
          ) + "\n"
        );
        return 0;
      }
      const params = packagePublishParams({
        positional: parsed.positionals[1],
        params: await readParamsFlags(parsed.values),
        workingDirectoryPackageName: parsed.positionals[1] ? void 0 : await readWorkingDirectoryPackageName()
      });
      const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
      const publishToken = await accessTokenForOpenApi({
        tokenValues,
        apiUrl,
        mcpUrl,
        org
      });
      const call = (operationId, operationParams) => callOpenApiOperation({
        operationId,
        params: operationParams,
        token: publishToken,
        apiUrl,
        ...org ? { org } : {}
      });
      const buildMode = typeof parsed.values.build === "string" ? parsed.values.build : null;
      const publishTarget = await resolvePackagePublishTarget(params, call);
      const { runPublishWithBuild } = await import("./publish-offload-VUYNSAEF.js");
      const {
        abortOnInterrupt,
        followPackageRun,
        formatPackageRunProgress,
        readDispatchedWorkflowId,
        reconcilePublishRunFailure
      } = await import("./package-run-HPW4ZPR4.js");
      let trackedPackageId = typeof publishTarget.package_id === "string" && publishTarget.package_id ? publishTarget.package_id : null;
      let trackedCommit = null;
      const callAndFollowPublish = async (operationId, operationParams) => {
        const dispatched = await call(operationId, operationParams);
        if (operationId === "packagePublishBuildCreate" && dispatched && typeof dispatched === "object") {
          const created = dispatched;
          if (typeof created.package_id === "string" && created.package_id) {
            trackedPackageId = created.package_id;
          }
          if (typeof created.commit === "string" && created.commit) {
            trackedCommit = created.commit;
          }
          return dispatched;
        }
        if (operationId !== "packagePublishExternalPush") return dispatched;
        if (!trackedPackageId && typeof operationParams.package_id === "string" && operationParams.package_id) {
          trackedPackageId = operationParams.package_id;
        }
        const publishWorkflowId = readDispatchedWorkflowId(dispatched);
        if (!publishWorkflowId) return dispatched;
        writeErr(
          `kody package publish: running as workflow ${publishWorkflowId}.
`
        );
        const interrupt = abortOnInterrupt();
        try {
          return await followPackageRun({
            workflowId: publishWorkflowId,
            token: publishToken,
            apiUrl,
            ...org ? { org } : {},
            signal: interrupt.signal,
            onProgress: (progress) => writeErr(
              `kody package publish: ${formatPackageRunProgress(progress)}
`
            )
          });
        } catch (error) {
          const hasAssetChanges = Boolean(
            operationParams.assets_build_id || operationParams.assets_manifest_digest
          );
          const reconciled = await reconcilePublishRunFailure({
            error,
            workflowId: publishWorkflowId,
            packageId: trackedPackageId,
            intendedCommit: trackedCommit,
            hasAssetChanges,
            readPackageState: async (packageId) => {
              const pkg = await call("packageGet", { package_id: packageId });
              if (!pkg || typeof pkg !== "object") return null;
              const record = pkg;
              return {
                published_commit: typeof record.published_commit === "string" ? record.published_commit : null,
                serving_commit: typeof record.serving_commit === "string" ? record.serving_commit : null
              };
            }
          });
          if (reconciled) return reconciled;
          throw error;
        } finally {
          interrupt.dispose();
        }
      };
      const result = await runPublishWithBuild({
        build: buildMode,
        context: typeof parsed.values.context === "string" ? parsed.values.context : null,
        target: publishTarget,
        call: callAndFollowPublish,
        apiUrl,
        cwd: process.cwd(),
        interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
        writeErr
      });
      write(`${JSON.stringify(result, null, 2)}
`);
      const unmappableNotice = result && typeof result === "object" ? result.unmappable_credentials_notice : null;
      if (typeof unmappableNotice === "string" && unmappableNotice) {
        writeErr(`Notice: ${unmappableNotice}
`);
      }
      const partialFollowUpNotice = result && typeof result === "object" && result.partial_follow_up === true && typeof result.message === "string" ? result.message : null;
      if (partialFollowUpNotice) {
        writeErr(`Notice: ${partialFollowUpNotice}
`);
      }
      const code = publishCliExitCode(result);
      const deduplication = publishDeduplicationMessage(result);
      if (deduplication) writeErr(`${deduplication}
`);
      if (code !== 0) {
        writeErr(`${publishRefusalMessage(result)}
`);
      }
      return code;
    }
    case "install": {
      const { runInstall } = await import("./install-74B23SV4.js");
      const result = await runInstall(
        {
          mcpUrl,
          clients: typeof parsed.values.clients === "string" ? parsed.values.clients : void 0,
          yes: parsed.values.yes === true,
          project: parsed.values.project === true,
          json
        },
        { stdout: write }
      );
      return result.code;
    }
    case "skill": {
      const action = parsed.positionals[0] ?? "install";
      if (action !== "install") {
        throw new Error("Usage: kody skill install [--project]");
      }
      const { installSkill } = await import("./skill-HS5U6SSW.js");
      const targets = await installSkill({
        project: parsed.values.project === true
      });
      write(
        `Installed the Kody skill to:
${targets.map((target) => `- ${target.host}: ${target.path}`).join("\n")}
`
      );
      return 0;
    }
    default: {
      const exhaustive = parsed.command;
      throw new Error(`Unhandled command: ${String(exhaustive)}`);
    }
  }
}
async function tryResolveLocalPackageInvoke(invoke) {
  const trimmed = invoke.trim();
  if (!trimmed) return null;
  if (isPublishedPackageInvokeSpecifier(trimmed)) return null;
  const { loadPackageManifest, resolveExportModulePath } = await import("./package-manifest-M54N2YEG.js");
  const { StructuredCliError } = await import("./structured-error-SJOTHXTP.js");
  let manifest;
  try {
    manifest = await loadPackageManifest(process.cwd());
  } catch {
    return null;
  }
  try {
    const modulePath = resolveExportModulePath(manifest, trimmed, {
      exportsOnly: true
    });
    const { access } = await import("node:fs/promises");
    try {
      await access(modulePath);
    } catch {
      throw new StructuredCliError({
        code: "dev_surface_missing",
        message: `No package export ${JSON.stringify(trimmed)} (path missing: ${modulePath}).`,
        where: manifest.packageJsonPath,
        fix: `Known exports: ${Object.keys(manifest.exports).join(", ") || "(none)"}.`
      });
    }
    return { modulePath, kodyId: manifest.kodyId, packageRoot: manifest.root };
  } catch (error) {
    if (error instanceof StructuredCliError) throw error;
    return null;
  }
}
var remoteExecuteHint = "Pass --remote to run on Kody instead.";
function requestsRemoteExecute(values) {
  return values.remote === true || values.context !== void 0 || values.chain !== void 0 || values.fallback !== void 0 || values.requires !== void 0;
}
function executeSourcesConflict(input) {
  return input.invoke !== void 0 && (input.hasCodeFlag || input.hasFileFlag || input.positionalModule.length > 0);
}
var moduleFileExtension = /\.(?:[cm]?[jt]sx?)$/i;
function positionalModuleFile(positionalModule, exists = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}) {
  if (!positionalModule || /\s/.test(positionalModule)) return void 0;
  if (exists(positionalModule)) return positionalModule;
  if (moduleFileExtension.test(positionalModule)) {
    throw new Error(
      `No module file at ${JSON.stringify(positionalModule)}. Pass an existing path (or --file <path>), or the module source with --code.`
    );
  }
  return void 0;
}
function buildExecuteToolArgs(input) {
  const invoke = input.invoke;
  const code = input.code;
  if (invoke !== void 0 && code !== void 0 && code.length > 0) {
    throw new Error(
      "--invoke cannot be combined with --code, --file, or a module string."
    );
  }
  if (invoke !== void 0) {
    if (!invoke) {
      throw new Error("Provide a non-empty --invoke value.");
    }
    return attachExecuteCommonArgs(
      { code: resolveExecuteInvokeCode(invoke) },
      input
    );
  }
  if (code) {
    return attachExecuteCommonArgs({ code }, input);
  }
  throw new Error("Provide --invoke, --code, --file, or a module string.");
}
function attachExecuteCommonArgs(args, input) {
  if (input.params !== void 0) {
    args.params = input.params;
  }
  if (input.conversationId !== void 0) {
    args.conversationId = input.conversationId;
  }
  if (input.credentials !== void 0) {
    args.credentials = input.credentials;
  }
  return args;
}
async function runAuthOidc(input) {
  const { authOidc, githubOidcAvailable } = await import("./oidc-exchange-GD37EE36.js");
  const text = (key) => typeof input.values[key] === "string" && input.values[key].trim() ? input.values[key].trim() : void 0;
  const profile = text("profile");
  if (!input.org || !profile) {
    throw new Error(
      "Usage: kody auth oidc --org <slug> --profile <name|prf_id> [--token-env <VAR> | --token-file <path>] [--audience <aud>] [--api-url <url>]"
    );
  }
  const tokenEnv = text("token-env");
  const tokenFile = text("token-file");
  if (tokenEnv && tokenFile) {
    throw new Error("Pass --token-env or --token-file, not both.");
  }
  const source = tokenEnv ? { kind: "env", name: tokenEnv } : tokenFile ? { kind: "file", path: tokenFile } : githubOidcAvailable() ? { kind: "github-actions" } : null;
  if (!source) {
    throw new Error(
      "No CI OIDC token found. In GitHub Actions, grant `permissions: id-token: write`. Elsewhere, pass --token-env <VAR> or --token-file <path> with your CI OIDC token."
    );
  }
  const audience = text("audience");
  const { result } = await authOidc({
    org: input.org,
    profile,
    source,
    apiUrl: input.apiUrl,
    mcpUrl: input.mcpUrl,
    ...audience ? { audience } : {}
  });
  if (input.values.json === true) {
    input.write(
      `${JSON.stringify({
        profile: result.profile,
        org: result.org,
        token_id: result.tokenId,
        scopes: result.scopes,
        expires_at: new Date(result.expiresAt).toISOString(),
        reexchange: source.kind === "github-actions" ? "automatic" : "manual"
      })}
`
    );
    return 0;
  }
  input.write(
    [
      `Exchanged a CI OIDC token for profile ${result.profile.name} (${result.profile.id}) in ${result.org.slug}.`,
      "Saved as the CLI credential for this org. Later commands use it.",
      `token id: ${result.tokenId}`,
      `scopes: ${result.scopes.join(", ") || "(none)"}`,
      `expires: ${new Date(result.expiresAt).toISOString()}`,
      source.kind === "github-actions" ? "When it expires, the CLI requests a fresh GitHub ID token and exchanges again." : "When it expires, run `kody auth oidc` again with a fresh CI OIDC token.",
      ""
    ].join("\n")
  );
  return 0;
}
async function runAuthSetupGit(input) {
  const { authSetupGit } = await import("./setup-git-IQSCYMV4.js");
  const apiUrl = input.apiUrl;
  if (typeof input.values.scopes === "string" || typeof input.values.lifetime === "string") {
    throw new Error(
      "auth setup-git no longer mints a token, so --scopes and --lifetime do not apply. It uses the saved CLI credential from `kody login` or `kody auth bootstrap`."
    );
  }
  const tokenValues = tokenFlagValues(input.values);
  const result = await authSetupGit({
    apiUrl,
    mcpUrl: input.mcpUrl,
    token: tokenValues.token
  });
  input.write(
    [
      `Git HTTPS credential helper installed for https://${result.host}/`,
      `helper: ${result.helperCommand}`,
      `credential: saved CLI credential ${result.tokenId} (org_binding=user)`,
      `scopes: ${result.scopes.join(", ") || "(none)"}`,
      `expires: ${result.expiresAt ?? "unknown"}`,
      "",
      "This user-owned credential authorizes every @owner/name.git you can access (all orgs).",
      "Try: git clone https://kody.codes/@owner/name.git",
      "Undo later: kody auth remove-git",
      ""
    ].join("\n")
  );
  return 0;
}
async function runAuthRemoveGit(input) {
  const { authRemoveGit, formatAuthRemoveGitReport } = await import("./setup-git-IQSCYMV4.js");
  const apiUrl = input.apiUrl;
  const result = await authRemoveGit({
    apiUrl,
    mcpUrl: input.mcpUrl
  });
  input.write(formatAuthRemoveGitReport(result));
  return 0;
}
function bootstrapMinter(input) {
  return async (params) => {
    const minter = resolveCliCredential({
      tokenValues: input.tokenValues,
      mcpUrl: input.mcpUrl,
      apiUrl: input.apiUrl,
      purpose: "mint",
      ...input.org ? { org: input.org } : {}
    });
    if (minter?.token) {
      const token = minter.token;
      const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
      try {
        return await callOpenApiOperation({
          token,
          apiUrl: input.apiUrl,
          operationId: cliCredentialBootstrapOperationId,
          params,
          ...input.org ? { org: input.org } : {}
        });
      } catch (error) {
        if (error instanceof Error && /cannot grant scopes it does not hold/i.test(error.message)) {
          throw new Error(
            `${error.message} A token can only mint scopes it already holds. Run \`kody login\` and retry without --token (a login session can mint any scope your org role grants), or from Kody MCP call \`${cliBootstrapMintCall(input.scopes, bootstrapMintLifetimeFields(input.lifetime))}\` and run the returned cli_command.`
          );
        }
        throw error;
      }
    }
    if (minter) {
      const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
      const session = await ensureOpenApiCredentials({
        mcpUrl: input.mcpUrl,
        apiUrl: input.apiUrl,
        ...input.org ? { org: input.org } : {}
      });
      const { callOpenApiOperation } = await import("./open-api-client-JW3KSNKO.js");
      return callOpenApiOperation({
        operationId: cliCredentialBootstrapOperationId,
        params,
        token: session.accessToken,
        apiUrl: input.apiUrl,
        ...input.org ? { org: input.org } : {}
      });
    }
    throw new Error(
      `auth bootstrap --scopes mints with your current Kody credential, and none was found. Run \`kody login\` and retry, or from Kody MCP call \`${cliBootstrapMintCall(input.scopes, bootstrapMintLifetimeFields(input.lifetime))}\` and run the returned cli_command.`
    );
  };
}
function tokenFlagValues(values) {
  return {
    token: typeof values.token === "string" ? values.token : void 0
  };
}
async function accessTokenForOpenApi(input) {
  const credential = resolveCliCredential({
    tokenValues: input.tokenValues,
    apiUrl: input.apiUrl,
    mcpUrl: input.mcpUrl,
    ...input.org ? { org: input.org } : {}
  });
  if (credential?.token) return credential.token;
  const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
  const session = await ensureOpenApiCredentials({
    mcpUrl: input.mcpUrl,
    apiUrl: input.apiUrl,
    ...input.org ? { org: input.org } : {}
  });
  noteActiveLoginCredential({ login: session });
  return session.accessToken;
}
async function runnerLoginToken(input) {
  const { account, ...target } = input;
  const accounts = listStoredAccounts(
    target.mcpUrl,
    void 0,
    void 0,
    target
  );
  const downgraded = /^[a-f0-9]{64}$/.test(account) && !accounts.some((row) => row.key === account) && accounts.some((row) => row.key === legacyCredentialAccount);
  if (!downgraded)
    return withCredentialAccount(
      account,
      () => accessTokenForOpenApi({ ...target, tokenValues: {} })
    );
  return verifiedLegacyRunnerLogin(target, account);
}
function verifiedLegacyRunnerLogin(target, operator) {
  return withCredentialAccount(legacyCredentialAccount, async () => {
    const { ensureOpenApiCredentials } = await import("./auth-7WPISLCY.js");
    const { discoverLoginIdentity } = await import("./discover-login-identity-3H63F2RI.js");
    const { accessToken } = await ensureOpenApiCredentials(target);
    const { personId } = await discoverLoginIdentity({
      ...target,
      accessToken
    });
    if (personId !== operator)
      throw new Error("The saved legacy login does not belong to this runner.");
    return accessToken;
  });
}
var packageIdUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function packagePublishParams(input) {
  const params = { ...input.params };
  const ref = input.positional?.trim();
  if (!ref) {
    const hasTarget = params.package_id !== void 0 || params.kody_id !== void 0 || params.name !== void 0;
    const inferred = input.workingDirectoryPackageName?.trim();
    if (!hasTarget && inferred) params.name = inferred;
    return params;
  }
  if (packageIdUuidPattern.test(ref)) {
    if (params.package_id === void 0) params.package_id = ref;
  } else if (params.kody_id === void 0) {
    params.kody_id = ref;
  }
  return params;
}
async function readWorkingDirectoryPackageName(cwd = process.cwd()) {
  const { loadPackageManifest } = await import("./package-manifest-M54N2YEG.js");
  const manifest = await loadPackageManifest(cwd).catch(() => null);
  if (!manifest) return void 0;
  const raw = await readFile2(manifest.packageJsonPath, "utf8").then((text) => JSON.parse(text)).catch(() => null);
  const kody = raw?.kody;
  if (!kody || typeof kody !== "object" || Array.isArray(kody)) return void 0;
  return typeof raw.name === "string" && /^@[^/]+\/[^/]+$/.test(raw.name) ? raw.name : void 0;
}
async function resolvePackagePublishTarget(params, call) {
  if (params.package_id !== void 0 || typeof params.kody_id !== "string")
    return params;
  const ref = params.kody_id.trim();
  const listed = await call("packageList", {});
  const packages = listed.packages ?? [];
  const leaf = ref.includes("/") ? ref.slice(ref.lastIndexOf("/") + 1) : ref;
  const byName = packages.filter((pkg) => pkg.name === ref);
  const matches = byName.length > 0 ? byName : ref.startsWith("@") ? [] : packages.filter((pkg) => pkg.kody_id === leaf);
  if (matches.length !== 1) {
    const known = packages.map((pkg) => pkg.name).slice(0, 20).join(", ");
    throw new Error(
      matches.length === 0 ? `No saved package named "${ref}" in this org.${known ? ` Saved packages: ${known}.` : ""} Pass the scoped name (@owner/leaf), the package_id, or --org <slug> for another org.` : `"${ref}" matches several saved packages (${matches.map((pkg) => `${pkg.name} = ${pkg.package_id}`).join(", ")}). Pass the scoped name or the package_id.`
    );
  }
  const { kody_id: _name, ...rest } = params;
  return { ...rest, package_id: matches[0].package_id };
}
function supersedeStoredApiTokenAfterLogin(apiUrl, deps = {}) {
  const env = deps.env ?? process.env;
  const envTokenNote = env.KODY_API_TOKEN?.trim() ? "Note: KODY_API_TOKEN is set in this shell and still takes precedence over this login. Unset it to use the login.\n" : "";
  if (env.KODY_CREDENTIAL_SOURCE?.trim()) return envTokenNote;
  let stored;
  try {
    stored = (deps.loadApiToken ?? loadStoredApiToken)(apiUrl);
  } catch {
    return envTokenNote;
  }
  if (!stored) return envTokenNote;
  const label = `old stored API token ${stored.tokenId}`;
  const scopes = stored.scopes?.join(", ") || "unknown";
  let deleted = false;
  try {
    deleted = (deps.deleteApiToken ?? deleteStoredApiToken)(apiUrl).deleted;
  } catch {
    deleted = false;
  }
  if (!deleted) {
    return `${envTokenNote}Note: could not remove the ${label} (scopes: ${scopes}). It is ignored: every command, including git, uses this login.
`;
  }
  return `${envTokenNote}Removed the ${label} (scopes: ${scopes}); every command, including git, uses this login.
`;
}
function parseDevCpuLimitMs(raw) {
  const ms = Number(raw.trim());
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new Error(
      `--cpu-limit-ms expects whole milliseconds, got ${JSON.stringify(raw)}.`
    );
  }
  return ms;
}

export {
  resolveCliDestination,
  apiUrlFrom,
  resolveCommand,
  runCli,
  argvIncludesJsonFlag,
  formatCliErrorJson,
  executeSourcesConflict,
  positionalModuleFile,
  buildExecuteToolArgs,
  packagePublishParams,
  readWorkingDirectoryPackageName,
  resolvePackagePublishTarget,
  supersedeStoredApiTokenAfterLogin
};
