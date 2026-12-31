import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  WindowsCommandError,
  isWindowsBatchFile,
  killWindowsTree,
  resolveWindowsExecutable,
  windowsFileLaunch,
  windowsShellLaunch
} from "./chunk-4YZLIOJI.js";
import {
  contextBuildOutput
} from "./chunk-HK4AN7IP.js";
import "./chunk-KLWZNGUQ.js";
import {
  apiJson,
  checkContextLogin,
  executionContextsPath,
  fetchServerKeys,
  formatHopRecording,
  generateContextKey,
  importContextKey,
  isPermanentContextRefusal,
  isRemoteDaemonCommand,
  listAllExecutionContexts,
  readContextOperator,
  registerContext,
  requestConnectTicket,
  runRemoteDaemonCommand,
  setContextCommands,
  signedFetch,
  syncContextCapabilities
} from "./chunk-PR56LK3J.js";
import {
  acquireRunnerLock,
  autoUpdateProblem,
  autoUpdateSetting,
  autoUpdateSnapshot,
  checkForUpdate,
  connectionState,
  contextWorkersDir,
  describeHolder,
  disableOwnService,
  fileWrappingKey,
  forgetGoneContextsNamed,
  healthWriteMs,
  isContextGoneForGood,
  isServiceManager,
  isSourceBuild,
  launcherEnvVar,
  liveStoredContextIds,
  loadContext,
  localContextId,
  lockPathFor,
  markContextGoneForGood,
  missingProgram,
  newerInstalledVersion,
  offerInstall,
  offerUninstallAfterRevoke,
  otherLocalDaemons,
  readStoredContext,
  readUpdateState,
  relaunchExitCode,
  repairServiceProgram,
  resolveWrappingKey,
  rotateLog,
  runAutoUpdateCommand,
  runDaemonEnvCommand,
  runDaemonServiceCommand,
  runUpdate,
  saveContext,
  saveServiceEnvAssignments,
  serviceEnvVar,
  serviceManagerFor,
  servicePaths,
  sourceBuildLine,
  startDaemonUpdater,
  startLoopWatchdog,
  startupRefusedExitCode,
  stayStoppedExitCode,
  storedContextIds,
  superviseNewerVersion,
  supervisedEnvVar,
  terminalConfirm,
  wrappingKeyForStoredContext,
  writeJson
} from "./chunk-F6ERMPRQ.js";
import {
  unsupportedNodeMessage
} from "./chunk-ASXBMH4Z.js";
import {
  createPackageGraphCache
} from "./chunk-QN7XUILZ.js";
import {
  capabilityProxyCallPath,
  capabilityProxyFetch,
  capabilityProxyOperationPath,
  readHopTransportTiming
} from "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import {
  boundHopAttribution,
  capabilityProxyGatewayFetchPath,
  classifyFrameText,
  decodeEnvelopePayload,
  ecpAssetBuildFeature,
  ecpCancelTimingFeature,
  ecpContextKeyId,
  ecpDefaultGrant,
  ecpGatewayHopTimingHeader,
  ecpHopOpMaxLength,
  ecpHopOperationLimit,
  ecpHopRecordingChunkSize,
  ecpHostOperatorOnlyFeature,
  ecpHttpClockSkewMs,
  ecpLostAfterDeadlineMs,
  ecpMaxConcurrentRunsCap,
  ecpPackageRuntimeStoreFeature,
  ecpPingFrame,
  ecpPingIntervalMs,
  ecpPongTimeoutMs,
  ecpProtocolVersion,
  ecpPublishBuildFeature,
  ecpRunStartAckFeature,
  ecpSandboxFeature,
  ecpSlowHopLimit,
  ecpStorageInventoryRegionPattern,
  ecpTypeScriptSourceFeature,
  ed25519JwkThumbprint,
  importEd25519PublicKey,
  publishedKeyJwk,
  signFrame,
  verifyFrame
} from "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import {
  isConnectTimeoutError
} from "./chunk-XGSAJ47H.js";
import {
  MachineCapabilityError,
  SandboxError,
  advertisedMachineCapabilities,
  allowLocalPath,
  availableSandbox,
  canonicalHostPath,
  credentialDenylist,
  deepestMount,
  describeMachineCommandArgs,
  effectiveFs,
  emptyEffectiveFs,
  folderCapabilityNames,
  fsFeatures,
  isAbsolute,
  isDeniedPath,
  isWithin,
  localPolicyPath,
  machineCommandArgsSafeForWindowsBatch,
  machineLanCovers,
  parseMachineCommandDefinition,
  parseMachineLanDefinition,
  plainPath,
  readLocalCommandsEnabled,
  readLocalPolicy,
  removeLocalCapability,
  removeLocalPath,
  resolveMachineCommand,
  samePath,
  sandboxLaunch,
  sandboxUnavailableMessage,
  setLocalAutoUpdateEnabled,
  setLocalCapability,
  setLocalCommandsEnabled
} from "./chunk-SACM57UX.js";
import "./chunk-DMQND47D.js";
import {
  windowsCommandLine
} from "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/execution-context/commands.ts
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync as readFileSync2,
  rmSync as rmSync2,
  unwatchFile,
  watchFile
} from "node:fs";
import { cpus, platform, totalmem } from "node:os";

