import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  egressPolicyFromGrant
} from "./chunk-RNNGFGYN.js";
import "./chunk-XNDQ27F5.js";

// ../shared/src/execution-result-limit.ts
var defaultExecutionResponseLimitBytes = 102400;
function limitExecutionResultValue(value, responseLimitBytes) {
  if (typeof value === "string") {
    const returnedBytes2 = getUtf8ByteLength(value);
    if (returnedBytes2 <= responseLimitBytes) {
      return {
        value,
        displayText: value,
        returnedBytes: returnedBytes2,
        truncated: false
      };
    }
    const note2 = `Returned value was ${returnedBytes2.toLocaleString()} bytes, exceeding responseLimit ${responseLimitBytes.toLocaleString()} bytes; output was truncated. Project fields before returning.`;
    return {
      value: truncateUtf8String(value, responseLimitBytes),
      returnedBytes: returnedBytes2,
      truncated: true,
      note: note2
    };
  }
  const compactSerialized = JSON.stringify(value) ?? "undefined";
  const returnedBytes = getUtf8ByteLength(compactSerialized);
  if (returnedBytes <= responseLimitBytes) {
    const prettySerialized = stringifyExecutionValueForOutput(value);
    return {
      value,
      displayText: getUtf8ByteLength(prettySerialized) <= responseLimitBytes ? prettySerialized : compactSerialized,
      returnedBytes,
      truncated: false
    };
  }
  const note = `Returned value was ${returnedBytes.toLocaleString()} bytes, exceeding responseLimit ${responseLimitBytes.toLocaleString()} bytes; output was truncated. Project fields before returning.`;
  const truncatedValue = {
    truncated: true,
    type: describeExecutionValue(value)
  };
  return {
    value: truncatedValue,
    displayText: JSON.stringify(truncatedValue, null, 2) ?? "undefined",
    returnedBytes,
    truncated: true,
    note
  };
}
function formatLimitedExecutionOutput(input) {
  const text = input.displayText ?? stringifyExecutionValueForOutput(input.value);
  if (!input.truncated) return text;
  return `${text}

--- TRUNCATED ---
${input.note}`;
}
function limitExecutionContextRunResult(result, responseLimitBytes = defaultExecutionResponseLimitBytes, options) {
  if (options?.structuredOnly) result = { ...result, content: [] };
  if (result.isError) return result;
  const structured = result.structuredContent;
  if (!structured || !Object.hasOwn(structured, "result")) return result;
  if (structured.result === void 0) return result;
  const limited = limitExecutionResultValue(
    structured.result,
    responseLimitBytes
  );
  if (!limited.truncated) {
    const firstBlock = result.content[0];
    if (typeof firstBlock === "object" && firstBlock !== null && "type" in firstBlock && firstBlock.type === "text" && "text" in firstBlock && firstBlock.text !== limited.displayText && firstBlock.text === stringifyExecutionValueForOutput(structured.result)) {
      return {
        ...result,
        content: [
          { ...firstBlock, text: limited.displayText },
          ...result.content.slice(1)
        ]
      };
    }
    return result;
  }
  const outputText = formatLimitedExecutionOutput(limited);
  const trailingBlocks = result.content.slice(1);
  return {
    ...result,
    content: options?.structuredOnly ? [] : [{ type: "text", text: outputText }, ...trailingBlocks],
    structuredContent: {
      ...structured,
      result: limited.value,
      truncated: true,
      returnedBytes: limited.returnedBytes,
      note: limited.note
    }
  };
}
function stringifyExecutionValueForOutput(value) {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? "undefined";
}
function truncateUtf8String(value, maxBytes) {
  const encoder = new TextEncoder();
  let usedBytes = 0;
  let result = "";
  for (const character of value) {
    const characterBytes = encoder.encode(character).byteLength;
    if (usedBytes + characterBytes > maxBytes) break;
    result += character;
    usedBytes += characterBytes;
  }
  return result;
}
function getUtf8ByteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}
function describeExecutionValue(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

// src/execution-context/run-executor.ts
async function runContextRun(input) {
  const source = input.request.source;
  if (source.kind === "publish-build") {
    const { runContextPublishBuild } = await import("./local-publish-build-FIOCK6FJ.js");
    try {
      const built = await runContextPublishBuild({
        signal: input.signal,
        source,
        userId: input.request.requestedBy.userId,
        apiUrl: input.apiUrl,
        ...input.onBuildLog ? { onOutput: input.onBuildLog } : {}
      });
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: `Built ${built.targets} targets at ${built.commit.slice(0, 12)} in ${built.buildMs} ms.`
          }
        ],
        structuredContent: { publishBuild: built }
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: error instanceof Error ? error.message : String(error)
          }
        ]
      };
    }
  }
  const hostCommands = input.hostCommands;
  const { runLocalExecute } = await import("./local-execute-MQ73AOUT.js");
  let timing;
  const result = await runLocalExecute({
    code: source.code,
    params: input.request.params,
    ...input.request.conversationId ? { conversationId: input.request.conversationId } : {},
    token: "execution-context-run",
    apiUrl: input.apiUrl,
    fetchFn: input.fetchFn,
    signal: input.signal,
    ...input.workerTracker ? { workerTracker: input.workerTracker } : {},
    egress: egressPolicyFromGrant(
      input.egress ?? { mode: "public" },
      input.lan
    ),
    ...input.lanStillCovers ? { lanStillCovers: input.lanStillCovers } : {},
    ...input.hostFs ? { hostFs: input.hostFs } : {},
    ...hostCommands ? {
      hostCommands: async (call) => await hostCommands.call(call.name, call.args, {
        runId: input.request.runId,
        requesterUserId: input.request.requestedBy.userId,
        // The run's signal: a cancel or deadline kills a foreground command.
        signal: input.signal,
        authorize: call.authorize,
        ...input.request.sharedRun === true ? { namedOnly: true } : {},
        // The server checks the rollout and personal org (ADR 0108).
        ...!input.request.sandboxHostCommands ? {} : {
          sandbox: "required",
          requesterOrgId: input.request.requestedBy.orgId,
          hostMounts: () => input.hostFs?.().mounts ?? []
        }
      })
    } : {},
    ...input.packageGraphCache ? {
      packageGraphCache: (imports) => input.packageGraphCache.slot({
        apiUrl: input.apiUrl,
        requester: `${input.request.requestedBy.orgId}:${input.request.requestedBy.userId}`,
        imports
      })
    } : {},
    onTiming: (value) => {
      timing = value;
    }
  });
  const responseLimitBytes = Math.min(
    input.request.responseLimit ?? defaultExecutionResponseLimitBytes,
    Math.max(
      defaultExecutionResponseLimitBytes,
      input.request.limits.maxResultBytes
    )
  );
  return limitExecutionContextRunResult(
    {
      isError: result.isError === true,
      content: Array.isArray(result.content) ? result.content : [],
      ...result.structuredContent && typeof result.structuredContent === "object" ? {
        structuredContent: result.structuredContent
      } : {},
      ...timing ? { timing } : {}
    },
    responseLimitBytes,
    { structuredOnly: input.request.structuredResultOnly }
  );
}
export {
  runContextRun
};
