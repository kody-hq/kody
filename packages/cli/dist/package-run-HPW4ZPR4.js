import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  abortOnInterrupt
} from "./chunk-5UOOKQMI.js";
import {
  checkSizeAdvice,
  sourceSizes
} from "./chunk-ZRILB4Y5.js";
import "./chunk-S65IDIQT.js";
import "./chunk-HK4AN7IP.js";
import "./chunk-KLWZNGUQ.js";
import {
  packageCheckBody
} from "./chunk-LQLEFN7F.js";
import "./chunk-JCF2MU6I.js";
import "./chunk-4AIY5PXU.js";
import "./chunk-7PQPGAFX.js";
import {
  OpenApiError,
  callOpenApiOperation,
  openApiRequest
} from "./chunk-AVZBNYZ7.js";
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

// src/package-run.ts
var terminalRunStatuses = /* @__PURE__ */ new Set([
  "complete",
  "errored",
  "terminated",
  "cancelled"
]);
var PackageRunCancelledError = class extends Error {
  constructor(workflowId, cancelled = true) {
    super(
      cancelled ? `Cancelled run ${workflowId}.` : `Stopped following run ${workflowId}, but could not cancel it (cancelling needs \`job:execute\`); it keeps running on Kody.`
    );
    this.name = "PackageRunCancelledError";
  }
};
var PackageRunFailedError = class extends Error {
  workflowId;
  runStatus;
  reason;
  /** How to retry when retrying is the fix; null when it is not. */
  retryHint;
  constructor(input) {
    const retryHint = input.retryHint ?? null;
    super(retryHint ? `${input.reason} ${retryHint}` : input.reason);
    this.name = "PackageRunFailedError";
    this.workflowId = input.workflowId;
    this.runStatus = input.status;
    this.reason = input.reason;
    this.retryHint = retryHint;
  }
};
function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function readProgress(value) {
  const record = asRecord(value);
  if (!record || typeof record.phase !== "string" || typeof record.message !== "string") {
    return null;
  }
  return {
    phase: record.phase,
    message: record.message,
    ...typeof record.done === "number" ? { done: record.done } : {},
    ...typeof record.total === "number" ? { total: record.total } : {}
  };
}
function readDispatchedWorkflowId(value) {
  const record = asRecord(value);
  return record?.status === "dispatched" && typeof record.workflow_id === "string" && record.workflow_id ? record.workflow_id : null;
}
async function sleep(ms, signal) {
  await new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
var maxTransientPollFailures = 6;
var transientNetworkErrorCodePattern = /^(?:ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|UND_ERR_SOCKET|UND_ERR_BODY_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_CONNECT_TIMEOUT)$/;
function hasTransientNetworkCode(error) {
  if (!error || typeof error !== "object") return false;
  const code = error.code;
  if (typeof code === "string" && transientNetworkErrorCodePattern.test(code)) {
    return true;
  }
  return hasTransientNetworkCode(error.cause);
}
function isTransientPollError(error) {
  if (error instanceof OpenApiError) {
    if (error.status === 408 || error.status === 429 || error.status !== null && error.status >= 500) {
      return true;
    }
    return error.status === null && error.sent !== void 0;
  }
  if (error instanceof TypeError) return true;
  return hasTransientNetworkCode(error);
}
function transientPollRetryDelayMs(error, failures, pollMs) {
  const baseMs = pollMs ?? 1500;
  const backoffMs = Math.min(15e3, baseMs * 2 ** (failures - 1));
  if (pollMs !== void 0) return backoffMs;
  const retryAfterMs = error instanceof OpenApiError && typeof error.retryAfterSeconds === "number" && error.retryAfterSeconds > 0 ? Math.min(65e3, error.retryAfterSeconds * 1e3) : 0;
  return Math.max(backoffMs, retryAfterMs);
}
async function followPackageRun(input) {
  const { workflowId, onProgress, signal, pollMs, ...client } = input;
  let lastProgress = "";
  let consecutivePollFailures = 0;
  for (; ; ) {
    if (signal?.aborted) {
      const cancelled = await callOpenApiOperation({
        ...client,
        operationId: "workflowRunCancel",
        params: { id: workflowId }
      }).then(
        () => true,
        () => false
      );
      throw new PackageRunCancelledError(workflowId, cancelled);
    }
    let run;
    try {
      run = asRecord(
        await callOpenApiOperation({
          ...client,
          operationId: "packageRunResult",
          params: { workflow_id: workflowId },
          ...signal ? { signal } : {}
        })
      );
      consecutivePollFailures = 0;
    } catch (error) {
      if (signal?.aborted) continue;
      if (!isTransientPollError(error) || consecutivePollFailures >= maxTransientPollFailures) {
        throw error;
      }
      consecutivePollFailures += 1;
      const statusLabel = error instanceof OpenApiError && error.status !== null ? `HTTP ${error.status}` : "network error";
      const reqIdSuffix = error instanceof OpenApiError && error.requestId ? `, request id ${error.requestId}` : "";
      const retryProgress = {
        phase: "poll_retry",
        message: `Transient error polling run ${workflowId} (${statusLabel}${reqIdSuffix}); retrying (${consecutivePollFailures}/${maxTransientPollFailures})...`
      };
      const key = JSON.stringify(retryProgress);
      if (key !== lastProgress) {
        lastProgress = key;
        onProgress?.(retryProgress);
      }
      await sleep(
        transientPollRetryDelayMs(error, consecutivePollFailures, pollMs),
        signal
      );
      continue;
    }
    const progress = readProgress(run?.progress);
    if (progress) {
      const key = JSON.stringify(progress);
      if (key !== lastProgress) {
        lastProgress = key;
        onProgress?.(progress);
      }
    }
    const result = asRecord(run?.result);
    if (result) return result;
    const status = typeof run?.status === "string" ? run.status : null;
    if (!status) {
      throw new PackageRunFailedError({
        workflowId,
        status: "unknown",
        reason: `Run ${workflowId} was not found.`
      });
    }
    if (terminalRunStatuses.has(status)) {
      const lastError = typeof run?.last_error === "string" && run.last_error.trim() ? run.last_error : null;
      throw new PackageRunFailedError({
        workflowId,
        status,
        reason: status === "complete" ? `Run ${workflowId} completed, but its result is no longer stored.` : lastError ?? `Run ${workflowId} ended ${status} before Kody recorded why. Retry; if it fails the same way, report run ${workflowId}.`,
        retryHint: typeof run?.retry_hint === "string" && run.retry_hint ? run.retry_hint : null
      });
    }
    await sleep(pollMs ?? 1500, signal);
  }
}
async function reconcilePublishRunFailure(input) {
  const readState = async () => input.packageId ? await input.readPackageState(input.packageId).catch(() => null) : null;
  const canConfirmByCommit = Boolean(input.intendedCommit) && input.hasAssetChanges !== true;
  if (input.error instanceof PackageRunFailedError) {
    if (input.packageId && canConfirmByCommit && input.intendedCommit) {
      const pkg2 = await readState();
      if (pkg2 && pkg2.published_commit === input.intendedCommit && pkg2.serving_commit === input.intendedCommit) {
        return {
          status: "published",
          published_commit: input.intendedCommit,
          serving_commit: input.intendedCommit,
          workflow_id: input.workflowId,
          partial_follow_up: true,
          follow_up_error: input.error.reason,
          message: `Commit ${input.intendedCommit.slice(0, 12)} is published and serving, but workflow ${input.workflowId} reported an error during follow-up (${input.error.reason}). No retry is needed.`
        };
      }
    }
    return {
      status: "failed",
      workflow_id: input.error.workflowId,
      run_status: input.error.runStatus,
      message: input.error.reason,
      retryable: input.error.retryHint !== null,
      retry_hint: input.error.retryHint
    };
  }
  if (!isTransientPollError(input.error)) return null;
  const errorDetail = input.error instanceof Error ? input.error.message : String(input.error);
  const pkg = await readState();
  if (canConfirmByCommit && input.intendedCommit && pkg && pkg.published_commit === input.intendedCommit && pkg.serving_commit === input.intendedCommit) {
    return {
      status: "published",
      published_commit: input.intendedCommit,
      serving_commit: input.intendedCommit,
      workflow_id: input.workflowId,
      partial_follow_up: true,
      follow_up_error: errorDetail,
      message: `Commit ${input.intendedCommit.slice(0, 12)} is published and serving, but polling workflow ${input.workflowId} did not finish (${errorDetail}). No retry is needed.`
    };
  }
  const stateNote = pkg ? ` Current package state: published_commit=${pkg.published_commit ?? "none"}, serving_commit=${pkg.serving_commit ?? "none"}.` : "";
  return {
    status: "uncertain",
    workflow_id: input.workflowId,
    ...input.intendedCommit ? { intended_commit: input.intendedCommit } : {},
    ...pkg ? {
      published_commit: pkg.published_commit,
      serving_commit: pkg.serving_commit
    } : {},
    error: errorDetail,
    message: `Publish workflow ${input.workflowId} was dispatched, but Kody could not confirm the final result (${errorDetail}).${stateNote} Run a read-only status check with \`kody api packageRunResult --params '{"workflow_id":"${input.workflowId}"}'\` or \`packageGet\` before retrying.`
  };
}
async function runDurablePackageCheck(input) {
  const { tree, skipArtifactBuild, onProgress, signal, pollMs, ...client } = input;
  const sizes = sourceSizes(tree);
  if (sizes.encoded_bytes > 24 * 1024 * 1024)
    throw new Error(
      "Check upload exceeds 25,165,824 encoded bytes. " + JSON.stringify(sizes) + " Move generated assets to a Git-ignored kody.app.assets directory before publishing." + checkSizeAdvice(tree)
    );
  const upload = asRecord(
    await openApiRequest({
      ...client,
      method: "POST",
      path: "/v1/packages/check-uploads",
      body: packageCheckBody(tree)
    })
  );
  if (typeof upload?.upload_id !== "string") {
    throw new Error("The package tree upload returned no upload_id.");
  }
  const workflowId = readDispatchedWorkflowId(
    await callOpenApiOperation({
      ...client,
      operationId: "packageCheck",
      params: {
        upload_id: upload.upload_id,
        ...skipArtifactBuild ? { skip_artifact_build: true } : {}
      }
    })
  );
  if (!workflowId) {
    throw new Error("packageCheck returned an unexpected response.");
  }
  return await followPackageRun({
    ...client,
    workflowId,
    ...onProgress ? { onProgress } : {},
    ...signal ? { signal } : {},
    ...pollMs !== void 0 ? { pollMs } : {}
  });
}
function formatPackageRunProgress(progress) {
  return progress.message;
}
export {
  PackageRunCancelledError,
  PackageRunFailedError,
  abortOnInterrupt,
  followPackageRun,
  formatPackageRunProgress,
  readDispatchedWorkflowId,
  reconcilePublishRunFailure,
  runDurablePackageCheck
};