// src/execution-context/daemon.ts
var maxHopSamples = 2e3;
function parseServerTimingDurations(header) {
  const durations = /* @__PURE__ */ new Map();
  for (const part of (header ?? "").split(",")) {
    const [rawName, ...params] = part.split(";");
    const name = rawName?.trim();
    if (!name || durations.has(name)) continue;
    const dur = params.map((param) => param.trim()).find((param) => param.startsWith("dur="));
    const value = Number(dur?.slice(4));
    if (Number.isFinite(value) && value >= 0) durations.set(name, value);
  }
  return durations;
}
var serverTopLevelPhases = [
  "auth",
  "authorize",
  "accountState",
  "write_lease",
  "operation"
];
function hopOperationKey(path, parts) {
  return (parts?.length && parts.every((part) => /^[\w@./:\x2D]+$/.test(part)) ? parts.join(".") : path).slice(0, ecpHopOpMaxLength);
}
function hopSample(response, base, timingHeader) {
  const transport = readHopTransportTiming(response);
  const header = response.headers.get(timingHeader);
  const timing = parseServerTimingDurations(header);
  const sample = {
    ...base,
    failed: !response.ok,
    newConnection: transport?.newConnection ?? false,
    connectMs: Math.round(transport?.connectMs ?? 0)
  };
  const exclusiveLease = timing.has("write_lease_exclusive");
  const phases = serverTopLevelPhases.filter(
    (name) => timing.has(name) && !(name === "operation" && timing.has("write_lease") && !exclusiveLease)
  );
  if (phases.length > 0) {
    sample.serverMs = phases.reduce((sum, name) => sum + timing.get(name), 0);
  }
  const named = {
    leaseMs: "lease",
    leaseSessionMs: "lease_session",
    accessMs: "run_access",
    dispatchMs: "dispatch",
    operationMs: "operation",
    writeLeaseMs: "write_lease",
    storageAuthorityMs: "storage_authority",
    storageLimitMs: "storage_limit",
    storageUsageMs: "storage_usage",
    storageUsageMeterMs: "storage_usage_meter",
    storageUsageInventoryMs: "storage_usage_inventory",
    storageInventorySqlMs: "storage_inventory_sql",
    storageInventoryRowsRead: "storage_inventory_rows_read",
    storageInventoryRetryCount: "storage_inventory_retries",
    storageInventoryD1RetryCount: "storage_inventory_d1_retries",
    storageInventoryBackoffMs: "storage_inventory_backoff",
    storageUsageProbeMs: "storage_usage_probe",
    storageSetRpcMs: "storage_set_rpc",
    storageSetSetupMs: "storage_set_setup",
    storageSetToDoEntryMs: "storage_set_to_do_entry",
    storageSetSqliteMs: "storage_set_sqlite",
    storageSetPostWriteMs: "storage_set_post_write"
  };
  for (const [key, name] of Object.entries(named)) {
    const value = timing.get(name);
    if (value !== void 0) sample[key] = value;
  }
  const region = header?.match(
    /(?:^|,)\s*storage_inventory_region;dur=0;desc="([^"]+)"/
  )?.[1];
  if (region && ecpStorageInventoryRegionPattern.test(region)) {
    sample.storageInventoryRegion = region;
  }
  const primary = timing.get("storage_inventory_primary");
  if (primary === 0 || primary === 1) {
    sample.storageInventoryPrimary = primary === 1;
  }
  if (sample.leaseMs !== void 0 && sample.leaseSessionMs !== void 0) {
    sample.leaseOutsideSessionMs = Math.max(
      0,
      sample.leaseMs - sample.leaseSessionMs
    );
  }
  const account = timing.get("accountState");
  const authAccount = timing.get("accountState_auth");
  if (account !== void 0 || authAccount !== void 0) {
    sample.accountStateMs = (account ?? 0) + (authAccount ?? 0);
  }
  return sample;
}
function percentile(values, fraction = 0.5) {
  if (values.length === 0) return void 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(
    sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]
  );
}
var hopSumFields = [
  "serverMs",
  "accountStateMs",
  "writeLeaseMs",
  "operationMs",
  "dispatchMs",
  "leaseMs"
];
var wireMs = (sample) => sample.serverMs === void 0 ? void 0 : Math.max(0, sample.ms - sample.serverMs);
function summarizeHopMedians(stats) {
  const samples = stats.samples ?? [];
  if (samples.length === 0) return {};
  const p50 = (pick) => percentile(
    samples.map(pick).filter((value) => value !== void 0)
  );
  const summary = {
    hopP50Ms: p50((sample) => sample.ms),
    hopMaxMs: Math.round(
      stats.maxMs ?? Math.max(...samples.map((sample) => sample.ms))
    ),
    hopNewConnections: stats.newConnections ?? 0,
    hopConnectMs: Math.round(stats.connectMs ?? 0),
    hopServerP50Ms: p50((sample) => sample.serverMs),
    hopWireP50Ms: p50(wireMs),
    hopLeaseP50Ms: p50((sample) => sample.leaseMs),
    hopLeaseSessionP50Ms: p50((sample) => sample.leaseSessionMs),
    hopAccessP50Ms: p50((sample) => sample.accessMs),
    hopAccountP50Ms: p50(
      (sample) => sample.accountStateMs ?? sample.writeLeaseMs
    ),
    hopAccountStateP50Ms: p50((sample) => sample.accountStateMs),
    hopWriteLeaseP50Ms: p50((sample) => sample.writeLeaseMs),
    hopOperationP50Ms: p50((sample) => sample.operationMs),
    hopDispatchP50Ms: p50((sample) => sample.dispatchMs)
  };
  return Object.fromEntries(
    Object.entries(summary).filter(([, value]) => value !== void 0)
  );
}
function operationSummary(op, samples) {
  const durations = samples.map((sample) => sample.ms);
  const sum = (field) => Math.round(
    samples.reduce((total, sample) => total + (sample[field] ?? 0), 0)
  );
  return {
    op,
    count: samples.length,
    totalMs: sum("ms"),
    p50Ms: percentile(durations) ?? 0,
    p95Ms: percentile(durations, 0.95) ?? 0,
    maxMs: Math.round(Math.max(...durations)),
    serverMs: sum("serverMs"),
    accountStateMs: sum("accountStateMs"),
    writeLeaseMs: sum("writeLeaseMs"),
    dispatchMs: sum("dispatchMs"),
    failed: samples.filter((sample) => sample.failed).length
  };
}
function summarizeHops(stats) {
  const samples = stats.samples ?? [];
  const groups = /* @__PURE__ */ new Map();
  for (const sample of samples) {
    const group = groups.get(sample.op) ?? [];
    group.push(sample);
    groups.set(sample.op, group);
  }
  const operations = [...groups.entries()].map(([op, group]) => operationSummary(op, group)).sort((a, b) => b.totalMs - a.totalMs || a.op.localeCompare(b.op));
  const hopOps = operations.slice(0, ecpHopOperationLimit);
  if (operations.length > ecpHopOperationLimit) {
    hopOps.push(
      operationSummary(
        "other",
        operations.slice(ecpHopOperationLimit).flatMap(({ op }) => groups.get(op))
      )
    );
  }
  const hopSlowest = [...samples, ...stats.slowestOverflow ?? []].sort((a, b) => b.ms - a.ms).slice(0, ecpSlowHopLimit).map(
    ({
      op,
      ms,
      atMs,
      serverMs,
      accountStateMs,
      writeLeaseMs,
      dispatchMs,
      leaseMs,
      newConnection,
      failed
    }) => ({
      op,
      ms: Math.round(ms),
      atMs: Math.round(atMs),
      serverMs,
      accountStateMs,
      writeLeaseMs,
      dispatchMs,
      leaseMs,
      newConnection,
      failed
    })
  );
  const sum = (field) => Math.round(stats.totals?.[field] ?? 0);
  return {
    ...summarizeHopMedians(stats),
    hopP95Ms: percentile(
      samples.map((sample) => sample.ms),
      0.95
    ),
    hopServerMs: sum("serverMs"),
    hopWireMs: Math.round(stats.wireMs ?? 0),
    hopAccountStateMs: sum("accountStateMs"),
    hopWriteLeaseMs: sum("writeLeaseMs"),
    hopOperationMs: sum("operationMs"),
    hopDispatchMs: sum("dispatchMs"),
    hopLeaseMs: sum("leaseMs"),
    hopReadCount: stats.readCount ?? 0,
    hopWriteCount: stats.writeCount ?? 0,
    hopFailedCount: stats.failedCount ?? 0,
    hopSamplesDropped: stats.count - samples.length,
    ...boundHopAttribution(hopOps, hopSlowest)
  };
}
function hopSummaryLogLine(runId, stats, daemonMs) {
  const summary = summarizeHopMedians(stats);
  const parts = [
    `Run ${runId} finished in ${daemonMs} ms: ${stats.count} hop(s), ${Math.round(stats.totalMs)} ms in hops`
  ];
  if (summary.hopP50Ms !== void 0) {
    parts.push(`p50 ${summary.hopP50Ms} ms, max ${summary.hopMaxMs} ms`);
    parts.push(
      `${summary.hopNewConnections} new connection(s) (${summary.hopConnectMs} ms connecting)`
    );
  }
  if (summary.hopServerP50Ms !== void 0) {
    parts.push(
      `Kody p50 ${summary.hopServerP50Ms} ms (lease ${summary.hopLeaseP50Ms ?? "-"} with ${summary.hopLeaseSessionP50Ms ?? "-"} in session, access ${summary.hopAccessP50Ms ?? "-"}, account ${summary.hopAccountP50Ms ?? "-"}, dispatch ${summary.hopDispatchP50Ms ?? "-"}), wire p50 ${summary.hopWireP50Ms} ms`
    );
  }
  const slowest = (stats.samples ?? []).reduce(
    (worst, sample) => !worst || sample.ms > worst.ms ? sample : worst,
    void 0
  );
  if (slowest && (stats.samples?.length ?? 0) > 1) {
    parts.push(
      `slowest ${Math.round(slowest.ms)} ms (Kody ${slowest.serverMs ?? "-"}, lease ${slowest.leaseMs ?? "-"}, ${slowest.newConnection === void 0 ? "no response" : slowest.newConnection ? "new connection" : "reused connection"})`
    );
  }
  return `${parts.join("; ")}.`;
}
function runScopedFetch(input) {
  const apiOrigin = new URL(input.apiUrl).origin;
  const base = input.fetchFn ?? capabilityProxyFetch();
  return async (resource, init) => {
    const request = new Request(resource, init);
    const signal = input.signal ? AbortSignal.any([input.signal, request.signal]) : request.signal;
    const url = new URL(request.url);
    if (url.origin !== apiOrigin)
      return (input.fetchFn ?? fetch)(request, { signal });
    const body = new Uint8Array(await request.arrayBuffer());
    const headers = {};
    request.headers.forEach((value, name) => {
      if (name !== "authorization") headers[name] = value;
    });
    const isCapabilityHop = url.pathname.startsWith("/v1/capability-proxy/");
    const isGatewayFetch = url.pathname === capabilityProxyGatewayFetchPath;
    const hopStartedAt = isCapabilityHop ? performance.now() : 0;
    const sendHop = () => signedFetch({
      apiUrl: input.apiUrl,
      ecid: input.ecid,
      privateKey: input.privateKey,
      method: request.method,
      pathAndQuery: `${url.pathname}${url.search}`,
      body,
      runId: input.runId,
      headers,
      fetchFn: base,
      signal
    });
    let response;
    try {
      const sendStartedAt = Date.now();
      try {
        response = await sendHop();
      } catch (error) {
        if (!isConnectTimeoutError(error) || signal.aborted) throw error;
        response = await sendHop();
      }
      if (url.pathname === `/${capabilityProxyCallPath}` && Date.now() - sendStartedAt > ecpHttpClockSkewMs && await isHopClockSkewRejection(response) && !signal.aborted) {
        response = await sendHop();
      }
      if (isGatewayFetch && response.headers.has(ecpGatewayHopTimingHeader)) {
        const headers2 = new Headers(response.headers);
        headers2.delete(ecpGatewayHopTimingHeader);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: headers2
        });
      }
      return response;
    } finally {
      if (isCapabilityHop && input.hopStats) {
        const ms = Math.max(0, performance.now() - hopStartedAt);
        input.hopStats.count += 1;
        input.hopStats.totalMs += ms;
        const stats = input.hopStats;
        const base2 = {
          op: hopOperationKey(
            url.pathname,
            init?.[capabilityProxyOperationPath]
          ),
          atMs: Math.max(0, hopStartedAt - (stats.startedAt ?? hopStartedAt)),
          ms,
          failed: true
        };
        const sample = response ? hopSample(
          response,
          base2,
          isGatewayFetch ? ecpGatewayHopTimingHeader : "server-timing"
        ) : base2;
        stats.maxMs = Math.max(stats.maxMs ?? 0, ms);
        if (sample.newConnection) {
          stats.newConnections = (stats.newConnections ?? 0) + 1;
          stats.connectMs = (stats.connectMs ?? 0) + (sample.connectMs ?? 0);
        }
        if (sample.failed) stats.failedCount = (stats.failedCount ?? 0) + 1;
        if (sample.writeLeaseMs !== void 0) {
          stats.writeCount = (stats.writeCount ?? 0) + 1;
        } else if (request.method === "GET" || sample.operationMs !== void 0) {
          stats.readCount = (stats.readCount ?? 0) + 1;
        }
        const totals = stats.totals ??= {};
        for (const field of hopSumFields) {
          totals[field] = (totals[field] ?? 0) + (sample[field] ?? 0);
        }
        stats.wireMs = (stats.wireMs ?? 0) + (wireMs(sample) ?? 0);
        const samples = stats.samples ??= [];
        stats.recording?.push(sample);
        if (samples.length < maxHopSamples) {
          samples.push(sample);
        } else {
          const slowest = stats.slowestOverflow ??= [];
          if (slowest.length < ecpSlowHopLimit || ms > slowest.at(-1).ms) {
            const at = slowest.findIndex((entry) => ms > entry.ms);
            slowest.splice(at === -1 ? slowest.length : at, 0, sample);
            if (slowest.length > ecpSlowHopLimit) slowest.pop();
          }
        }
      }
    }
  };
}
async function isHopClockSkewRejection(response) {
  if (response.status !== 401) return false;
  const body = await response.clone().json().catch(() => null);
  return body?.error?.code === "execution_context_lease_invalid" && body.error.details?.reason === "clock_skew";
}
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
function runRequestRefusal(request, apiUrl, now = Date.now()) {
  const origin = originOf(request.apiUrl);
  if (!origin || origin !== originOf(apiUrl)) return "grant_mismatch";
  if (now > request.acceptBy) return "deadline_passed";
  return null;
}
function daemonConnection() {
  return { connected: false, since: Date.now(), lastHeardAt: null };
}
var daemonControlFeature = "daemon-control";
var DaemonControlError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "DaemonControlError";
  }
  code;
};
function pauseOf(value) {
  const pause = value;
  return pause && typeof pause.at === "string" ? {
    at: pause.at,
    by: typeof pause.by === "string" ? pause.by : null,
    reason: typeof pause.reason === "string" ? pause.reason : null
  } : null;
}
function grantFsOf(grant) {
  const fs = grant?.fs;
  if (!Array.isArray(fs)) return [];
  return fs.filter(
    (entry) => typeof entry?.path === "string" && typeof entry?.mode === "string"
  );
}
var layerLabel = {
  server_grant: "server grant",
  credential_denylist: "credential denylist",
  local_policy: "local policy"
};
var welcomeTimeoutMs = 15e3;
var welcomeTimeoutCloseCode = 4e3;
var closeSettleMs = 5e3;
var hopRecordingDrainMs = 5e3;
var connectTicketTimeoutMs = 3e4;
var restartWhenOfflineMs = 30 * 6e4;
var offlineTurnCapMs = 2 * 6e4;
var heartbeatTimeoutCloseCode = 4001;
var frameRejectedCloseCode = 4008;
function heartbeatSetting(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value >= 1e3 && value <= 3e5 ? value : fallback;
}
function daemonRunState() {
  return {
    runs: /* @__PURE__ */ new Map(),
    executing: /* @__PURE__ */ new Map(),
    results: /* @__PURE__ */ new Map(),
    hostFs: emptyEffectiveFs,
    grantFs: [],
    report: null,
    buildLogs: /* @__PURE__ */ new Map(),
    sendBuildLog: null,
    welcomes: 0,
    maxConcurrent: ecpDefaultGrant.limits.maxConcurrent
  };
}
function pruneResults(state, now = Date.now()) {
  for (const [runId, result] of state.results) {
    if (result.expiresAt <= now) {
      state.results.delete(runId);
      state.buildLogs.delete(runId);
    }
  }
  return state.results.size;
}
async function runDaemonConnection(input, carried) {
  const state = carried ?? daemonRunState();
  const Socket = input.WebSocketImpl ?? globalThis.WebSocket;
  if (!Socket) {
    throw new Error(
      "This Node.js has no global WebSocket. Use Node 22.19 or newer."
    );
  }
  const ticketTimeout = AbortSignal.timeout(connectTicketTimeoutMs);
  const { ticket } = await requestConnectTicket({
    ...input,
    signal: input.signal ? AbortSignal.any([input.signal, ticketTimeout]) : ticketTimeout
  });
  if (input.signal?.aborted) {
    return { code: 1e3, reason: "shutdown" };
  }
  const url = new URL(`${executionContextsPath}/connect`, input.apiUrl);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.searchParams.set("ticket", ticket);
  const ws = new Socket(url.toString());
  let welcomed = false;
  let connectionEnded = false;
  const effectiveFsNow = async () => {
    if (!input.fs) return emptyEffectiveFs;
    try {
      return await input.fs.effective(state.grantFs);
    } catch (error) {
      input.log(
        `Host folders are off: ${error instanceof Error ? error.message : String(error)}`
      );
      return emptyEffectiveFs;
    }
  };
  const capabilities = () => {
    const base = Array.isArray(input.capabilities.features) ? input.capabilities.features : [];
    return {
      ...input.capabilities,
      ...input.extraCapabilities?.(),
      maxConcurrent: state.maxConcurrent,
      features: [
        ...base.filter(
          (feature) => feature !== "fs" && feature !== ecpSandboxFeature && feature !== ecpHostOperatorOnlyFeature && feature !== ecpTypeScriptSourceFeature && feature !== ecpPackageRuntimeStoreFeature
        ),
        ecpSandboxFeature,
        ecpHostOperatorOnlyFeature,
        ecpTypeScriptSourceFeature,
        ecpPackageRuntimeStoreFeature,
        ecpRunStartAckFeature,
        ecpCancelTimingFeature,
        ...input.control ? [daemonControlFeature] : [],
        ...fsFeatures(state.hostFs)
      ]
    };
  };
  const applyFs = async () => {
    if (!input.fs) return;
    const next = await effectiveFsNow();
    if (connectionEnded) return;
    state.hostFs = next;
    for (const mount of state.hostFs.mounts) {
      input.log(
        `Host folder ${mount.path} is available to runs (${mount.mode}).`
      );
    }
    for (const refusal of state.hostFs.refused) {
      input.log(
        `Host folder ${refusal.path} is not available: ${refusal.reason} (${layerLabel[refusal.layer]}).`
      );
    }
  };
  const refreshFs = async (before = JSON.stringify(capabilities())) => {
    await applyFs();
    const next = capabilities();
    if (welcomed && JSON.stringify(next) !== before) {
      await send("capabilities.update", { capabilities: next });
    }
  };
  const unsubscribeFs = input.fs?.onChange?.(() => {
    if (welcomed) void refreshFs().catch(() => {
    });
  });
  const serverKeys = new Map(input.serverKeys.map((key) => [key.kid, key]));
  let sid = "";
  let inSeq = 0;
  let outSeq = 0;
  const runs = state.runs;
  const applyLimits = (grant) => {
    const limit = grant?.limits?.maxConcurrent;
    const previous = state.maxConcurrent;
    state.maxConcurrent = typeof limit === "number" && Number.isFinite(limit) && limit >= 1 ? Math.min(ecpMaxConcurrentRunsCap, Math.floor(limit)) : ecpDefaultGrant.limits.maxConcurrent;
    if (input.activity) input.activity.maxConcurrent = state.maxConcurrent;
    const changed = state.maxConcurrent !== previous;
    if (state.welcomes === 0 || changed) {
      input.log(
        changed && state.welcomes > 0 ? `Kody changed max-concurrent from ${previous} to ${state.maxConcurrent}; taking at most ${state.maxConcurrent} run(s) at once now (${runs.size} in flight keep running).` : `Taking at most ${state.maxConcurrent} run(s) at once (max-concurrent from Kody).`
      );
    }
    return changed;
  };
  let outbound = Promise.resolve();
  let recordings = Promise.resolve();
  let sendingResults = 0;
  let uploadingRecordings = 0;
  let outboundFailed = false;
  const send = (t, body, re) => {
    const sent = outbound.then(async () => {
      if (outboundFailed) throw new Error("This connection already failed.");
      if (ws.readyState !== ws.OPEN)
        throw new Error("This connection is not open.");
      const payload = {
        v: 1,
        t,
        ec: input.ecid,
        sid,
        seq: outSeq + 1,
        ts: Date.now(),
        ...re === void 0 ? {} : { re },
        body
      };
      ws.send(
        await signFrame({
          privateKey: input.privateKey,
          kid: ecpContextKeyId,
          payload
        })
      );
      outSeq = payload.seq;
    });
    outbound = sent.catch(() => {
      if (t === "run.hops") return;
      if (outboundFailed) return;
      outboundFailed = true;
      closeSocket(4e3, "send failed");
    });
    return sent;
  };
  let grantEgress = ecpDefaultGrant.egress;
  const applyGrant = (grant) => {
    const egress = grant?.egress;
    if (egress && typeof egress.mode === "string") grantEgress = egress;
    input.hostCommands?.setGrantEnabled(
      grant?.commands?.enabled === true
    );
  };
  const reporter = async (finished) => {
    await send("command.finished", finished);
  };
  let rearmHeartbeat = null;
  const status = () => ({
    running: runs.size,
    maxConcurrent: state.maxConcurrent,
    acceptingRuns: !input.drainSignal?.aborted && runs.size < state.maxConcurrent
  });
  let closeWhenDrained = () => {
  };
  let closeSocket = (_code, _reason) => {
  };
  const sendBuildLog = (runId, offset, lines, upload) => {
    void send("run.log", {
      runId,
      offset,
      lines,
      ...upload ? { upload } : {}
    }).catch(() => {
    });
  };
  const reportResult = (runId) => {
    const result = state.results.get(runId);
    if (!result) return;
    sendingResults++;
    void send("run.result", result.body).then(() => send("status", status())).catch(() => {
    }).finally(() => {
      sendingResults--;
      if (!outboundFailed) closeWhenDrained();
    });
  };
  const releaseSlot = (run) => {
    const { runId } = run.request;
    if (runs.get(runId) !== run) return;
    runs.delete(runId);
    if (input.activity) input.activity.runs = runs.size;
  };
  const startRun = async (run) => {
    const startedAt = Date.now();
    const committedAt = run.committedAt ?? startedAt;
    let deadlineHit = false;
    const timer = setTimeout(
      () => {
        deadlineHit = true;
        run.abort.abort();
        releaseSlot(run);
      },
      Math.max(0, run.request.deadline - Date.now())
    );
    const hopStats = {
      count: 0,
      totalMs: 0,
      startedAt: performance.now(),
      ...run.request.hopRecordingExpiresAt !== void 0 ? { recording: [] } : {}
    };
    run.snapshotTiming = () => ({
      queueMs: startedAt - committedAt,
      setupMs: 0,
      executeMs: Date.now() - startedAt,
      hopCount: hopStats.count,
      hopMs: Math.round(hopStats.totalMs),
      ...summarizeHops(hopStats),
      daemonMs: Date.now() - committedAt
    });
    state.executing.set(run.request.runId, run);
    const { runId, source } = run.request;
    const output = source.kind === "publish-build" && source.streamOutput && !run.request.sharedRun ? contextBuildOutput(
      runId,
      source,
      (...args) => state.sendBuildLog?.(...args)
    ) : null;
    if (output) state.buildLogs.set(runId, output);
    let result;
    try {
      if (input.fs) state.hostFs = await effectiveFsNow();
      const operatorRun = run.request.sharedRun !== true;
      result = await input.execute({
        request: run.request,
        ...output ? { onBuildLog: output.line } : {},
        // A getter, so a grant.update or policy change narrows runs already in flight.
        ...input.fs && operatorRun ? { hostFs: () => state.hostFs } : {},
        signal: run.abort.signal,
        ...input.hostCommands ? { hostCommands: input.hostCommands } : {},
        egress: grantEgress,
        fetchFn: runScopedFetch({
          apiUrl: input.apiUrl,
          ecid: input.ecid,
          runId: run.request.runId,
          privateKey: input.privateKey,
          hopStats,
          signal: run.abort.signal,
          ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
        })
      });
    } catch (error) {
      result = {
        isError: true,
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : String(error)
          }
        ]
      };
    } finally {
      clearTimeout(timer);
      state.executing.delete(run.request.runId);
    }
    output?.finish(result.isError);
    const endedAt = Date.now();
    const { timing: executorTiming, ...outcome } = result;
    const resultBytes = new TextEncoder().encode(
      JSON.stringify(outcome)
    ).byteLength;
    const timing = {
      ...run.snapshotTiming(),
      setupMs: executorTiming?.setupMs ?? 0,
      ...executorTiming?.packageGraphMs !== void 0 ? {
        packageGraphMs: executorTiming.packageGraphMs,
        packageGraphCached: executorTiming.packageGraphCached === true,
        packageGraphCacheMiss: executorTiming.packageGraphCacheMiss
      } : {},
      executeMs: executorTiming?.executeMs ?? endedAt - startedAt,
      daemonMs: endedAt - committedAt
    };
    if (hopStats.count > 0) {
      input.log(hopSummaryLogLine(run.request.runId, hopStats, timing.daemonMs));
    }
    releaseSlot(run);
    state.results.set(run.request.runId, {
      body: {
        runId: run.request.runId,
        ...outcome,
        // The local deadline stopped it: a cancel, not a code error.
        ...deadlineHit && result.isError ? { cancelReason: "deadline" } : {},
        startedAt,
        endedAt,
        resultBytes,
        timing
      },
      expiresAt: run.request.deadline + ecpLostAfterDeadlineMs,
      ...hopStats.recording && run.request.hopRecordingExpiresAt !== void 0 ? {
        recording: {
          expiresAt: run.request.hopRecordingExpiresAt,
          samples: hopStats.recording
        }
      } : {}
    });
    state.report?.(run.request.runId);
  };
  const handle = async (frame, closing) => {
    const body = frame.body;
    const runId = typeof body.runId === "string" ? body.runId : "";
    switch (frame.t) {
      case "welcome":
        clearTimeout(welcomeTimer);
        applyGrant(body.grant);
        applyLimits(body.grant);
        if (input.pingMs === void 0 && input.pongTimeoutMs === void 0) {
          rearmHeartbeat?.(
            heartbeatSetting(body.pingMs, ecpPingIntervalMs),
            heartbeatSetting(body.pongTimeoutMs, ecpPongTimeoutMs)
          );
        }
        state.grantFs = grantFsOf(body.grant);
        await applyFs();
        input.onPaused?.(pauseOf(body.paused));
        welcomed = true;
        state.welcomes += 1;
        if (input.connection) {
          input.connection.connected = true;
          input.connection.since = Date.now();
        }
        await send("hello", {
          protocol: { min: ecpProtocolVersion, max: ecpProtocolVersion },
          client: input.client,
          capabilities: capabilities(),
          grantVersion: body.grantVersion,
          status: status(),
          // Kody ends committed runs this daemon no longer holds right away.
          // Finished ones count: their results follow as run.result.
          heldRuns: [
            ...[...runs.values()].filter((run) => run.committed).map((run) => run.request.runId),
            ...pruneResults(state) > 0 ? state.results.keys() : []
          ],
          pendingResults: []
        });
        if (!connectionEnded) {
          input.hostCommands?.setReporter(reporter);
          state.sendBuildLog = sendBuildLog;
          for (const log of state.buildLogs.values()) log.replay();
          state.report = reportResult;
          for (const queued of state.results.keys()) reportResult(queued);
        }
        input.log("Connected. Waiting for runs.");
        return;
      case "run.result.ack": {
        const recording = state.results.get(runId)?.recording;
        state.results.delete(runId);
        state.buildLogs.delete(runId);
        if (recording) {
          uploadingRecordings++;
          recordings = recordings.then(async () => {
            for (let offset = 0; offset <= recording.samples.length; offset += ecpHopRecordingChunkSize) {
              await new Promise((resolve) => setTimeout(resolve, 50));
              if (Date.now() >= recording.expiresAt || connectionEnded) return;
              const samples = recording.samples.slice(offset, offset + ecpHopRecordingChunkSize).map(
                ({
                  failed: _failed,
                  newConnection: _newConnection,
                  ...sample
                }) => sample
              );
              const done = offset + samples.length === recording.samples.length;
              await send("run.hops", {
                runId,
                expiresAt: recording.expiresAt,
                offset,
                samples,
                done
              });
              if (done) return;
            }
          }).catch(() => input.log("Hop recording upload did not finish.")).finally(() => {
            uploadingRecordings--;
            closeWhenDrained();
          });
        }
        return;
      }
      case "run.request": {
        const request = body;
        if (input.drainSignal?.aborted || runs.size >= state.maxConcurrent || runs.has(runId)) {
          await send("run.reject", { runId, code: "busy" }, frame.seq);
          return;
        }
        const refusal = runRequestRefusal(request, input.apiUrl);
        if (refusal) {
          await send("run.reject", { runId, code: refusal }, frame.seq);
          return;
        }
        const run = {
          request,
          abort: new AbortController(),
          committed: false
        };
        runs.set(runId, run);
        if (input.activity) input.activity.runs = runs.size;
        await send("run.accept", { runId }, frame.seq);
        return;
      }
      case "run.commit":
      case "run.start": {
        const run = runs.get(runId);
        if (!run || run.committed) return;
        if (frame.t === "run.commit" && body.startAck === true) {
          if (!closing) await send("run.ready", { runId }, frame.seq);
          return;
        }
        run.committed = true;
        run.committedAt = Date.now();
        input.log(
          `Running ${runId} for ${run.request.requestedBy.handle ?? run.request.requestedBy.userId}.`
        );
        void startRun(run).catch(
          (error) => input.log(`Run ${runId} could not finish: ${String(error)}`)
        );
        return;
      }
      case "run.abort":
      case "run.cancel": {
        const run = runs.get(runId) ?? state.executing.get(runId);
        if (frame.t === "run.abort" && run?.committed) return;
        run?.abort.abort();
        if (run) releaseSlot(run);
        if (frame.t === "run.cancel" && !closing)
          await send(
            "run.cancel.ack",
            {
              runId,
              timing: state.results.get(runId)?.body.timing ?? run?.snapshotTiming?.()
            },
            frame.seq
          );
        return;
      }
      case "grant.update": {
        applyGrant(body.grant);
        state.grantFs = grantFsOf(body.grant);
        const before = JSON.stringify(capabilities());
        const limitsChanged = applyLimits(body.grant);
        if (closing) return applyFs();
        await refreshFs(before);
        await send("grant.ack", { grantVersion: body.grantVersion }, frame.seq);
        if (limitsChanged) await send("status", status());
        return;
      }
      case "state.update":
        input.onPaused?.(pauseOf(body.paused));
        return;
      case "control.request": {
        const id = typeof body.id === "string" ? body.id : "";
        const op = typeof body.op === "string" ? body.op : "";
        const args = body.args && typeof body.args === "object" ? body.args : {};
        const control = input.control;
        const re = frame.seq;
        void (async () => {
          try {
            if (!control) {
              throw new DaemonControlError(
                "daemon_outdated",
                "This daemon does not take remote control requests."
              );
            }
            const data = await control(op, args);
            await send("control.result", { id, ok: true, data }, re);
          } catch (error) {
            await send(
              "control.result",
              {
                id,
                ok: false,
                code: error instanceof DaemonControlError ? error.code : "daemon_control_failed",
                message: error instanceof Error ? error.message : String(error)
              },
              re
            ).catch(() => {
            });
          }
        })();
        return;
      }
      case "revoke":
        input.log(
          `This context was revoked (${String(body.reason ?? "revoked")}).`
        );
        closeSocket(1e3, "revoked");
        return;
      case "error":
        input.log(`Kody: ${String(body.code)} ${String(body.message ?? "")}`);
        return;
      default:
        return;
    }
  };
  const timeoutMs = input.welcomeTimeoutMs ?? welcomeTimeoutMs;
  let welcomeTimer;
  return await new Promise((resolve) => {
    let lastInboundAt = Date.now();
    let ping;
    let pongTimer;
    const armHeartbeat = (pingMs, pongTimeoutMs) => {
      clearInterval(ping);
      const sendPing = () => {
        if (settled || settleTimer || pongTimer) return;
        if (ws.readyState === ws.CONNECTING) return;
        if (ws.readyState !== ws.OPEN) {
          input.log(
            "The connection to Kody stopped without a close event. Closing and reconnecting."
          );
          closeAndSettle(heartbeatTimeoutCloseCode, "socket stalled closing");
          return;
        }
        const sentAt = Date.now();
        try {
          ws.send(ecpPingFrame);
        } catch {
          closeAndSettle(heartbeatTimeoutCloseCode, "heartbeat send failed");
          return;
        }
        pongTimer = setTimeout(() => {
          setImmediate(() => {
            pongTimer = void 0;
            if (settled || lastInboundAt >= sentAt) return;
            const stalledMs = Date.now() - sentAt - pongTimeoutMs;
            if (stalledMs > pongTimeoutMs) {
              input.log(
                `This machine was asleep or stalled for about ${Math.round(stalledMs / 1e3)}s. Pinging Kody again before deciding the connection is dead.`
              );
              sendPing();
              return;
            }
            input.log(
              `Kody did not answer a ping within ${Math.round(pongTimeoutMs / 1e3)}s, so the connection is dead. Closing and reconnecting.`
            );
            closeAndSettle(heartbeatTimeoutCloseCode, "heartbeat timeout");
          });
        }, pongTimeoutMs);
      };
      ping = setInterval(sendPing, pingMs);
    };
    rearmHeartbeat = armHeartbeat;
    armHeartbeat(
      input.pingMs ?? ecpPingIntervalMs,
      input.pongTimeoutMs ?? ecpPongTimeoutMs
    );
    let settled = false;
    let settleTimer;
    let inbound = Promise.resolve();
    let drainFinalFrames = false;
    let revoked = false;
    let recordingDrainTimer;
    let recordingDrainExpired = false;
    const finish = (code, reason) => {
      if (settled) return;
      settled = true;
      connectionEnded = true;
      input.hostCommands?.clearReporter(reporter);
      clearInterval(ping);
      clearTimeout(pongTimer);
      clearTimeout(welcomeTimer);
      clearTimeout(settleTimer);
      clearTimeout(recordingDrainTimer);
      clearInterval(holdTimer);
      unsubscribeFs?.();
      input.signal?.removeEventListener("abort", shutdown);
      input.drainSignal?.removeEventListener("abort", drain);
      if (state.report === reportResult) state.report = null;
      if (state.sendBuildLog === sendBuildLog) state.sendBuildLog = null;
      for (const run of runs.values()) {
        if (!run.committed || !carried || input.signal?.aborted) {
          run.abort.abort();
        }
        if (!run.committed) releaseSlot(run);
      }
      if (input.activity) input.activity.runs = runs.size;
      if (input.connection?.connected) {
        input.connection.connected = false;
        input.connection.since = Date.now();
      }
      resolve(revoked ? { code: 1e3, reason: "revoked" } : { code, reason });
    };
    const beginClose = (code, reason) => {
      if (reason === "revoked") revoked = true;
      if (!settleTimer) {
        drainFinalFrames = !!carried && [...runs.values()].some((run) => !run.committed);
        settleTimer = setTimeout(
          () => finish(code, reason),
          input.closeSettleMs ?? closeSettleMs
        );
      }
      if (code === frameRejectedCloseCode || reason === "shutdown" || reason === "revoked" || reason === "replaced") {
        drainFinalFrames = false;
      }
    };
    const closeAndSettle = (code, reason) => {
      if (settled) return;
      beginClose(code, reason);
      try {
        ws.close(code, reason);
      } catch {
      }
    };
    closeSocket = closeAndSettle;
    welcomeTimer = setTimeout(() => {
      input.log(
        `Kody did not send a welcome frame within ${Math.round(timeoutMs / 1e3)}s, so this context cannot come online. Closing and retrying.`
      );
      closeAndSettle(welcomeTimeoutCloseCode, "welcome timeout");
    }, timeoutMs);
    const shutdown = () => closeAndSettle(1e3, "shutdown");
    if (input.signal?.aborted) shutdown();
    input.signal?.addEventListener("abort", shutdown, { once: true });
    let holdTimer;
    closeWhenDrained = () => {
      if (settled || outboundFailed || !input.drainSignal?.aborted) return;
      if ([...runs.values()].some((run) => run.committed)) return;
      if (state.executing.size > 0 || sendingResults > 0) return;
      if (!welcomed && pruneResults(state) > 0) return;
      if (input.drainHold?.()) {
        holdTimer ??= setInterval(
          () => closeWhenDrained(),
          input.drainHoldPollMs ?? 5e3
        );
        return;
      }
      if (!recordingDrainExpired && (uploadingRecordings > 0 || [...state.results.values()].some(
        (result) => result.recording && result.recording.expiresAt > Date.now()
      ))) {
        recordingDrainTimer ??= setTimeout(() => {
          recordingDrainExpired = true;
          closeWhenDrained();
        }, hopRecordingDrainMs);
        return;
      }
      closeAndSettle(1e3, "shutdown");
    };
    const drain = () => {
      input.log(
        runs.size > 0 ? `Stopping after ${runs.size} run(s) in flight finish. New runs go to the next context in the chain.` : "Stopping."
      );
      if (welcomed) void send("status", status()).catch(() => {
      });
      closeWhenDrained();
    };
    if (input.drainSignal?.aborted) drain();
    else input.drainSignal?.addEventListener("abort", drain, { once: true });
    const rejectFrame = (code) => {
      input.log(
        `Kody sent a frame that failed verification (${code}). Closing and reconnecting.`
      );
      closeAndSettle(frameRejectedCloseCode, code);
    };
    ws.addEventListener("message", (event) => {
      if (settled || settleTimer || input.signal?.aborted) return;
      lastInboundAt = Date.now();
      if (input.connection) input.connection.lastHeardAt = lastInboundAt;
      const text = typeof event.data === "string" ? event.data : "";
      inbound = inbound.then(() => onMessage(text)).catch((error) => input.log(`Frame error: ${String(error)}`));
    });
    const ignoreInbound = () => settled || input.signal?.aborted || settleTimer && (!drainFinalFrames || input.drainSignal?.aborted);
    const onMessage = async (text) => {
      if (ignoreInbound()) return;
      const classified = classifyFrameText(text);
      if (classified.kind !== "frame") return;
      const key = serverKeys.get(classified.envelope.k);
      if (!key) {
        rejectFrame("unknown_server_key");
        return;
      }
      if (!sid) {
        sid = peekSid(classified.envelope.p);
      }
      const verified = await verifyFrame({
        envelope: classified.envelope,
        publicKey: await importEd25519PublicKey(publishedKeyJwk(key)),
        expect: { ec: input.ecid, sid, lastSeq: inSeq },
        now: Date.now()
      });
      if (ignoreInbound()) return;
      if (!verified.ok) {
        rejectFrame(verified.code);
        return;
      }
      inSeq = verified.frame.seq;
      if (settleTimer && verified.frame.t !== "run.commit" && verified.frame.t !== "run.start" && verified.frame.t !== "run.abort" && verified.frame.t !== "run.cancel" && verified.frame.t !== "grant.update" && verified.frame.t !== "revoke")
        return;
      await handle(verified.frame, !!settleTimer);
    };
    ws.addEventListener("close", ({ code, reason }) => {
      if (settled) return;
      beginClose(code, reason);
      if (ignoreInbound()) return finish(code, reason);
      void inbound.then(() => finish(code, reason));
    });
  });
}
function peekSid(p) {
  try {
    const decoded = decodeEnvelopePayload(p);
    return decoded?.t === "welcome" && typeof decoded.body?.sid === "string" ? decoded.body.sid : "";
  } catch {
    return "";
  }
}
async function runDaemon(input) {
  const state = daemonRunState();
  const unsubscribeFs = input.fs?.onChange?.(() => {
    if (state.report || !input.fs) return;
    void input.fs.effective(state.grantFs).then(
      (next) => {
        state.hostFs = next;
      },
      () => {
        state.hostFs = emptyEffectiveFs;
      }
    );
  });
  try {
    return await reconnectLoop(input, state);
  } finally {
    unsubscribeFs?.();
    for (const run of state.runs.values()) run.abort.abort();
  }
}
async function reconnectLoop(input, state) {
  let attempt = 0;
  let offlineMs = 0;
  const maxOfflineMs = input.maxOfflineMs ?? Number.POSITIVE_INFINITY;
  const holding = () => state.runs.size > 0 || state.executing.size > 0 || pruneResults(state) > 0 || input.drainSignal?.aborted && input.drainHold?.();
  const stopping = () => input.signal?.aborted || input.drainSignal?.aborted && !holding();
  while (!stopping()) {
    const startedAt = Date.now();
    const welcomesBefore = state.welcomes;
    try {
      const closed = await runDaemonConnection(input, state);
      if (closed.reason === "revoked") return "revoked";
      if (input.drainSignal?.aborted && closed.reason === "shutdown") {
        return "shutdown";
      }
      if (stopping()) return "shutdown";
      if (closed.code === 1012 && closed.reason === "replaced") {
        return "replaced";
      }
      input.log(
        `Disconnected (${closed.code}${closed.reason ? ` ${closed.reason}` : ""}). Reconnecting.`
      );
      if (state.runs.size > 0) {
        input.log(
          `${state.runs.size} run(s) in flight keep running and report over the next connection.`
        );
      }
    } catch (error) {
      if (stopping()) return "shutdown";
      if (isPermanentContextRefusal(error)) {
        input.log(
          `Kody refused this context: ${error instanceof Error ? error.message : String(error)} Stopping for good.`
        );
        return error.reason === "revoked" ? "revoked" : "unknown_context";
      }
      input.log(
        `Connect failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (Date.now() - startedAt > 6e4) attempt = 0;
    attempt += 1;
    const delay = Math.min(6e4, 1e3 * 2 ** Math.min(attempt, 6)) * (0.5 + Math.random() / 2);
    offlineMs = state.welcomes > welcomesBefore ? 0 : offlineMs + Math.min(offlineTurnCapMs, Date.now() - startedAt) + delay;
    if (offlineMs >= maxOfflineMs && !holding()) {
      input.log(
        `No working connection to Kody for about ${Math.round(offlineMs / 6e4)} minutes. Exiting so the service manager or container restarts kody.`
      );
      return "unreachable";
    }
    await abortableDelay(
      delay,
      input.drainSignal && !holding() ? AbortSignal.any(
        [input.signal, input.drainSignal].filter(
          (signal) => signal !== void 0
        )
      ) : input.signal
    );
  }
  return "shutdown";
}
function abortableDelay(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

// ../shared/src/state-machine.ts
import {
  transition
} from "xstate";
var IllegalStateTransitionError = class extends Error {
  machine;
  from;
  event;
  constructor(machine, from, target) {
    super(`Illegal transition in ${machine}: ${from} on ${target.type}`);
    this.name = "IllegalStateTransitionError";
    this.machine = machine;
    this.from = from;
    this.event = target.type;
  }
};
function statesOf(machine) {
  return Object.keys(machine.states);
}
function isState(machine, value) {
  return typeof value === "string" && Object.hasOwn(machine.states, value);
}
function parseState(machine, value) {
  if (!isState(machine, value))
    throw new Error(
      `${machine.id}: expected one of ${statesOf(machine).join(", ")}, got ${String(value)}`
    );
  return value;
}
function resolveLifecycleState(machine, from, context) {
  parseState(machine, from);
  if (context === void 0 && typeof machine.config.context === "function")
    throw new Error(`${machine.id}: provide context for a context initializer`);
  return machine.resolveState({
    value: from,
    context: context ?? machine.config.context ?? {}
  });
}
function nextState(machine, from, event, context) {
  if (!isState(machine, from))
    throw new IllegalStateTransitionError(machine.id, from, event);
  const snapshot = resolveLifecycleState(machine, from, context);
  if (!snapshot.can(event))
    throw new IllegalStateTransitionError(machine.id, from, event);
  const runtime = machine;
  const [next] = transition(runtime, snapshot, event);
  return parseState(machine, next.value);
}

// src/execution-context/host-command-state.ts
import { setup, types } from "xstate";
var hostCommandState = setup({
  schemas: {
    events: {
      TIMEOUT: types(),
      SPAWN_ERROR: types(),
      EXIT: types(),
      KILL: types()
    }
  }
}).createMachine({
  id: "host_background_command.state",
  description: "Background commands exit, time out, kill or fail; a spawn error can finish a command already stopped by timeout or kill.",
  initial: "running",
  states: {
    running: {
      on: {
        TIMEOUT: { target: "timed_out" },
        SPAWN_ERROR: { target: "failed" },
        EXIT: { target: "exited" },
        KILL: { target: "killed" }
      }
    },
    exited: { type: "final" },
    killed: { on: { SPAWN_ERROR: { target: "failed" } } },
    timed_out: { on: { SPAWN_ERROR: { target: "failed" } } },
    failed: { type: "final" }
  }
});

// src/execution-context/host-commands.ts
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute as isAbsolute2 } from "node:path";
var HostCommandError = class extends Error {
  constructor(code, message) {
    super(`${message} (${code})`);
    this.code = code;
    this.name = "HostCommandError";
  }
  code;
};
function shellOperatorOnlyError() {
  return new HostCommandError(
    "execution_context_command_not_granted",
    "Shell commands run only for this machine's operator. A command the operator shared with you runs by name: kody.command.run({ capability, args })."
  );
}
var hostCommandLimits = {
  foregroundDefaultTimeoutMs: 6e4,
  foregroundMaxTimeoutMs: 15 * 6e4,
  backgroundDefaultTimeoutMs: 2 * 60 * 6e4,
  backgroundMaxTimeoutMs: 24 * 60 * 6e4,
  defaultOutputBytes: 256 * 1024,
  maxOutputBytes: 4 * 1024 * 1024,
  backgroundBufferBytes: 4 * 1024 * 1024,
  maxOutputReadBytes: 1024 * 1024,
  maxBackgroundJobs: 16,
  keepFinishedJobsMs: 60 * 6e4,
  maxCommandChars: 64 * 1024,
  maxStdinBytes: 5 * 1024 * 1024
};
var OutputBuffer = class {
  constructor(capacity) {
    this.capacity = capacity;
  }
  capacity;
  #chunks = [];
  #size = 0;
  /** Bytes ever written. */
  total = 0;
  get dropped() {
    return this.total - this.#size;
  }
  write(chunk) {
    this.total += chunk.length;
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    while (this.#size > this.capacity && this.#chunks.length > 0) {
      const head = this.#chunks[0];
      const over = this.#size - this.capacity;
      if (head.length <= over) {
        this.#chunks.shift();
        this.#size -= head.length;
      } else {
        this.#chunks[0] = head.subarray(over);
        this.#size -= over;
      }
    }
  }
  /** Bytes from absolute `offset` (clamped to what is still kept). */
  read(offset, maxBytes, complete) {
    const bytes = Buffer.concat(this.#chunks);
    const all = complete ? bytes : bytes.subarray(0, utf8CompleteEnd(bytes));
    let start = Math.max(offset, this.dropped);
    while (start - this.dropped < all.length && start > offset && isUtf8Continuation(all[start - this.dropped]))
      start++;
    let end = Math.min(start - this.dropped + maxBytes, all.length);
    if (end < all.length && isUtf8Continuation(all[end])) {
      let back = end;
      while (back > start - this.dropped && isUtf8Continuation(all[back]))
        back--;
      if (back > start - this.dropped) end = back;
      else {
        while (end < all.length && isUtf8Continuation(all[end])) end++;
      }
    }
    const slice = all.subarray(start - this.dropped, end);
    return {
      text: slice.toString("utf8"),
      from: start,
      next: start + slice.length,
      skipped: start - offset
    };
  }
  text() {
    return Buffer.concat(this.#chunks).toString("utf8");
  }
};
function jobScope(run) {
  return run.sandbox === "required" ? run.requesterOrgId ?? "" : null;
}
function ownsJob(job, run) {
  return job.ownerUserId === run.requesterUserId && job.scope === jobScope(run);
}
function newCommandId() {
  return `cmd_${randomBytes(9).toString("base64url")}`;
}
function clampInt(value, fallback, max, min = 1) {
  if (value === void 0 || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HostCommandError(
      "invalid_request",
      `Expected a number, got ${typeof value}.`
    );
  }
  return Math.min(Math.max(Math.floor(value), min), max);
}
function isUtf8Continuation(byte) {
  return (byte & 192) === 128;
}
function utf8CompleteEnd(bytes) {
  let start = bytes.length - 1;
  while (start >= Math.max(0, bytes.length - 3) && isUtf8Continuation(bytes[start]))
    start--;
  const lead = bytes[start];
  if (lead === void 0 || lead < 194 || lead > 244) return bytes.length;
  const width = lead < 224 ? 2 : lead < 240 ? 3 : 4;
  if (bytes.length - start >= width) return bytes.length;
  const second = bytes[start + 1];
  if (second !== void 0 && (lead === 224 && second < 160 || lead === 237 && second > 159 || lead === 240 && second < 144 || lead === 244 && second > 143))
    return bytes.length;
  return start;
}
function shellFor(env) {
  const shell = env.SHELL;
  return shell && isAbsolute2(shell) ? shell : "/bin/sh";
}
function killTree(child, signal) {
  if (child.pid === void 0) return;
  if (process.platform === "win32") {
    void killWindowsTree(child.pid, {
      leaderExited: child.exitCode !== null || child.signalCode !== null
    });
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
    }
  }
}
function signalRemainingGroup(pid, signal) {
  if (process.platform === "win32" || !pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code !== "ESRCH") return false;
  }
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
}
function forceStop(job) {
  const pending = job.escalation;
  if (pending) {
    clearTimeout(pending.timer);
    delete job.escalation;
  }
  if (!job.closed) killTree(job.child, "SIGKILL");
  else if (pending) signalRemainingGroup(job.pid, "SIGKILL");
  pending?.afterClose?.();
}
function stoppedOutcome(outcome, stoppedByKody) {
  if (!stoppedByKody || process.platform !== "win32") return outcome;
  return { ...outcome, code: null, signal: outcome.signal ?? "SIGKILL" };
}
var namedCommandFields = /* @__PURE__ */ new Set([
  "capability",
  "args",
  "timeoutMs",
  "maxOutputBytes"
]);
function namedCapability(input) {
  const capability = typeof input === "object" && input !== null && !Array.isArray(input) ? input.capability : void 0;
  return capability === void 0 ? null : { capability };
}
function inheritedCommandEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !/^KODY_/i.test(key))
  );
}
var HostCommands = class {
  #jobs = /* @__PURE__ */ new Map();
  #onFinished = null;
  /** Finishes that could not be sent yet (no live connection); sent on the next reporter. */
  #unreported = [];
  #foreground = /* @__PURE__ */ new Map();
  #pendingStarts = 0;
  #stopping = false;
  #localEnabled;
  /** The server grant's commands flag (off from website/API/CLI). */
  #grantEnabled = false;
  #platform;
  #deniedPaths;
  #namedCommand;
  #log;
  #sandbox;
  constructor(options = {}) {
    this.#namedCommand = options.namedCommand;
    this.#log = options.log ?? (() => {
    });
    this.#sandbox = options.sandbox;
    this.#localEnabled = options.localEnabled === true;
    this.#platform = options.platform ?? process.platform;
    this.#deniedPaths = options.deniedPaths ?? credentialDenylist();
  }
  /** Both layers allow commands. */
  get enabled() {
    return this.#localEnabled && this.#grantEnabled;
  }
  // Turning the shell off ends shell commands. Named commands do not depend on it.
  setLocalEnabled(enabled) {
    this.#localEnabled = enabled;
    if (!enabled) this.killAll("commands_off");
  }
  setGrantEnabled(enabled) {
    this.#grantEnabled = enabled;
    if (!enabled) this.killAll("commands_off");
  }
  /** Clears the reporter if it is still `report` (a newer connection may own it). */
  clearReporter(report) {
    if (this.#onFinished === report) this.#onFinished = null;
  }
  setReporter(report) {
    this.#onFinished = report;
    if (!report) return;
    const queued = this.#unreported.splice(0);
    for (const finished of queued) this.#report(finished);
  }
  /** Throws the denial a run sees when it may not run commands here. */
  assertAvailable() {
    if (!this.#localEnabled) {
      throw new HostCommandError(
        "execution_context_commands_off",
        "Host commands are off on this machine: its owner has not opted in. Turn them on on the machine with `kody context commands on` or the Kody desktop app (Machine > Allow commands)."
      );
    }
    if (!this.#grantEnabled) {
      throw new HostCommandError(
        "execution_context_commands_off",
        "Host commands were turned off for this machine (from the website, API or CLI). Its owner turns them back on on the machine with `kody context commands on` or the Kody desktop app."
      );
    }
  }
  /** Dispatches one `kody.command.<name>(args)` call from a run. */
  async call(name, args, run) {
    const named = name === "run" || name === "start" ? namedCapability(args) !== null : name === "list" ? true : await this.#authorizeNamedJob(name, args, run);
    if (!named) {
      if (run.namedOnly) throw shellOperatorOnlyError();
      this.assertAvailable();
      if (name === "status" || name === "output" || name === "kill") {
        await run.authorize({ lifecycle: name });
        this.assertAvailable();
      }
    }
    switch (name) {
      case "run":
        return await this.run(args, run);
      case "start":
        return await this.start(args, run);
      case "status":
        return this.status(args, run);
      case "output":
        return this.output(args, run);
      case "kill":
        return this.kill(args, run);
      case "list":
        return await this.#list(run);
      default:
        throw new HostCommandError(
          "invalid_request",
          `Unknown kody.command.${name}. Use run, start, status, output, kill or list.`
        );
    }
  }
  #ownJobs(run) {
    return [...this.#jobs.values()].filter((job) => ownsJob(job, run));
  }
  /**
   * A lifecycle call on the caller's own named-command job is authorized
   * against that command, so it works with the shell off.
   */
  async #authorizeNamedJob(name, args, run) {
    if (name !== "status" && name !== "output" && name !== "kill") return false;
    const id = typeof args === "string" ? args : args?.commandId;
    const job = typeof id === "string" ? this.#jobs.get(id) : void 0;
    if (!job?.capability || !ownsJob(job, run)) {
      return false;
    }
    await run.authorize({ lifecycle: name, capability: job.capability });
    return true;
  }
  /**
   * `list` for a caller the shell rules refuse: their named-command jobs,
   * each command authorized on its own, so a command that was removed or is
   * no longer granted hides only its own jobs. Null when none is allowed.
   */
  async #allowedNamedJobs(run) {
    const allowed = /* @__PURE__ */ new Set();
    const capabilities = new Set(
      this.#ownJobs(run).flatMap(
        (job) => job.capability ? [job.capability] : []
      )
    );
    for (const capability of capabilities) {
      await run.authorize({ lifecycle: "list", capability }).then(
        () => allowed.add(capability),
        () => {
        }
      );
    }
    return allowed.size > 0 ? allowed : null;
  }
  async #list(run) {
    try {
      if (run.namedOnly) throw shellOperatorOnlyError();
      this.assertAvailable();
      await run.authorize({ lifecycle: "list" });
      this.assertAvailable();
    } catch (error) {
      const allowed = await this.#allowedNamedJobs(run);
      if (!allowed) throw error;
      return this.list(run, { capabilities: allowed });
    }
    return this.list(run);
  }
  async #prepareNamed(spec, background, namedOnly) {
    const name = spec.capability;
    if (typeof name !== "string" || name.length === 0) {
      throw new HostCommandError(
        "invalid_request",
        "`capability` is the name of a command this machine defines."
      );
    }
    const extra = Object.keys(spec).filter(
      (key) => !namedCommandFields.has(key)
    );
    if (extra.length > 0) {
      throw new HostCommandError(
        "invalid_request",
        `A named command takes \`args\`, \`timeoutMs\` and \`maxOutputBytes\` only. The machine's definition sets the rest, so remove ${extra.map((key) => `\`${key}\``).join(", ")}.`
      );
    }
    const definition = await this.#namedCommand?.(name);
    if (!definition) {
      throw new HostCommandError(
        "machine_capability_off",
        `This machine defines no command named "${name}". Its owner defines one on the machine with \`kody context capability add command <file.json>\`; \`kody context capability list\` shows what is defined.`
      );
    }
    const args = spec.args ?? [];
    let resolved;
    try {
      resolved = resolveMachineCommand(definition, args);
    } catch (error) {
      if (error instanceof MachineCapabilityError) {
        throw new HostCommandError(
          error.code === "machine_command_args_refused" ? error.code : "invalid_request",
          error.message
        );
      }
      throw error;
    }
    if (background && !resolved.background) {
      throw new HostCommandError(
        "invalid_request",
        `Command "${name}" does not run in the background on this machine. Use kody.command.run.`
      );
    }
    const cwd = resolved.cwd ?? homedir();
    const cwdStat = await stat(cwd).catch(() => null);
    if (!cwdStat?.isDirectory()) {
      throw new HostCommandError(
        "invalid_request",
        `The folder command "${name}" runs in is missing on this machine. Its owner fixes the definition's "cwd".`
      );
    }
    const maxTimeoutMs = Math.min(
      resolved.timeoutMs,
      background ? hostCommandLimits.backgroundMaxTimeoutMs : hostCommandLimits.foregroundMaxTimeoutMs
    );
    const env = inheritedCommandEnv();
    const callerArgs = args;
    let launch;
    if (this.#platform !== "win32") {
      launch = { file: resolved.file, argv: resolved.args, verbatim: false };
    } else {
      const resolvedFile = resolveWindowsExecutable(resolved.file, env) ?? resolved.file;
      if (namedOnly && isWindowsBatchFile(resolvedFile) && !machineCommandArgsSafeForWindowsBatch(definition, callerArgs)) {
        throw new HostCommandError(
          "machine_command_args_refused",
          `Command "${name}" targets a Windows batch file (.cmd/.bat), so non-operator runs only allow pattern arguments made of letters, digits and . _ - / \\ : = @ + ,. The machine's owner should point this command's "exec" at the real executable instead of a .cmd/.bat shim.`
        );
      }
      try {
        launch = windowsFileLaunch(resolvedFile, resolved.args, env);
      } catch (error) {
        if (error instanceof WindowsCommandError) {
          throw new HostCommandError("invalid_request", error.message);
        }
        throw error;
      }
    }
    return {
      // The name and the caller's arguments: the executable path stays here.
      display: [name, ...callerArgs].join(" "),
      cwd,
      shownCwd: "",
      named: { capability: name, args: callerArgs },
      ...definition.sandbox !== void 0 ? { sandboxDeclaration: definition.sandbox } : {},
      programPaths: definition.exec,
      extraEnv: {},
      cwdGiven: true,
      env,
      envKeys: [],
      stdin: void 0,
      timeoutMs: clampInt(
        spec.timeoutMs,
        maxTimeoutMs,
        maxTimeoutMs,
        Math.min(background ? 1e3 : 100, maxTimeoutMs)
      ),
      maxOutputBytes: clampInt(
        spec.maxOutputBytes,
        hostCommandLimits.defaultOutputBytes,
        hostCommandLimits.maxOutputBytes,
        1024
      ),
      file: launch.file,
      argv: launch.argv,
      verbatim: launch.verbatim
    };
  }
  async #prepare(input, background, namedOnly) {
    if (namedCapability(input)) {
      return await this.#prepareNamed(
        input,
        background,
        namedOnly
      );
    }
    const raw = typeof input === "string" ? { command: input } : input;
    const spec = raw ?? {};
    if (typeof spec !== "object" || Array.isArray(spec)) {
      throw new HostCommandError(
        "invalid_request",
        "Pass { command } or { file, args }."
      );
    }
    const hasCommand = typeof spec.command === "string" && spec.command.length > 0;
    const hasFile = typeof spec.file === "string" && spec.file.length > 0;
    if (hasCommand === hasFile) {
      throw new HostCommandError(
        "invalid_request",
        "Pass exactly one of `command` (a shell command line) or `file` (an executable, with optional `args`)."
      );
    }
    const args = spec.args ?? [];
    if (!Array.isArray(args) || !args.every((arg2) => typeof arg2 === "string")) {
      throw new HostCommandError(
        "invalid_request",
        "`args` must be an array of strings."
      );
    }
    if (hasCommand && spec.args !== void 0) {
      throw new HostCommandError(
        "invalid_request",
        "`args` goes with `file`, not `command`."
      );
    }
    const display = hasCommand ? spec.command : [spec.file, ...args].join(" ");
    if (display.length > hostCommandLimits.maxCommandChars) {
      throw new HostCommandError("invalid_request", "The command is too long.");
    }
    const cwd = spec.cwd ?? homedir();
    if (typeof cwd !== "string" || !isAbsolute2(cwd)) {
      throw new HostCommandError(
        "invalid_request",
        "`cwd` must be an absolute path on the machine."
      );
    }
    const cwdStat = await stat(cwd).catch(() => null);
    if (!cwdStat?.isDirectory()) {
      throw new HostCommandError(
        "invalid_request",
        `cwd ${cwd} is not a folder on this machine.`
      );
    }
    const realCwd = await realpath(cwd).catch(() => cwd);
    if (isDeniedPath(cwd, this.#deniedPaths, this.#platform) || isDeniedPath(realCwd, this.#deniedPaths, this.#platform)) {
      throw new HostCommandError(
        "invalid_request",
        `cwd ${cwd} holds credentials (the Kody CLI login and context keys, SSH, git, cloud or package-manager logins, or the OS keyring), so commands cannot run there.`
      );
    }
    const extraEnv = spec.env ?? {};
    if (typeof extraEnv !== "object" || Array.isArray(extraEnv) || !Object.entries(extraEnv).every(
      ([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === "string"
    )) {
      throw new HostCommandError(
        "invalid_request",
        "`env` must map variable names to string values."
      );
    }
    if (spec.stdin !== void 0 && typeof spec.stdin !== "string") {
      throw new HostCommandError("invalid_request", "`stdin` must be a string.");
    }
    if ((spec.stdin?.length ?? 0) > hostCommandLimits.maxStdinBytes) {
      throw new HostCommandError(
        "invalid_request",
        "`stdin` is larger than 5 MB."
      );
    }
    const timeoutMs = background ? clampInt(
      spec.timeoutMs,
      hostCommandLimits.backgroundDefaultTimeoutMs,
      hostCommandLimits.backgroundMaxTimeoutMs,
      1e3
    ) : clampInt(
      spec.timeoutMs,
      hostCommandLimits.foregroundDefaultTimeoutMs,
      hostCommandLimits.foregroundMaxTimeoutMs,
      100
    );
    const maxOutputBytes = clampInt(
      spec.maxOutputBytes,
      hostCommandLimits.defaultOutputBytes,
      hostCommandLimits.maxOutputBytes,
      1024
    );
    if (spec.shell !== void 0 && (!hasCommand || spec.shell !== "powershell" && spec.shell !== "cmd")) {
      throw new HostCommandError(
        "invalid_request",
        "`shell` goes with `command` and is 'powershell' or 'cmd' (Windows only)."
      );
    }
    const env = { ...inheritedCommandEnv(), ...extraEnv };
    let launch;
    try {
      launch = this.#platform !== "win32" ? {
        file: hasCommand ? shellFor(env) : spec.file,
        argv: hasCommand ? ["-c", spec.command] : args,
        verbatim: false
      } : hasCommand ? windowsShellLaunch(
        spec.command,
        spec.shell ?? "powershell",
        env
      ) : windowsFileLaunch(spec.file, args, env);
    } catch (error) {
      if (error instanceof WindowsCommandError) {
        throw new HostCommandError("invalid_request", error.message);
      }
      throw error;
    }
    return {
      display,
      cwd,
      shownCwd: cwd,
      extraEnv,
      cwdGiven: spec.cwd !== void 0,
      env,
      envKeys: Object.keys(extraEnv).sort(),
      stdin: spec.stdin,
      timeoutMs,
      maxOutputBytes,
      file: launch.file,
      argv: launch.argv,
      verbatim: launch.verbatim
    };
  }
  /**
   * Wraps the launch in the OS sandbox when the run must be sandboxed (ADR
   * 0108). Refuses, before Kody is asked, when the machine has no sandbox.
   */
  async #applySandbox(prepared, run) {
    if (run.sandbox !== "required") return { prepared };
    if (prepared.sandboxDeclaration === false) {
      this.#log(
        `Command "${prepared.named?.capability}" runs unsandboxed for run ${run.runId}, which is not your personal work: its definition sets "sandbox": false.`
      );
      return { prepared, sandbox: "off" };
    }
    const sandbox = this.#sandbox === void 0 ? availableSandbox(this.#platform) : this.#sandbox;
    if (!sandbox) {
      throw new HostCommandError(
        "sandbox_unavailable",
        sandboxUnavailableMessage(this.#platform)
      );
    }
    const cwd = prepared.cwdGiven ? await realpath(prepared.cwd) : null;
    let readOnlyFolders = [];
    let cwdWritable = true;
    if (!prepared.named && cwd !== null) {
      const mounts = run.hostMounts?.() ?? [];
      cwdWritable = deepestMount(mounts, cwd, this.#platform)?.mode === "rw";
      if (cwdWritable)
        readOnlyFolders = mounts.filter(
          (m) => m.mode === "ro" && isWithin(m.path, cwd, this.#platform)
        ).map((m) => m.path);
    }
    let launch;
    try {
      launch = await sandboxLaunch({
        declaration: prepared.sandboxDeclaration || {},
        file: prepared.file,
        argv: prepared.argv,
        cwd,
        cwdWritable,
        readOnlyFolders,
        baseEnv: inheritedCommandEnv(),
        extraEnv: prepared.extraEnv,
        ...prepared.programPaths ? { programPaths: prepared.programPaths } : {},
        platform: this.#platform,
        sandbox,
        what: prepared.named ? `Command "${prepared.named.capability}"` : "This command"
      });
    } catch (error) {
      if (error instanceof SandboxError) {
        throw new HostCommandError(error.code, error.message);
      }
      throw error;
    }
    return {
      prepared: {
        ...prepared,
        file: launch.file,
        argv: launch.argv,
        env: launch.env,
        cwd: launch.cwd,
        shownCwd: prepared.named ? prepared.shownCwd : launch.cwd
      },
      sandbox: launch.kind,
      launch
    };
  }
  #spawn(prepared) {
    if (this.#stopping) {
      throw new HostCommandError("invalid_request", "The daemon is stopping.");
    }
    const child = spawn(prepared.file, prepared.argv, {
      cwd: prepared.cwd,
      env: prepared.env,
      // POSIX: own a process group so killTree reaches grandchildren.
      // Windows: taskkill /T walks the tree; detached would open a console.
      detached: this.#platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: prepared.verbatim,
      stdio: [prepared.stdin === void 0 ? "ignore" : "pipe", "pipe", "pipe"]
    });
    if (prepared.stdin !== void 0 && child.stdin) {
      child.stdin.on("error", () => {
      });
      child.stdin.end(prepared.stdin);
    }
    return child;
  }
  #report(finished) {
    const report = this.#onFinished;
    const requeue = () => {
      if (this.#onFinished && this.#onFinished !== report) {
        this.#report(finished);
        return;
      }
      if (this.#unreported.length < 256) this.#unreported.push(finished);
    };
    if (!report) return requeue();
    try {
      void Promise.resolve(report(finished)).catch(requeue);
    } catch {
      requeue();
    }
  }
  async run(raw, run) {
    const sandboxed = await this.#applySandbox(
      await this.#prepare(raw, false, Boolean(run.namedOnly)),
      run
    );
    const { prepared } = sandboxed;
    const commandId = newCommandId();
    try {
      await run.authorize({
        commandId,
        command: prepared.display,
        cwd: prepared.shownCwd,
        envKeys: prepared.envKeys,
        background: false,
        ...prepared.named,
        ...sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}
      });
      if (!prepared.named) this.assertAvailable();
    } catch (error) {
      await sandboxed.launch?.dispose();
      throw error;
    }
    const startedAt = Date.now();
    const stdout = new OutputBuffer(prepared.maxOutputBytes);
    const stderr = new OutputBuffer(prepared.maxOutputBytes);
    const ended = {
      reason: "exited",
      named: prepared.named !== void 0
    };
    let child;
    try {
      child = this.#spawn(prepared);
    } catch (error) {
      await sandboxed.launch?.dispose();
      throw error;
    }
    this.#foreground.set(child, ended);
    child.stdout?.on("data", (chunk) => stdout.write(chunk));
    child.stderr?.on("data", (chunk) => stderr.write(chunk));
    const timer = setTimeout(() => {
      ended.reason = "timed_out";
      killTree(child, "SIGKILL");
    }, prepared.timeoutMs);
    const onAbort = () => {
      ended.reason = "cancelled";
      killTree(child, "SIGKILL");
    };
    run.signal.addEventListener("abort", onAbort, { once: true });
    if (run.signal.aborted) onAbort();
    const exited = await new Promise((resolve) => {
      child.once(
        "error",
        (error) => resolve({ code: null, signal: null, error: error.message })
      );
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    const outcome = stoppedOutcome(exited, ended.reason !== "exited");
    clearTimeout(timer);
    await this.#disposeSandbox(sandboxed.launch, stderr);
    this.#foreground.delete(child);
    run.signal.removeEventListener("abort", onAbort);
    if (outcome.error) ended.reason = "spawn_failed";
    const durationMs = Date.now() - startedAt;
    this.#report({
      commandId,
      runId: run.runId,
      command: prepared.display,
      cwd: prepared.shownCwd,
      exitCode: outcome.code,
      signal: outcome.signal,
      durationMs,
      background: false,
      reason: ended.reason
    });
    if (outcome.error) {
      throw new HostCommandError(
        "invalid_request",
        `Could not start the command: ${outcome.error}`
      );
    }
    return {
      commandId,
      exitCode: outcome.code,
      signal: outcome.signal,
      timedOut: ended.reason === "timed_out",
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.dropped > 0,
      stderrTruncated: stderr.dropped > 0,
      durationMs,
      ...sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}
    };
  }
  /** Ends the command's sandbox and notes refused hosts in its stderr. */
  async #disposeSandbox(launch, stderr) {
    if (!launch) return;
    const { refusedHosts } = await launch.dispose().catch(() => ({ refusedHosts: [] }));
    if (refusedHosts.length > 0) {
      stderr.write(
        Buffer.from(
          `
[kody sandbox] refused network access to ${refusedHosts.join(", ")}. The machine's operator allows hosts in the command's "sandbox.network".
`
        )
      );
    }
  }
  async start(raw, run) {
    this.#sweep();
    const running = this.runningBackground();
    if (running >= hostCommandLimits.maxBackgroundJobs) {
      throw new HostCommandError(
        "invalid_request",
        `This machine already runs ${running} background commands. Wait for one to finish or use kody.command.kill.`
      );
    }
    this.#pendingStarts++;
    let prepared;
    let sandboxed;
    let commandId;
    let child;
    try {
      sandboxed = await this.#applySandbox(
        await this.#prepare(raw, true, Boolean(run.namedOnly)),
        run
      );
      prepared = sandboxed.prepared;
      commandId = newCommandId();
      await run.authorize({
        commandId,
        command: prepared.display,
        cwd: prepared.shownCwd,
        envKeys: prepared.envKeys,
        background: true,
        ...prepared.named,
        ...sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}
      });
      if (!prepared.named) this.assertAvailable();
      child = this.#spawn(prepared);
    } catch (error) {
      await sandboxed?.launch?.dispose();
      throw error;
    } finally {
      this.#pendingStarts--;
    }
    const launch = sandboxed.launch;
    const job = {
      id: commandId,
      runId: run.runId,
      ownerUserId: run.requesterUserId,
      scope: jobScope(run),
      command: prepared.display,
      cwd: prepared.shownCwd,
      ...prepared.named ? { capability: prepared.named.capability } : {},
      ...sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {},
      child,
      pid: child.pid,
      closed: false,
      startedAt: Date.now(),
      endedAt: null,
      exitCode: null,
      signal: null,
      state: "running",
      stdout: new OutputBuffer(hostCommandLimits.backgroundBufferBytes),
      stderr: new OutputBuffer(hostCommandLimits.backgroundBufferBytes),
      done: Promise.resolve(),
      timer: null,
      error: null
    };
    child.stdout?.on("data", (chunk) => job.stdout.write(chunk));
    child.stderr?.on("data", (chunk) => job.stderr.write(chunk));
    job.timer = setTimeout(() => {
      if (job.state !== "running") return;
      nextState(hostCommandState, job.state, { type: "TIMEOUT" });
      job.state = "timed_out";
      killTree(child, "SIGKILL");
    }, prepared.timeoutMs);
    job.timer.unref?.();
    job.done = new Promise((resolve) => {
      const finish = (code, signal, error) => {
        ;
        ({ code, signal } = stoppedOutcome(
          { code, signal },
          job.state === "killed" || job.state === "timed_out"
        ));
        job.endedAt = Date.now();
        job.exitCode = code;
        job.signal = signal;
        if (error) {
          nextState(hostCommandState, job.state, { type: "SPAWN_ERROR" });
          job.state = "failed";
          job.error = error;
        } else if (job.state === "running") {
          nextState(hostCommandState, job.state, { type: "EXIT" });
          job.state = "exited";
        }
        this.#report({
          commandId,
          runId: job.runId,
          command: job.command,
          cwd: job.cwd,
          exitCode: code,
          signal,
          durationMs: job.endedAt - job.startedAt,
          background: true,
          reason: job.state === "failed" ? "spawn_failed" : job.state === "killed" ? job.error === "commands_off" ? "commands_off" : "killed" : job.state === "timed_out" ? "timed_out" : "exited"
        });
        resolve();
      };
      const settled = (then) => {
        if (job.closed) return;
        job.closed = true;
        if (job.timer) clearTimeout(job.timer);
        const cleanup = () => void this.#disposeSandbox(launch, job.stderr).then(then);
        if (job.escalation) {
          if (signalRemainingGroup(job.pid, 0)) {
            job.escalation.afterClose = cleanup;
            job.escalation.timer.ref?.();
            return;
          }
          clearTimeout(job.escalation.timer);
          delete job.escalation;
        }
        cleanup();
      };
      child.once(
        "error",
        (error) => settled(() => finish(null, null, error.message))
      );
      child.once("close", (code, signal) => settled(() => finish(code, signal)));
    });
    this.#jobs.set(commandId, job);
    return {
      commandId,
      pid: job.pid ?? null,
      startedAt: new Date(job.startedAt).toISOString(),
      timeoutMs: prepared.timeoutMs
    };
  }
  #job(raw, run) {
    const id = typeof raw === "string" ? raw : raw?.commandId;
    const job = typeof id === "string" ? this.#jobs.get(id) : void 0;
    if (!job || !ownsJob(job, run)) {
      throw new HostCommandError(
        "not_found",
        `No background command ${String(id)} on this machine for you. kody.command.list() shows yours.`
      );
    }
    return job;
  }
  #describe(job) {
    return {
      commandId: job.id,
      command: job.command,
      cwd: job.cwd,
      state: job.state,
      pid: job.pid ?? null,
      exitCode: job.exitCode,
      signal: job.signal,
      startedAt: new Date(job.startedAt).toISOString(),
      endedAt: job.endedAt === null ? null : new Date(job.endedAt).toISOString(),
      durationMs: (job.endedAt ?? Date.now()) - job.startedAt,
      stdoutBytes: job.stdout.total,
      stderrBytes: job.stderr.total,
      ...job.capability ? { capability: job.capability } : {},
      ...job.sandbox ? { sandbox: job.sandbox } : {},
      ...job.error && job.state === "failed" ? { error: job.error } : {}
    };
  }
  status(raw, run) {
    return this.#describe(this.#job(raw, run));
  }
  output(raw, run) {
    const job = this.#job(raw, run);
    const input = typeof raw === "object" && raw ? raw : {};
    const maxBytes = clampInt(
      input.maxBytes,
      hostCommandLimits.defaultOutputBytes,
      hostCommandLimits.maxOutputReadBytes
    );
    const complete = job.endedAt !== null;
    const stdout = job.stdout.read(
      clampInt(input.stdoutOffset, 0, Number.MAX_SAFE_INTEGER, 0),
      maxBytes,
      complete
    );
    const stderr = job.stderr.read(
      clampInt(input.stderrOffset, 0, Number.MAX_SAFE_INTEGER, 0),
      maxBytes,
      complete
    );
    return {
      commandId: job.id,
      state: job.state,
      exitCode: job.exitCode,
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutOffset: stdout.next,
      stderrOffset: stderr.next,
      stdoutSkipped: stdout.skipped,
      stderrSkipped: stderr.skipped,
      done: complete && stdout.next >= job.stdout.total && stderr.next >= job.stderr.total
    };
  }
  kill(raw, run) {
    const job = this.#job(raw, run);
    const requested = raw?.signal;
    const signal = requested === "SIGINT" || requested === "SIGKILL" || requested === "SIGTERM" ? requested : "SIGTERM";
    if (!job.closed && job.state === "running") {
      nextState(hostCommandState, job.state, { type: "KILL" });
      job.state = "killed";
      if (job.timer) clearTimeout(job.timer);
      killTree(job.child, signal);
      if (signal !== "SIGKILL") {
        const timer = setTimeout(() => forceStop(job), 5e3);
        timer.unref?.();
        job.escalation = { timer };
      }
    } else if (signal === "SIGKILL" && job.escalation) {
      forceStop(job);
    }
    return this.#describe(job);
  }
  list(run, options = {}) {
    this.#sweep();
    return {
      commands: this.#ownJobs(run).filter(
        (job) => !options.capabilities || job.capability !== void 0 && options.capabilities.has(job.capability)
      ).map((job) => this.#describe(job))
    };
  }
  /** Commands were turned off (or the daemon stops): end every background job. */
  killAll(reason) {
    if (reason === "shutdown") this.#stopping = true;
    const spared = (named) => named && reason === "commands_off";
    for (const [child, ended] of this.#foreground) {
      if (spared(ended.named)) continue;
      ended.reason = reason === "commands_off" ? "commands_off" : "cancelled";
      killTree(child, "SIGKILL");
    }
    for (const job of this.#jobs.values()) {
      if (spared(job.capability !== void 0)) continue;
      if (job.closed && !job.escalation) continue;
      if (job.state === "running") {
        nextState(hostCommandState, job.state, { type: "KILL" });
        job.state = "killed";
        job.error = reason === "commands_off" ? "commands_off" : null;
      }
      if (job.timer) clearTimeout(job.timer);
      forceStop(job);
    }
  }
  /** Reserve a slot from start through process exit and final output cleanup.
   * A kill request changes the reported state before the child has exited. */
  runningBackground() {
    let count = this.#pendingStarts;
    for (const job of this.#jobs.values()) if (job.endedAt === null) count++;
    return count;
  }
  async idle() {
    await Promise.all([...this.#jobs.values()].map((job) => job.done));
  }
  #sweep() {
    const cutoff = Date.now() - hostCommandLimits.keepFinishedJobsMs;
    for (const [id, job] of this.#jobs) {
      if (job.endedAt !== null && job.endedAt < cutoff) this.#jobs.delete(id);
    }
  }
};

// src/execution-context/host-access.ts
var grantUsage = "Usage: kody context grant [show] [--context <name>] | kody context grant allow <path> [--mode ro|rw] [--context <name>] | kody context grant remove <path> [--context <name>] | kody context grant lan on|off [--context <name>]";
function arg(value) {
  return /^[\w@%+=:,./\\-]+$/.test(value) ? value : JSON.stringify(value);
}
function overlaps(a, b) {
  return isWithin(a, b) || isWithin(b, a);
}
function contextPageUrl(apiUrl, context) {
  const slug = context.ownerOrg?.slug;
  return slug ? `${apiUrl.replace(/\/+$/, "")}/@${slug}/-/execution-contexts/${context.id}` : null;
}
function lanState(mode) {
  return mode === "public-and-lan" ? "on" : mode === "allowlist" ? "allowlist only" : "off";
}
function hostAccessNotes(context, policyFs) {
  const name = arg(context.name);
  const grantFs = context.hostAccess?.fs;
  if (!grantFs) {
    const count = context.grantSummary?.fs;
    if (count === void 0) return [];
    if (policyFs.length > 0 && count === 0) {
      return [
        `This machine's local policy allows host folders, but ${context.name}'s server grant lists none (grant.fs: 0), so runs cannot use them. Someone with Contribute or Manage on ${context.name} can turn it on with: kody context grant allow <folder> --mode ro|rw --context ${name}`
      ];
    }
    if (policyFs.length === 0 && count > 0) {
      return [
        `${context.name}'s server grant lists host folders, but this machine's local policy allows none, so runs cannot use them. The machine owner can allow one with: kody context policy allow <folder> --mode ro|rw`
      ];
    }
    return [];
  }
  const notes = [];
  for (const rule of policyFs) {
    if (grantFs.some((entry) => overlaps(entry.path, rule.path))) continue;
    notes.push(
      `${rule.path} (local policy ${rule.mode}) is not in ${context.name}'s server grant, so runs cannot use it. Turn it on with: kody context grant allow ${arg(rule.path)} --mode ${rule.mode} --context ${name}`
    );
  }
  for (const entry of grantFs) {
    if (policyFs.some((rule) => overlaps(entry.path, rule.path))) continue;
    notes.push(
      `${entry.path} (server grant ${entry.mode}) is not allowed by this machine's local policy, so runs cannot use it. The machine owner can allow it with: kody context policy allow ${arg(entry.path)} --mode ${entry.mode}`
    );
  }
  return notes;
}
function describeServerGrant(apiUrl, context) {
  const fs = context.hostAccess?.fs;
  const egress = context.hostAccess?.egress.mode ?? context.grantSummary?.egress.mode;
  const page = contextPageUrl(apiUrl, context);
  return [
    `Server grant for ${context.name} (Kody's side; changing it needs Contribute or Manage on the context):`,
    fs ? fs.length === 0 ? "  Host folders (grant.fs): none" : [
      "  Host folders (grant.fs):",
      ...fs.map((entry) => `    ${entry.mode}  ${entry.path}`)
    ].join("\n") : `  Host folders (grant.fs): ${context.grantSummary?.fs ?? 0}`,
    ...egress ? [`  Local network (grant.egress ${egress}): ${lanState(egress)}`] : [],
    ...page ? [`  Page: ${page}`] : []
  ].join("\n");
}
async function getContext(api, id) {
  const body = await apiJson({
    ...api,
    method: "GET",
    path: `/v1/execution-contexts/${encodeURIComponent(id)}`
  });
  return body.context;
}
async function resolveId(api, ref) {
  if (ref.startsWith("ec_")) return ref;
  const body = await listAllExecutionContexts(api);
  const match = (body.contexts ?? []).find((c) => c.name === ref);
  if (!match) throw new Error(`No execution context named ${ref} in this org.`);
  return match.id;
}
async function machineGrantNotes(input) {
  const ids = liveStoredContextIds(input.apiUrl);
  if (ids.length === 0) return [];
  let token;
  try {
    token = await input.token();
  } catch (error) {
    return [
      {
        id: null,
        name: null,
        notes: [],
        error: `Could not check the server grant (grant.fs) for this machine's contexts: ${firstLine(error)}`
      }
    ];
  }
  return await Promise.all(
    ids.map(async (id) => {
      try {
        const context = await getContext({ ...input, token }, id);
        return {
          id,
          name: context.name,
          notes: hostAccessNotes(context, input.policyFs)
        };
      } catch (error) {
        return {
          id,
          name: null,
          notes: [],
          error: `Could not check the server grant for ${id}: ${firstLine(error)}`
        };
      }
    })
  );
}
function describeMachineGrantNotes(results) {
  if (results.length === 0) return "";
  const lines = results.flatMap(
    (result) => "error" in result && result.error ? [`  ${result.error}`] : result.notes.length === 0 ? [`  ${result.name}: server grant and local policy agree.`] : result.notes.map((note) => `  ${note}`)
  );
  return `
Server grant check (a run can use a folder only if both layers allow it):
${lines.join("\n")}`;
}
function firstLine(error) {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0];
}
async function runGrantCommand(input) {
  const [action = "show", target, ...extra] = input.positionals;
  const valid = action === "show" && target === void 0 || (action === "allow" || action === "remove") && target !== void 0 || action === "lan" && (target === "on" || target === "off");
  if (!valid || extra.length > 0) throw new Error(grantUsage);
  const ref = input.values.context ?? localContextId(input.apiUrl);
  if (!ref) {
    throw new Error(
      `No execution context is registered on this machine; pass --context <name>.
${grantUsage}`
    );
  }
  const api = {
    apiUrl: input.apiUrl,
    ...input.org ? { org: input.org } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    token: await input.token()
  };
  const onThisMachine = localContextId(input.apiUrl, ref);
  const id = onThisMachine ?? await resolveId(api, ref);
  let context = await getContext(api, id);
  const emit = async (summary) => {
    const policy = onThisMachine ? await readLocalPolicy() : null;
    const notes = policy ? hostAccessNotes(context, policy.fs) : [];
    const text = [
      ...summary ? [summary] : [],
      describeServerGrant(input.apiUrl, context),
      ...notes.length > 0 ? [
        "This machine (a run can use a folder only if both layers allow it):",
        ...notes.map((note) => `  ${note}`)
      ] : []
    ].join("\n");
    input.write(
      input.values.json ? `${JSON.stringify({ context, ...policy ? { localPolicy: policy.fs, notes } : {} }, null, 2)}
` : `${text}
`
    );
    return 0;
  };
  if (action === "show") return await emit(null);
  const access = context.hostAccess;
  if (!access) {
    throw new Error(
      `Changing ${context.name}'s server grant needs Contribute or Manage on it (the same check as executionContextUpdate). Ask its operator or someone who manages it${contextPageUrl(input.apiUrl, context) ? `: ${contextPageUrl(input.apiUrl, context)}` : "."}`
    );
  }
  const patch = async (grant) => {
    const body = await apiJson({
      ...api,
      method: "PATCH",
      path: `/v1/execution-contexts/${encodeURIComponent(id)}`,
      body: { grant }
    });
    context = body.context ?? context;
  };
  if (action === "lan") {
    const mode2 = access.egress.mode;
    if (target === "on") {
      if (mode2 === "public-and-lan") {
        return await emit(
          `The local network is already on for ${context.name}.`
        );
      }
      if (mode2 !== "public") {
        throw new Error(
          `${context.name}'s egress is ${mode2}, not public. \`kody context grant lan on\` only switches public to public-and-lan; change a ${mode2} egress with executionContextUpdate grant.egress or on the context page.`
        );
      }
      await patch({ egress: { mode: "public-and-lan" } });
      return await emit(
        `Turned the local network on in ${context.name}'s server grant (grant.egress public-and-lan).`
      );
    }
    if (mode2 !== "public-and-lan") {
      return await emit(`The local network is already off for ${context.name}.`);
    }
    await patch({ egress: { mode: "public" } });
    return await emit(
      `Turned the local network off in ${context.name}'s server grant (grant.egress public).`
    );
  }
  const raw = plainPath(target);
  if (!isAbsolute(raw)) throw new Error(`${target} is not an absolute path.`);
  const path = onThisMachine ? await canonicalHostPath(raw).catch((error) => {
    if (action === "remove") return raw;
    throw error;
  }) : raw;
  const rest = access.fs.filter((entry) => !samePath(entry.path, path));
  if (action === "remove") {
    if (rest.length === access.fs.length) {
      return await emit(`${path} was not in ${context.name}'s server grant.`);
    }
    await patch({ fs: rest });
    return await emit(`Removed ${path} from ${context.name}'s server grant.`);
  }
  const mode = input.values.mode ?? "ro";
  if (mode !== "ro" && mode !== "rw") {
    throw new Error("--mode must be ro (read-only) or rw (read-write).");
  }
  const fs = [...rest, { path, mode }].sort(
    (a, b) => a.path.localeCompare(b.path)
  );
  await patch({ fs });
  return await emit(
    `Added ${path} (${mode}) to ${context.name}'s server grant. Running daemons pick this up right away.`
  );
}

