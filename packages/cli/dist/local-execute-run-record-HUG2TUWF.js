import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  assertTokenSafeApiUrl,
  capabilityProxyUrl
} from "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import {
  cliApiHeaders
} from "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/local-execute-run-record.ts
var localExecuteRunBeginPath = "v1/local-execute/runs";
var localExecuteRunHeartbeatPath = "v1/local-execute/runs/heartbeat";
var localExecuteRunFinishPath = "v1/local-execute/runs/finish";
var localExecuteRunReportTimeoutMs = 1e4;
var localExecuteRunHeartbeatIntervalMs = 6e4;
var LocalExecuteRunReportStatusError = class extends Error {
  status;
  constructor(path, status) {
    super(`${path} answered ${status}`);
    this.status = status;
  }
};
async function post(client, path, body) {
  const url = capabilityProxyUrl(client.apiUrl, path);
  if (client.org) url.searchParams.set("org", client.org);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`${path} timed out`)),
    localExecuteRunReportTimeoutMs
  );
  try {
    const response = await (client.fetchFn ?? fetch)(url, {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${client.token}`,
        ...cliApiHeaders()
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const json = await response.json().catch(() => null);
    if (controller.signal.aborted) throw controller.signal.reason;
    if (!response.ok || !json) {
      throw new LocalExecuteRunReportStatusError(path, response.status);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}
function resultErrorMessage(result) {
  const text = result.content.find((part) => typeof part.text === "string");
  return text?.text?.slice(0, 4e3);
}
async function withLocalExecuteRunRecord(client, run) {
  assertTokenSafeApiUrl(client.apiUrl);
  let warned = false;
  const warn = (error) => {
    if (warned) return;
    warned = true;
    client.onWarning?.(
      `Could not report this local run to Kody Activity (${error instanceof Error ? error.message : String(error)}). The run is unaffected.`
    );
  };
  let runId = null;
  try {
    const begun = await post(
      client,
      localExecuteRunBeginPath,
      client.conversationId !== void 0 ? { conversationId: client.conversationId } : {}
    );
    runId = typeof begun.runId === "string" ? begun.runId : null;
  } catch (error) {
    warn(error);
  }
  let heartbeatTimer = null;
  let heartbeatInFlight = false;
  const stopHeartbeat = () => {
    if (!heartbeatTimer) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  };
  if (runId) {
    const activeRunId = runId;
    heartbeatTimer = setInterval(() => {
      if (!heartbeatTimer || heartbeatInFlight) return;
      heartbeatInFlight = true;
      void post(client, localExecuteRunHeartbeatPath, { runId: activeRunId }).catch((error) => {
        if (error instanceof LocalExecuteRunReportStatusError && (error.status === 400 || error.status === 404)) {
          stopHeartbeat();
        }
      }).finally(() => {
        heartbeatInFlight = false;
      });
    }, localExecuteRunHeartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }
  const finish = async (body) => {
    stopHeartbeat();
    if (!runId) return;
    try {
      await post(client, localExecuteRunFinishPath, { runId, ...body });
    } catch (error) {
      warn(error);
    }
  };
  let result;
  try {
    result = await run();
  } catch (error) {
    await finish({
      status: "error",
      errorName: error instanceof Error ? error.name.slice(0, 200) : "Error",
      errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 4e3)
    });
    throw error;
  } finally {
    stopHeartbeat();
  }
  const errorMessage = result.isError ? resultErrorMessage(result) : void 0;
  await finish(
    result.isError ? {
      status: "error",
      ...errorMessage ? { errorMessage } : {}
    } : { status: "success" }
  );
  return result;
}
export {
  localExecuteRunBeginPath,
  localExecuteRunFinishPath,
  localExecuteRunHeartbeatIntervalMs,
  localExecuteRunHeartbeatPath,
  localExecuteRunReportTimeoutMs,
  withLocalExecuteRunRecord
};