// src/execution-context/worker-tracker.ts
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
var defaultOps = {
  isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === "EPERM";
    }
  },
  commandLine(pid) {
    try {
      if (process.platform === "linux") {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll(
          "\0",
          " "
        );
      }
      if (process.platform === "win32") return windowsCommandLine(pid);
      return execFileSync("ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      });
    } catch {
      return null;
    }
  },
  kill(pid) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }
};
function readRecord(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return Number.isInteger(value.pid) && value.pid > 0 && typeof value.configPath === "string" && value.configPath.endsWith("config.capnp") && Number.isInteger(value.ownerPid) ? value : null;
  } catch {
    return null;
  }
}
function reapLeftoverWorkers(dir, input = {}) {
  const ops = input.ops ?? defaultOps;
  const selfPid = input.selfPid ?? process.pid;
  let entries;
  try {
    entries = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const killed = [];
  for (const name of entries) {
    const path = join(dir, name);
    const record = readRecord(path);
    if (!record) {
      rmSync(path, { force: true });
      continue;
    }
    if (record.ownerPid !== selfPid && ops.isAlive(record.ownerPid)) continue;
    if (ops.isAlive(record.pid) && ops.commandLine(record.pid)?.includes(record.configPath)) {
      ops.kill(record.pid);
      killed.push(record.pid);
    }
    rmSync(dirname(record.configPath), { recursive: true, force: true });
    rmSync(path, { force: true });
  }
  return killed;
}
function createLocalWorkerTracker(dir, input = {}) {
  const ops = input.ops ?? defaultOps;
  const live = /* @__PURE__ */ new Set();
  const recordPath = (pid) => join(dir, `${pid}.json`);
  const killAll = () => {
    for (const pid of live) {
      ops.kill(pid);
      rmSync(recordPath(pid), { force: true });
    }
    live.clear();
  };
  process.on("exit", killAll);
  return {
    started({ pid, configPath }) {
      live.add(pid);
      try {
        mkdirSync(dir, { recursive: true, mode: 448 });
        const record = {
          pid,
          configPath,
          ownerPid: process.pid
        };
        writeFileSync(recordPath(pid), JSON.stringify(record), {
          mode: 384
        });
      } catch {
      }
    },
    exited(pid) {
      live.delete(pid);
      rmSync(recordPath(pid), { force: true });
    },
    killAll,
    dispose() {
      process.off("exit", killAll);
    }
  };
}

// src/execution-context/commands.ts
var loginCheckIntervalMs = 6 * 60 * 6e4;
async function hasGit() {
  try {
    await promisify(execFile)("git", ["--version"], { timeout: 1e4 });
    return true;
  } catch {
    return false;
  }
}
async function localCapabilities() {
  const features = [];
  if (await hasGit()) {
    features.push(ecpPublishBuildFeature);
    if (platform() === "darwin" && process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID && (await import("./command-sandbox-25WAPNQK.js")).availableSandbox()?.kind === "seatbelt")
      features.push(ecpAssetBuildFeature);
  }
  return {
    runtime: "workerd",
    ...features.includes(ecpAssetBuildFeature) ? {
      assetBuildPackageId: process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID
    } : {},
    node: process.versions.node,
    os: platform(),
    cpuCount: cpus().length,
    memoryMb: Math.round(totalmem() / (1024 * 1024)),
    features
  };
}
function out(input, value, text) {
  input.write(
    input.values.json ? `${JSON.stringify(value, null, 2)}
` : `${text}
`
  );
}
async function runExecutionContextCommand(input) {
  const [sub, ...rest] = input.positionals;
  const base = {
    apiUrl: input.apiUrl,
    ...input.org ? { org: input.org } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
  };
  if (input.command === "context" && sub === "commands") {
    return await runCommandsOptInCommand(input, rest);
  }
  if (input.command === "context" && sub === "capability") {
    return await runCapabilityCommand(input, rest);
  }
  if (input.command === "context" && sub === "sandbox") {
    const { runSandboxCommand } = await import("./sandbox-command-HN3MCRUR.js");
    return await runSandboxCommand(
      {
        values: {
          ...input.values.name ? { name: input.values.name } : {},
          ...input.values.file ? { file: input.values.file } : {}
        }
      },
      rest
    );
  }
  if (input.command === "context" && sub === "policy") {
    return await runPolicyCommand(input, rest);
  }
  if (input.command === "context" && sub === "grant") {
    return await runGrantCommand({ ...input, ...base, positionals: rest });
  }
  const serviceEnv = {
    apiUrl: input.apiUrl,
    clientVersion: input.clientVersion,
    write: input.write,
    ...input.values.json ? { json: true } : {},
    ...input.values.yes ? { yes: true } : {},
    confirm: input.values.json ? null : terminalConfirm(),
    ...input.service
  };
  const ignoredMaxConcurrent = input.values.maxConcurrent !== void 0;
  if (ignoredMaxConcurrent && !(input.command === "daemon" && !sub)) {
    throw new Error(
      "--max-concurrent was removed. Kody sets how many runs a daemon takes at once: kody daemon config set max-concurrent <n> [--context <name>]"
    );
  }
  if (input.command === "update") return await runUpdate(serviceEnv);
  if (input.command === "daemon" && sub === "env") {
    return await runDaemonEnvCommand(serviceEnv, {
      action: rest[0],
      args: rest.slice(1),
      ...input.values.context ? { context: input.values.context } : {}
    });
  }
  if (input.command === "daemon" && sub === "install" && input.values.env?.length) {
    await saveServiceEnvAssignments(input.values.env);
  }
  if (input.command === "daemon" && sub === "auto-update") {
    return await runAutoUpdateCommand(serviceEnv, rest[0]);
  }
  if (input.command === "daemon" && isRemoteDaemonCommand({
    sub,
    apiUrl: input.apiUrl,
    ...input.values.context ? { context: input.values.context } : {},
    ...input.values.remote ? { remote: true } : {}
  })) {
    return await runRemoteDaemonCommand({
      ...base,
      sub,
      args: rest,
      token: input.token,
      write: input.write,
      ...input.values.context ? { context: input.values.context } : {},
      ...input.values.reason ? { reason: input.values.reason } : {},
      ...input.values.cancelRuns ? { cancelRuns: true } : {},
      ...input.values.lines ? { lines: input.values.lines } : {},
      ...input.values.json ? { json: true } : {}
    });
  }
  if (input.command === "daemon" && sub === "update") {
    return await runUpdate(serviceEnv);
  }
  if (input.command === "daemon" && sub !== void 0) {
    return await runDaemonServiceCommand(serviceEnv, {
      sub,
      ...input.values.context ? { context: input.values.context } : {},
      ...input.values.keyStorage ? { keyStorage: input.values.keyStorage } : {},
      ...input.values.lines ? { lines: input.values.lines } : {},
      ...input.values.maxAge ? { maxAge: input.values.maxAge } : {},
      ...input.values.follow ? { follow: true } : {},
      ...input.values.unregister === void 0 ? {} : { unregister: input.values.unregister },
      revoke: async (ecid) => {
        await apiJson({
          ...base,
          token: await input.token(),
          method: "DELETE",
          path: `/v1/execution-contexts/${encodeURIComponent(ecid)}`
        });
      }
    });
  }
  if (input.command === "connect" && !input.values.name && !sub && localContextId(input.apiUrl, input.values.context)) {
    const ecid = localContextId(input.apiUrl, input.values.context);
    input.write(`This machine is already registered as ${ecid}.
`);
    await offerInstall(serviceEnv, {
      ecid,
      install: input.values.install ?? true,
      ...input.values.keyStorage ? { keyStorage: input.values.keyStorage } : {}
    });
    return 0;
  }
  if (input.command === "context" && sub === "register" || input.command === "connect") {
    const connect = input.command === "connect";
    const name = input.values.name ?? (connect ? sub : rest[0]);
    if (!name) throw new Error("Pass --name <name> for this machine.");
    if (input.values.keyStorage !== void 0 && input.values.keyStorage !== "file" && input.values.keyStorage !== "keyring") {
      throw new Error("--key-storage must be keyring or file.");
    }
    const wrappingFor = async (ecid) => {
      if (input.values.keyStorage === "file") {
        return fileWrappingKey({ apiUrl: input.apiUrl, ecid, create: true });
      }
      try {
        const source = resolveWrappingKey({ ecid, create: true });
        if (source.kind === "keyring") await source.key(Buffer.alloc(16));
        return source;
      } catch (error) {
        if (input.values.keyStorage === "keyring") throw error;
        const question = `No unlocked OS keyring is available (${error instanceof Error ? error.message : String(error)}).
Store the machine key wrapping key in a file instead (only readable by your user, 600 permissions, in the kody state directory)?`;
        const useFile = serviceEnv.yes ? true : serviceEnv.confirm ? await serviceEnv.confirm(question, true) : false;
        if (!useFile) {
          throw new Error(
            `${error instanceof Error ? error.message : String(error)} Or re-run with --key-storage file.`
          );
        }
        return fileWrappingKey({ apiUrl: input.apiUrl, ecid, create: true });
      }
    };
    const { publicKeyJwk, privateKeyJwk } = await generateContextKey();
    const privateKey = await importContextKey(privateKeyJwk);
    const thumbprint = await ed25519JwkThumbprint(publicKeyJwk);
    const { token, credentialAccount } = input.registrationToken ? await input.registrationToken() : { token: await input.token() };
    const registered = await registerContext({
      ...base,
      token,
      name,
      publicKeyJwk,
      privateKey,
      thumbprint,
      capabilities: await localCapabilities(),
      client: { name: "kody-cli", version: input.clientVersion }
    });
    try {
      await saveContext({
        context: {
          version: 1,
          ecid: registered.ecid,
          name: registered.name,
          apiUrl: input.apiUrl,
          orgSlug: registered.owner.orgSlug,
          registeredAt: Date.now(),
          ...credentialAccount ? { credentialAccount } : {},
          publicKeyJwk
        },
        privateJwk: privateKeyJwk,
        wrapping: await wrappingFor(registered.ecid)
      });
    } catch (error) {
      const path = `/v1/execution-contexts/${encodeURIComponent(registered.ecid)}`;
      await apiJson({ ...base, token, method: "DELETE", path }).then(
        () => apiJson({ ...base, token, method: "POST", path: `${path}/delete` })
      ).catch(() => {
      });
      throw error;
    }
    const live = await listAllExecutionContexts({
      ...base,
      token
    }).then(
      (body) => new Map(
        (body.contexts ?? []).filter((c) => c.status !== "revoked").map((c) => [String(c.id), String(c.name)])
      )
    ).catch(() => null);
    for (const gone of forgetGoneContextsNamed(serviceEnv, {
      name: registered.name,
      orgSlug: registered.owner.orgSlug,
      credentialAccount,
      keep: registered.ecid,
      live
    })) {
      if (!input.values.json) {
        input.write(
          `Removed the local files of ${gone}, the revoked context this machine had under the name ${registered.name}.
`
        );
      }
    }
    const steps = (registered.nextSteps ?? []).map(
      (step) => `  ${step.text ?? ""}${step.cli ? `
    ${step.cli}` : ""}`
    ).join("\n");
    out(
      input,
      registered,
      [
        registered.notice ?? `Registered ${registered.name} (${registered.ecid}).`,
        steps ? `Next steps:
${steps}` : ""
      ].filter(Boolean).join("\n")
    );
    if (input.values.json && input.values.install === void 0) return 0;
    const install = {
      ecid: registered.ecid,
      ...input.values.install !== void 0 ? { install: input.values.install } : connect && !serviceEnv.confirm ? { install: true } : {}
    };
    if (input.values.install === true) {
      const installEnv = input.values.json ? {
        ...serviceEnv,
        write: (text) => {
          process.stderr.write(text);
        }
      } : serviceEnv;
      return await offerInstall(installEnv, install) ? 0 : 1;
    }
    try {
      await offerInstall(serviceEnv, install);
    } catch (error) {
      input.write(
        `Registered, but the background service was not installed: ${error instanceof Error ? error.message : String(error)}
Run \`kody daemon\` in a terminal, or fix that and run: kody daemon install --context ${registered.ecid}
`
      );
    }
    return 0;
  }
  if (input.command === "context" && (sub === "list" || sub === void 0)) {
    const body = await listAllExecutionContexts({
      ...base,
      token: await input.token()
    });
    const contexts = body.contexts ?? [];
    const local = new Set(storedContextIds(input.apiUrl));
    const policyFs = contexts.some((c) => local.has(c.id)) ? (await readLocalPolicy()).fs : [];
    const notesFor = (c) => local.has(c.id) ? hostAccessNotes(c, policyFs) : [];
    out(
      input,
      {
        ...body,
        ...local.size > 0 ? {
          thisMachine: {
            localPolicy: policyFs,
            notes: Object.fromEntries(
              contexts.filter((c) => local.has(c.id)).map((c) => [c.name, notesFor(c)])
            )
          }
        } : {}
      },
      contexts.length === 0 ? "No execution contexts yet. Register this machine with `kody context register --name <name>`." : contexts.map(
        (c) => [
          `${c.name} (${c.id}) ${c.status}${c.usable ? "" : `, not usable: ${c.unusableReason}`}${c.grantSummary ? `; server grant: ${c.grantSummary.fs} host folder${c.grantSummary.fs === 1 ? "" : "s"}, LAN ${lanState(c.grantSummary.egress.mode)}` : ""}${local.has(c.id) ? " (this machine)" : ""}`,
          `  ${formatHopRecording(c.hopRecording)}`,
          ...notesFor(c).map((note) => `  ${note}`)
        ].join("\n")
      ).join("\n")
    );
    return 0;
  }
  if (input.command === "context" && (sub === "revoke" || sub === "delete")) {
    const ref = rest[0];
    if (!ref) throw new Error(`Usage: kody context ${sub} <name|ec id>`);
    const id = encodeURIComponent(ref);
    const body = await apiJson({
      ...base,
      token: await input.token(),
      ...sub === "revoke" ? { method: "DELETE", path: `/v1/execution-contexts/${id}` } : { method: "POST", path: `/v1/execution-contexts/${id}/delete` }
    });
    out(
      input,
      body,
      sub === "revoke" ? `Revoked ${ref}. Delete it for good with: kody context delete ${ref}` : `Deleted ${ref}.`
    );
    const revokedId = typeof body.id === "string" ? body.id : typeof body.context?.id === "string" ? body.context.id : null;
    await offerUninstallAfterRevoke(
      input.values.json ? { ...serviceEnv, write: () => {
      } } : serviceEnv,
      {
        ref,
        ecid: revokedId && localContextId(input.apiUrl, revokedId) ? revokedId : null,
        reason: sub === "revoke" ? "revoked" : "deleted"
      }
    );
    return 0;
  }
  if (input.command === "context" && sub === "cancel-run") {
    const [ref, runId] = rest;
    if (!ref || !runId) {
      throw new Error("Usage: kody context cancel-run <name|ec id> <run id>");
    }
    const body = await apiJson({
      ...base,
      token: await input.token(),
      method: "POST",
      path: `/v1/execution-contexts/${encodeURIComponent(ref)}/runs/${encodeURIComponent(runId)}/cancel`
    });
    out(
      input,
      body,
      body.cancelled === true ? `Cancelled run ${runId} on ${ref}.` : `Run ${runId} already ended (${typeof body.state === "string" ? body.state : "finished"}).`
    );
    return 0;
  }
  if (input.command === "chain") {
    const token = await input.token();
    const read = await apiJson({
      ...base,
      token,
      method: "GET",
      path: "/v1/execution-chain"
    });
    const current = chainOf(read);
    const contexts = async () => contextsById(await listAllExecutionContexts({ ...base, token }));
    const contextMetadata = async () => {
      if (input.values.json) return /* @__PURE__ */ new Map();
      try {
        return await contexts();
      } catch {
        return /* @__PURE__ */ new Map();
      }
    };
    if (sub === "show" || sub === void 0) {
      out(input, read, describeChain(current, await contextMetadata()));
      return 0;
    }
    if (sub !== "add" && sub !== "remove") {
      throw new Error("Usage: kody chain show | add <name> | remove <name>");
    }
    const ref = rest[0];
    if (!ref) throw new Error(`Pass the context name: kody chain ${sub} <name>`);
    const id = await resolveContextId({
      ...base,
      token,
      ref
    });
    const entries = (current.entries ?? []).map(
      (entry) => entry.kind === "cloud" ? { kind: "cloud" } : { kind: "context", id: entry.id }
    ).filter((entry) => !(entry.kind === "context" && entry.id === id));
    if (sub === "add") {
      if (entries.length === 0) entries.push({ kind: "cloud" });
      const cloudAt = entries.findIndex((entry) => entry.kind === "cloud");
      entries.splice(cloudAt === -1 ? entries.length : cloudAt, 0, {
        kind: "context",
        id
      });
    }
    const updated = await apiJson({
      ...base,
      token,
      method: "PUT",
      path: "/v1/execution-chain",
      body: {
        entries,
        strict: !entries.some((entry) => entry.kind === "cloud"),
        ifMatch: current.updatedAt ?? null
      }
    });
    out(
      input,
      updated,
      describeChain(chainOf(updated), await contextMetadata())
    );
    return 0;
  }
  if (input.command === "daemon") {
    const ecid = input.values.context ? localContextId(input.apiUrl, input.values.context) ?? input.values.context : localContextId(input.apiUrl);
    if (!ecid) {
      throw new Error(
        "This machine has no registered execution context. Run `kody connect --name <name>` first."
      );
    }
    const asService = process.env[serviceEnvVar];
    const manager = isServiceManager(asService) ? asService : null;
    const paths = manager ? servicePaths({ apiUrl: input.apiUrl, ecid, manager }) : null;
    const supervised = process.env[supervisedEnvVar] === "1";
    if (paths && !supervised) rotateLog(paths.logPath);
    if (paths && manager === "taskscheduler") appendOutputTo(paths.logPath);
    const sourceBuild = isSourceBuild(input.clientVersion);
    const readAutoUpdate = async () => autoUpdateSetting({
      policy: await readLocalPolicy().catch(() => null),
      sourceBuild
    });
    const relaunchArgs = [
      "daemon",
      "--context",
      ecid,
      "--api-url",
      input.apiUrl
    ];
    const recentLog = [];
    const log = (line) => {
      const stamped = daemonLogLine(line);
      recentLog.push(stamped);
      if (recentLog.length > daemonLogBufferLines) recentLog.shift();
      input.write(`${stamped}
`);
    };
    if (ignoredMaxConcurrent || process.env.KODY_CONTEXT_MAX_CONCURRENT) {
      log(
        `Ignoring ${ignoredMaxConcurrent ? "--max-concurrent" : "KODY_CONTEXT_MAX_CONCURRENT"}: Kody sets how many runs this daemon takes at once (kody daemon config set max-concurrent <n>).${manager ? " Run `kody daemon install` to rewrite the service without it." : ""}`
      );
    }
    if (sourceBuild && !supervised) {
      log(sourceBuildLine(input.clientVersion));
    }
    const nodeProblem = unsupportedNodeMessage({
      version: process.versions.node,
      nodePath: process.execPath,
      cliVersion: input.clientVersion
    });
    if (nodeProblem) log(`Node.js: ${nodeProblem}`);
    const daemonProblems = () => {
      const problems = [];
      if (nodeProblem) {
        problems.push({
          code: "node-unsupported",
          message: nodeProblem,
          fix: "kody daemon install"
        });
      }
      if (manager && paths) {
        let unit = null;
        try {
          unit = readFileSync2(paths.unitPath, "utf8");
        } catch {
        }
        const missing = unit === null ? null : missingProgram(unit, manager);
        if (missing) problems.push(missing);
      }
      const update = autoUpdateProblem(readUpdateState(), input.clientVersion);
      if (update) problems.push(update);
      return problems;
    };
    if (!supervised && (await readAutoUpdate()).enabled) {
      const newer = newerInstalledVersion({ selfVersion: input.clientVersion });
      if (newer) {
        const outcome = await superviseNewerVersion({
          first: newer,
          selfVersion: input.clientVersion,
          args: relaunchArgs,
          log
        });
        if (outcome.kind === "exit") return outcome.code;
      }
    }
    let started;
    try {
      const { context: context2, privateJwk } = await loadContext({
        apiUrl: input.apiUrl,
        ecid,
        wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid })
      });
      started = {
        context: context2,
        privateKey: await importContextKey(privateJwk),
        serverKeys: await fetchServerKeys({ apiUrl: input.apiUrl })
      };
    } catch (error) {
      if (!supervised) throw error;
      log(
        `Could not start: ${error instanceof Error ? error.message : String(error)}`
      );
      return startupRefusedExitCode;
    }
    const { context, privateKey } = started;
    let { serverKeys } = started;
    const { runContextRun } = await import("./run-executor-IEBIWK7I.js");
    const hostCommands = new HostCommands({
      localEnabled: await readLocalCommandsEnabled().catch(() => false),
      namedCommand: async (name) => (await readLocalPolicy()).capabilities?.commands.find(
        (command) => command.name === name
      ),
      log
    });
    const commandsPolicyPath = localPolicyPath();
    const onCommandsPolicyChange = () => {
      void readLocalCommandsEnabled().catch(() => false).then((enabled) => hostCommands.setLocalEnabled(enabled));
    };
    watchFile(commandsPolicyPath, { interval: 2e3 }, onCommandsPolicyChange);
    const lockStatePath = servicePaths({
      apiUrl: input.apiUrl,
      ecid,
      manager: serviceManagerFor() ?? "systemd"
    }).statePath;
    const launcher = manager ?? (process.env[launcherEnvVar] === "desktop" ? "desktop" : "terminal");
    const lockInfo = {
      version: input.clientVersion,
      launcher,
      startedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    let lock = acquireRunnerLock(lockPathFor(lockStatePath), lockInfo);
    if (!lock.ok && manager) {
      let holder = lock.holder;
      log(
        `Another kody daemon already runs ${context.name} (${describeHolder(holder)}). One runner per context: this service waits for it to stop instead of replacing it.`
      );
      let stopWaiting = false;
      const onWaitSignal = () => {
        stopWaiting = true;
      };
      process.on("SIGINT", onWaitSignal);
      process.on("SIGTERM", onWaitSignal);
      try {
        while (!lock.ok && !stopWaiting) {
          await new Promise((resolve) => setTimeout(resolve, 15e3));
          lock = acquireRunnerLock(lockPathFor(lockStatePath), lockInfo);
          if (!lock.ok && lock.holder.pid !== holder.pid) {
            holder = lock.holder;
            log(
              `The runner for ${context.name} is now ${describeHolder(holder)}. Still waiting.`
            );
          }
        }
      } finally {
        process.off("SIGINT", onWaitSignal);
        process.off("SIGTERM", onWaitSignal);
      }
      if (!lock.ok) {
        unwatchFile(commandsPolicyPath, onCommandsPolicyChange);
        return stayStoppedExitCode;
      }
      log(`The other daemon stopped. Starting ${context.name}.`);
      serverKeys = await fetchServerKeys({ apiUrl: input.apiUrl });
    }
    if (!lock.ok) {
      unwatchFile(commandsPolicyPath, onCommandsPolicyChange);
      const message = `Another kody daemon already runs ${context.name} (${describeHolder(lock.holder)}). One runner per context on a machine: use that one, or stop it first (\`kody daemon stop\`, or Machine > Stop runner in the desktop app).`;
      if (!supervised) throw new Error(message);
      log(message);
      return startupRefusedExitCode;
    }
    const releaseLock = lock.release;
    const abort = new AbortController();
    const drain = new AbortController();
    let hardStop;
    let signalled = false;
    let signalledAt = 0;
    let updateTo = null;
    let forcedUpdate = false;
    let restartRequested = false;
    let paused = null;
    const startedAt = (/* @__PURE__ */ new Date()).toISOString();
    const onSignal = () => {
      if (signalled) {
        if (Date.now() - signalledAt < 2e3) return;
        return abort.abort();
      }
      signalled = true;
      signalledAt = Date.now();
      updateTo = null;
      if (!drain.signal.aborted) drain.abort();
      hardStop = setTimeout(() => abort.abort(), 8e4);
      hardStop.unref();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    log(
      `Starting ${context.name} (${context.ecid}) against ${input.apiUrl}${manager ? ` as a ${manager} service` : ""}.`
    );
    if (!manager && serviceManagerFor()) {
      log(
        "Tip: keep it running after reboots and crashes with: kody daemon install"
      );
    }
    const statePath = servicePaths({
      apiUrl: input.apiUrl,
      ecid,
      manager: serviceManagerFor() ?? "systemd"
    }).statePath;
    const connection = daemonConnection();
    const writeState = () => {
      try {
        writeJson(statePath, {
          pid: process.pid,
          version: input.clientVersion,
          service: manager,
          startedAt,
          ...supervised ? { supervisorPid: process.ppid } : {},
          connection: connectionState(connection)
        });
      } catch {
      }
    };
    writeState();
    const stateTimer = setInterval(writeState, healthWriteMs);
    stateTimer.unref();
    const stopWatchdog = startLoopWatchdog();
    const restarted = Boolean(manager) || process.pid === 1 || supervised && process.ppid === 1 || existsSync("/.dockerenv") || existsSync("/run/.containerenv");
    if (process.pid === 1) {
      log(
        "kody is PID 1 in this container, so it cannot kill itself if it ever freezes. Run the container with an init process (docker run --init, or init: true in compose) and add a healthcheck: kody daemon health"
      );
    }
    const workersDir = contextWorkersDir(input.apiUrl, context.ecid);
    const reaped = reapLeftoverWorkers(workersDir);
    if (reaped.length > 0) {
      log(
        `Stopped ${reaped.length} local worker(s) left running by an earlier daemon for this context.`
      );
    }
    const workerTracker = createLocalWorkerTracker(workersDir);
    const packageGraphCache = createPackageGraphCache();
    let stop = "shutdown";
    let autoUpdateEnabled = (await readAutoUpdate()).enabled;
    let reportedServerFsOff = false;
    const activity = { runs: 0 };
    const updater = startDaemonUpdater({
      selfVersion: input.clientVersion,
      setting: async () => {
        const setting = await readAutoUpdate();
        autoUpdateEnabled = setting.enabled;
        return setting;
      },
      busy: () => ({
        runs: activity.runs,
        background: hostCommands.runningBackground()
      }),
      log,
      onReady: (current, forced) => {
        if (signalled) return;
        updateTo = current;
        forcedUpdate = forced;
        if (!drain.signal.aborted) drain.abort();
      }
    });
    const checkLogin = async () => {
      try {
        const result = await checkContextLogin({
          apiUrl: input.apiUrl,
          ecid: context.ecid,
          privateKey,
          token: await input.runnerLoginToken?.(
            context,
            () => readContextOperator({
              apiUrl: input.apiUrl,
              ecid: context.ecid,
              privateKey,
              fetchFn: input.fetchFn
            })
          ) ?? await input.token(),
          org: context.orgSlug,
          ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
        });
        if (result.changed) {
          log(
            `Recorded this machine's login (${result.login.kind === "profile" ? "agent profile" : "person"}) with Kody.`
          );
        }
      } catch (error) {
        log(
          `Could not check this machine's login with Kody: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    };
    void checkLogin();
    let reportedCapabilities = null;
    let capabilitiesRetry;
    let capabilitiesRetryMs = 6e4;
    const reportCapabilities = async () => {
      try {
        const capabilities = advertisedCapabilitiesOf(await readLocalPolicy());
        const next = JSON.stringify(capabilities);
        if (next === reportedCapabilities) return;
        const result = await syncContextCapabilities({
          apiUrl: input.apiUrl,
          ecid: context.ecid,
          privateKey,
          capabilities,
          ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
        });
        reportedCapabilities = next;
        const changes = result.changes;
        if (changes && changes.added.length + changes.changed.length + changes.removed.length) {
          log(
            `Told Kody about this machine's named commands and local network destinations (${changes.added.length} added, ${changes.changed.length} changed, ${changes.removed.length} removed).`
          );
        }
      } catch (error) {
        log(
          `Could not tell Kody about this machine's named commands and local network destinations (will retry): ${error instanceof Error ? error.message : String(error)}`
        );
        clearTimeout(capabilitiesRetry);
        capabilitiesRetry = setTimeout(
          () => void reportCapabilities(),
          capabilitiesRetryMs
        );
        capabilitiesRetry.unref();
        capabilitiesRetryMs = Math.min(capabilitiesRetryMs * 2, 60 * 6e4);
        return;
      }
      clearTimeout(capabilitiesRetry);
      capabilitiesRetryMs = 6e4;
    };
    void reportCapabilities();
    const loginTimer = setInterval(
      () => void checkLogin(),
      loginCheckIntervalMs
    );
    loginTimer.unref();
    try {
      stop = await runDaemon({
        connection,
        ...restarted ? { maxOfflineMs: restartWhenOfflineMs } : {},
        apiUrl: input.apiUrl,
        ecid: context.ecid,
        privateKey,
        serverKeys,
        client: { name: "kody-cli", version: input.clientVersion },
        capabilities: {
          ...await localCapabilities(),
          ...manager ? { service: manager } : {}
        },
        extraCapabilities: () => ({
          autoUpdate: autoUpdateEnabled ? "on" : "off"
        }),
        activity,
        // An update drain also waits for background host commands.
        drainHold: () => updateTo !== null && !signalled && !forcedUpdate && hostCommands.runningBackground() > 0,
        hostCommands,
        execute: async (run) => runContextRun({
          ...run,
          // Kody decides per use who may reach a named destination.
          lan: (await readLocalPolicy().catch(() => void 0))?.capabilities?.lan ?? [],
          lanStillCovers: async (lan) => machineLanCovers(
            (await readLocalPolicy().catch(() => void 0))?.capabilities?.lan ?? [],
            lan
          ),
          apiUrl: input.apiUrl,
          workerTracker,
          packageGraphCache
        }),
        fs: {
          effective: async (grantFs) => {
            const policy = await readLocalPolicy();
            autoUpdateEnabled = autoUpdateSetting({
              policy,
              sourceBuild
            }).enabled;
            const serverOff = grantFs.length === 0 && policy.fs.length > 0;
            if (serverOff && !reportedServerFsOff) {
              log(
                "This machine's local policy allows host folders, but this context's server grant (grant.fs) lists none, so runs get no host folders. Someone with Contribute or Manage on the context can turn it on with: kody context grant allow <folder> --mode ro|rw"
              );
            }
            reportedServerFsOff = serverOff;
            return await effectiveFs(grantFs, policy.fs);
          },
          onChange: (listener) => {
            const path = localPolicyPath();
            const onEdit = () => {
              listener();
              void reportCapabilities();
            };
            watchFile(path, { interval: 2e3 }, onEdit);
            return () => unwatchFile(path, onEdit);
          }
        },
        log,
        onPaused: (next) => {
          if (JSON.stringify(next) === JSON.stringify(paused)) return;
          log(
            next ? `Paused in Kody${next.by ? ` by @${next.by}` : ""}${next.reason ? `: ${next.reason}` : ""}. This daemon stays connected but gets no runs and no host commands until it is resumed (kody daemon resume).` : paused ? "Resumed in Kody. Taking runs again." : ""
          );
          paused = next;
        },
        control: async (op, args) => {
          const restartable = Boolean(manager) || supervised;
          const busyDraining = () => {
            if (drain.signal.aborted) {
              throw new DaemonControlError(
                "daemon_busy",
                "This daemon is already stopping for a restart or update."
              );
            }
          };
          switch (op) {
            case "status":
              return {
                version: input.clientVersion,
                service: manager,
                supervised,
                pid: process.pid,
                platform: platform(),
                startedAt,
                autoUpdate: autoUpdateEnabled ? "on" : "off",
                maxConcurrent: activity.maxConcurrent,
                runs: activity.runs,
                backgroundCommands: hostCommands.runningBackground(),
                draining: drain.signal.aborted,
                paused,
                updates: autoUpdateSnapshot(readUpdateState()),
                problems: daemonProblems()
              };
            case "restart": {
              if (!restartable) {
                throw new DaemonControlError(
                  "not_service_managed",
                  "This daemon runs in a terminal, so nothing would start it again."
                );
              }
              busyDraining();
              log(
                "Restart requested from Kody. Stopping after runs in flight finish; the service manager starts it again."
              );
              restartRequested = true;
              setTimeout(() => {
                if (!drain.signal.aborted) drain.abort();
              }, 250).unref();
              return { restarting: true, runs: activity.runs };
            }
            case "update": {
              if (sourceBuild) {
                throw new DaemonControlError(
                  "daemon_control_failed",
                  sourceBuildLine(input.clientVersion)
                );
              }
              busyDraining();
              const result = await checkForUpdate({
                selfVersion: input.clientVersion,
                enabled: true
              });
              if (result.kind === "ready") {
                log(
                  `Update requested from Kody: moving kody ${input.clientVersion} to ${result.current.version} after runs in flight finish.`
                );
                updateTo = result.current;
                setTimeout(() => {
                  if (!drain.signal.aborted) drain.abort();
                }, 250).unref();
                return {
                  version: input.clientVersion,
                  updatingTo: result.current.version,
                  message: `Updating to kody ${result.current.version} after runs in flight finish.`
                };
              }
              if (result.kind === "up-to-date") {
                return {
                  version: input.clientVersion,
                  latest: result.latest,
                  message: `Already on the latest kody (${input.clientVersion}).`
                };
              }
              throw new DaemonControlError(
                "daemon_control_failed",
                result.kind === "failed" ? `Could not update to ${result.version}: ${result.error}` : result.kind === "backoff" ? `${result.version} failed before; next try after ${result.until}.` : "Another update check is running. Try again shortly."
              );
            }
            case "auto-update": {
              const enabled = args.enabled === true;
              await setLocalAutoUpdateEnabled({ enabled });
              autoUpdateEnabled = (await readAutoUpdate()).enabled;
              log(
                `Auto-update turned ${enabled ? "on" : "off"} from Kody (for every kody daemon on this machine).`
              );
              return { autoUpdate: autoUpdateEnabled ? "on" : "off" };
            }
            case "logs": {
              const lines = Math.max(
                1,
                Math.min(
                  daemonLogBufferLines,
                  typeof args.lines === "number" ? Math.floor(args.lines) : 100
                )
              );
              return {
                lines: recentDaemonLog(paths?.logPath, recentLog, lines)
              };
            }
            default:
              throw new DaemonControlError(
                "daemon_control_failed",
                `Unknown daemon operation ${op}. Update kody on this machine.`
              );
          }
        },
        signal: abort.signal,
        drainSignal: drain.signal
      });
    } finally {
      clearInterval(loginTimer);
      clearInterval(stateTimer);
      stopWatchdog();
      clearTimeout(capabilitiesRetry);
      updater.stop();
      unwatchFile(commandsPolicyPath, onCommandsPolicyChange);
      hostCommands.killAll("shutdown");
      workerTracker.killAll();
      workerTracker.dispose();
      if (hardStop) clearTimeout(hardStop);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      rmSync2(statePath, { force: true });
      releaseLock();
    }
    if (stop === "replaced") {
      const others = await otherLocalDaemons({ ecid: context.ecid });
      log(
        others.length > 0 ? `Another kody daemon for ${context.name} connected and replaced this one: ${others.map((other) => `pid ${other.pid} (${other.cmd})`).join("; ")}. It predates the one-runner lock. Stopping this daemon instead of reconnecting, so they do not keep replacing each other. Keep one: stop the other, or run \`kody update\` so both use the lock.` : `Another kody daemon for ${context.name} connected and replaced this one (not on this machine as far as kody can tell: is the same context key copied to another machine?). Stopping this daemon instead of reconnecting, so they do not keep replacing each other. Restart it with \`kody daemon restart\` once the other is gone.`
      );
      if (manager) return stayStoppedExitCode;
      return supervised ? startupRefusedExitCode : 1;
    }
    if (stop === "unreachable") return supervised ? startupRefusedExitCode : 1;
    const target = updateTo;
    if (stop === "shutdown" && !signalled && (target || restartRequested)) {
      const repair = manager ? await repairServiceProgram(serviceEnv, { ecid, log }) : { kind: "ok" };
      if (supervised) return relaunchExitCode;
      if (repair.kind === "failed") {
        log(
          `${target ? `Auto-update: staying on kody ${input.clientVersion}` : "Restart: not exiting"}, since the service could not start again.`
        );
        return await runExecutionContextCommand(input);
      }
      if (repair.kind === "ok" && manager) return relaunchExitCode;
      if (!target) {
        log(`Restart: starting kody ${input.clientVersion} again in place.`);
        return await runExecutionContextCommand(input);
      }
      const outcome = await superviseNewerVersion({
        first: target,
        selfVersion: input.clientVersion,
        args: relaunchArgs,
        log
      });
      if (outcome.kind === "exit") return outcome.code;
      log(`Auto-update: back on kody ${input.clientVersion}.`);
      return await runExecutionContextCommand(input);
    }
    if (stop === "revoked" || stop === "unknown_context") {
      const reason = stop === "revoked" ? "Kody revoked this context" : "Kody no longer knows this context (deleted)";
      markContextGoneForGood(
        input.apiUrl,
        ecid,
        stop === "revoked" ? "revoked" : "deleted"
      );
      if (manager) disableOwnService({ manager, ecid });
      log(
        `${reason}. Stopping for good${manager ? " and disabling the service" : ""}. Register again with: kody connect --name <name>`
      );
    }
    return stayStoppedExitCode;
  }
  throw new Error(
    "Usage: kody context register --name <name> [--org <slug>] | kody context list | kody context revoke <name> | kody context delete <name> | kody context cancel-run <name> <run id> | kody context policy [show | allow <path> [--mode ro|rw] | remove <path>] | kody context capability [list | add command|lan <file.json> | remove command|lan <name>] | kody context grant [show | allow <path> [--mode ro|rw] | remove <path> | lan on|off] [--context <name>] | kody context commands [status | on | off] [--context <name>] | kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...] | kody chain show | add <name> | remove <name> | kody connect --name <name> | kody daemon [--context <ec id>] | kody daemon install | status | health | logs | restart | start | stop | uninstall | auto-update [on | off | status] | kody update"
  );
}
async function resolveContextId(input) {
  if (input.ref.startsWith("ec_")) return input.ref;
  const body = await listAllExecutionContexts(input);
  const match = (body.contexts ?? []).find((c) => c.name === input.ref);
  if (!match)
    throw new Error(`No execution context named ${input.ref} in this org.`);
  return match.id;
}
function chainOf(body) {
  return body.chain ?? {};
}
function contextsById(body) {
  const contexts = body.contexts ?? [];
  return new Map(contexts.map((context) => [context.id, context]));
}
function describeChain(chain, contexts = /* @__PURE__ */ new Map()) {
  const entries = chain.entries ?? [];
  const lines = entries.map((entry, index) => {
    if (entry.kind === "cloud") return `${index + 1}. Kody cloud (always last)`;
    const known = entry.id ? contexts.get(entry.id) : void 0;
    const name = entry.name ?? known?.name;
    const label = name ? `${name} (${entry.id})` : String(entry.id);
    const offline = known?.paused ? " [paused]" : known?.status && known.status !== "online" ? ` [${known.status}]` : "";
    const skipped = entry.usable === false ? ` (skipped: ${entry.unusableReason})` : "";
    return `${index + 1}. ${label}${offline}${skipped}`;
  });
  if (chain.strict) lines.push("Strict: Kody cloud is not in this chain.");
  return lines.join("\n") || "Empty chain.";
}
var policyUsage = "Usage: kody context policy [show] | kody context policy allow <path> [--mode ro|rw] | kody context policy remove <path>";
var commandsUsage = "Usage: kody context commands [status | on | off] [--context <name>] [--json]";
async function runCommandsOptInCommand(input, [action = "status", ...extra]) {
  if (extra.length > 0 || !["status", "on", "off"].includes(action)) {
    throw new Error(commandsUsage);
  }
  const ecids = input.values.context ? [
    localContextId(input.apiUrl, input.values.context) ?? input.values.context
  ] : liveStoredContextIds(input.apiUrl);
  const gone = input.values.context ? [] : storedContextIds(input.apiUrl).filter((id) => !ecids.includes(id));
  if (action === "on" && input.values.context) {
    await loadContext({
      apiUrl: input.apiUrl,
      ecid: ecids[0],
      wrapping: wrappingKeyForStoredContext({
        apiUrl: input.apiUrl,
        ecid: ecids[0]
      })
    });
  }
  if (action !== "status") {
    await setLocalCommandsEnabled({ enabled: action === "on" });
  }
  const local = await readLocalCommandsEnabled();
  const contexts = [];
  for (const ecid of ecids) {
    try {
      const { context, privateJwk } = await loadContext({
        apiUrl: input.apiUrl,
        ecid,
        wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid })
      });
      const result = await setContextCommands({
        apiUrl: input.apiUrl,
        ecid: context.ecid,
        privateKey: await importContextKey(privateJwk),
        ...action === "status" ? {} : { enabled: action === "on" },
        ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
      });
      contexts.push({
        id: result.id,
        name: result.name,
        commands: result.commands
      });
    } catch (error) {
      if (markIfGoneForGood(input.apiUrl, ecid, error)) {
        gone.push(ecid);
        continue;
      }
      contexts.push({
        id: ecid,
        name: ecid,
        commands: null,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  const lines = [
    `Host commands on this machine: ${local ? "on" : "off"} (local opt-in, ${localPolicyPath()}).`,
    ...contexts.map(
      (context) => context.commands ? `  ${context.name}: ${context.commands.enabled ? "on" : "off"} in Kody` : `  ${context.name}: could not reach Kody (${context.error})`
    ),
    ...gone.map((id) => goneContextLine(input.apiUrl, id))
  ];
  if (contexts.length === 0) {
    lines.push(
      "  This machine has no registered execution context. Run `kody connect --name <name>` first."
    );
  }
  if (action === "on") {
    lines.push(
      "Your own runs on this context can now run any command as your OS user, with no per-command approval (runs by people you share it with never can). Every command is recorded in the context audit log. Turn it off any time: kody context commands off, the desktop app, or the website."
    );
  } else if (action === "off") {
    lines.push("Background commands started by runs were stopped.");
  } else if (!local) {
    lines.push("Turn them on with: kody context commands on");
  }
  out(
    input,
    {
      local: { enabled: local, path: localPolicyPath() },
      contexts,
      ...gone.length > 0 ? { goneForGood: gone } : {}
    },
    lines.join("\n")
  );
  const refusedTarget = Boolean(input.values.context) && gone.length > 0;
  return contexts.some((context) => context.error) || refusedTarget ? 1 : 0;
}
function advertisedCapabilitiesOf(policy) {
  const names = folderCapabilityNames(policy.fs);
  return advertisedMachineCapabilities(
    policy.capabilities,
    policy.fs.map((rule, index) => ({ ...rule, name: names[index] }))
  );
}
async function reportCapabilitiesToKody(input, policy) {
  const reported = [];
  const gone = storedContextIds(input.apiUrl).filter(
    (id) => isContextGoneForGood(input.apiUrl, id)
  );
  for (const ecid of liveStoredContextIds(input.apiUrl)) {
    try {
      const { context, privateJwk } = await loadContext({
        apiUrl: input.apiUrl,
        ecid,
        wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid })
      });
      const result = await syncContextCapabilities({
        apiUrl: input.apiUrl,
        ecid: context.ecid,
        privateKey: await importContextKey(privateJwk),
        capabilities: advertisedCapabilitiesOf(policy),
        ...input.fetchFn ? { fetchFn: input.fetchFn } : {}
      });
      reported.push({ id: result.id, name: result.name });
    } catch (error) {
      if (markIfGoneForGood(input.apiUrl, ecid, error)) {
        gone.push(ecid);
        continue;
      }
      reported.push({
        id: ecid,
        name: ecid,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return {
    reported,
    lines: reported.map(
      (context) => context.error ? `  ${context.name}: could not tell Kody (${context.error}). The daemon reports it when it next starts.` : `  ${context.name}: Kody knows about it.`
    ).concat(gone.map((id) => goneContextLine(input.apiUrl, id)))
  };
}
function markIfGoneForGood(apiUrl, ecid, error) {
  if (!isPermanentContextRefusal(error)) return false;
  markContextGoneForGood(
    apiUrl,
    ecid,
    error.reason === "revoked" ? "revoked" : "deleted"
  );
  return true;
}
function goneContextLine(apiUrl, ecid) {
  const name = readStoredContext(apiUrl, ecid)?.name;
  return `  ${name ? `${name} (${ecid})` : ecid}: Kody revoked or deleted it, so it was skipped. Remove it from this machine with: kody daemon uninstall --context ${ecid}`;
}
function describeSandbox(sandbox) {
  if (sandbox === false) return "off (runs as you, unsandboxed)";
  const network = sandbox?.network ?? "none";
  return [
    `writes its cwd and temp folder${sandbox?.write?.length ? ` plus ${sandbox.write.join(", ")}` : ""}`,
    `network ${Array.isArray(network) ? network.join(", ") : network}`,
    ...sandbox?.localhost ? ["localhost"] : [],
    ...sandbox?.read?.length ? [`reads ${sandbox.read.join(", ")}`] : []
  ].join("; ");
}
var capabilityUsage = "Usage: kody context capability [list] | kody context capability add command|lan <file.json> | kody context capability remove command|lan <name> [--json]";
async function runCapabilityCommand(input, [action = "list", kind, target, ...extra]) {
  const file = localPolicyPath();
  const describe = (capabilities) => {
    const commands = capabilities?.commands ?? [];
    const lan = capabilities?.lan ?? [];
    if (commands.length === 0 && lan.length === 0) {
      return `This machine defines no named commands or local network destinations (${file}).`;
    }
    return [
      `Machine access defined on this machine (${file}):`,
      ...commands.flatMap((command) => [
        `  command ${command.name}${command.description ? `: ${command.description}` : ""}`,
        `    runs ${command.exec.join(" ")}`,
        ...describeMachineCommandArgs(command).map(
          (shape) => `    allows ${shape}`
        ),
        `    sandbox (runs that are not your personal work): ${describeSandbox(command.sandbox)}`
      ]),
      ...lan.map(
        (entry) => `  lan ${entry.name}${entry.description ? `: ${entry.description}` : ""} (${entry.hosts.join(", ")} ports ${entry.ports.join(", ")})`
      ),
      'Kody knows these by name. Your runs use a command with kody.command.run({ capability: "<name>", args: [...] }). They reach a local network destination with a plain fetch to one of its addresses and ports.'
    ].join("\n");
  };
  if (action === "list") {
    if (kind !== void 0) throw new Error(capabilityUsage);
    const policy2 = await readLocalPolicy(file);
    out(
      input,
      {
        path: file,
        capabilities: policy2.capabilities ?? { commands: [], lan: [] }
      },
      describe(policy2.capabilities)
    );
    return 0;
  }
  if (action !== "add" && action !== "remove" || kind !== "command" && kind !== "lan" || !target || extra.length > 0) {
    throw new Error(capabilityUsage);
  }
  if (action === "remove") {
    const { policy: policy2, removed } = await removeLocalCapability({
      kind,
      name: target,
      policyPath: file
    });
    const kody2 = await reportCapabilitiesToKody(input, policy2);
    out(
      input,
      {
        path: file,
        removed,
        capabilities: policy2.capabilities,
        contexts: kody2.reported
      },
      [
        removed ? `Removed ${kind} "${target}". Anyone granted it in Kody loses it.` : `No ${kind} named "${target}" is defined, so there is nothing to remove.`,
        ...kody2.lines,
        describe(policy2.capabilities)
      ].join("\n")
    );
    return 0;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync2(target, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not read ${target} as JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const definition = kind === "command" ? parseMachineCommandDefinition(parsed) : parseMachineLanDefinition(parsed);
  const { policy, replaced } = await setLocalCapability({
    kind,
    definition,
    policyPath: file
  });
  const kody = await reportCapabilitiesToKody(input, policy);
  out(
    input,
    {
      path: file,
      replaced,
      capabilities: policy.capabilities,
      contexts: kody.reported
    },
    [
      `${replaced ? "Replaced" : "Added"} ${kind} "${definition.name}".`,
      ...kody.lines,
      describe(policy.capabilities)
    ].join("\n")
  );
  return 0;
}
async function runPolicyCommand(input, [action, path, ...extra]) {
  const file = localPolicyPath();
  const describe = (rules) => rules.length === 0 ? `No host folders are allowed on this machine (${file}). Execution-context runs only see their virtual filesystem.` : [
    `Host folders this machine allows (${file}):`,
    ...rules.map(
      (rule, index) => `  ${rule.mode}  ${rule.path}  (${folderCapabilityNames(rules)[index]})`
    ),
    "In parentheses: the name Kody knows the folder by. This is the local policy. A run can use a folder only if its context server grant (grant.fs) also lists it; the narrower mode wins."
  ].join("\n");
  const grantNotes = (fs) => machineGrantNotes({
    apiUrl: input.apiUrl,
    ...input.org ? { org: input.org } : {},
    ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
    token: input.token,
    policyFs: fs
  });
  if (action === void 0 || action === "show") {
    const policy = await readLocalPolicy(file);
    const serverGrant = await grantNotes(policy.fs);
    out(
      input,
      { path: file, ...policy, serverGrant },
      `${describe(policy.fs)}${describeMachineGrantNotes(serverGrant)}`
    );
    return 0;
  }
  if (!path || extra.length > 0) throw new Error(policyUsage);
  if (action === "allow") {
    const mode = input.values.mode ?? "ro";
    if (mode !== "ro" && mode !== "rw") {
      throw new Error("--mode must be ro (read-only) or rw (read-write).");
    }
    const { policy, added } = await allowLocalPath({
      path,
      mode,
      policyPath: file
    });
    const serverGrant = await grantNotes(policy.fs);
    out(
      input,
      { path: file, ...policy, serverGrant },
      `Allowed ${added.path} (${added.mode}) in this machine's local policy. Running daemons pick this up within a few seconds. This does not change the context's server grant.
${describe(policy.fs)}${describeMachineGrantNotes(serverGrant)}`
    );
    return 0;
  }
  if (action === "remove") {
    const { policy, removed } = await removeLocalPath({
      path,
      policyPath: file
    });
    out(
      input,
      { path: file, removed, ...policy },
      `${removed ? `Removed ${path}.` : `${path} was not in the policy.`}
${describe(policy.fs)}`
    );
    return 0;
  }
  throw new Error(policyUsage);
}
var daemonLogBufferLines = 500;
function daemonLogLine(line, now = /* @__PURE__ */ new Date()) {
  return `${now.toISOString()} ${line}`;
}
function recentDaemonLog(logPath, buffered, lines) {
  if (logPath && existsSync(logPath)) {
    try {
      const text = readFileSync2(logPath, "utf8");
      return text.split(/\r?\n/).filter(Boolean).slice(-lines);
    } catch {
    }
  }
  return buffered.slice(-lines);
}
function appendOutputTo(path) {
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = ((chunk, ...rest) => {
      try {
        appendFileSync(path, chunk, { mode: 384 });
      } catch {
      }
      return write(chunk, ...rest);
    });
  }
}
export {
  daemonLogLine,
  runExecutionContextCommand
};
