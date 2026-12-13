import { config, platform } from "./config.ts";

type ErrorLike = { name?: unknown; message?: unknown; stack?: unknown };

export function serializeRuntimeError(error: unknown) {
  const errorLike = error as ErrorLike | null | undefined;
  return {
    name:
      errorLike && typeof errorLike.name === "string"
        ? errorLike.name
        : "Error",
    message:
      errorLike && typeof errorLike.message === "string"
        ? errorLike.message
        : String(error),
  };
}

/**
 * Mirrors `rewriteNullPackagesInvokeErrorMessage` for the fetch and realtime
 * catch paths. `config.rewriteNullPackagesInvoke` is precomputed at worker
 * build from the hydrated module graph.
 */
function rewriteNullPackagesInvokeErrorMessage(originalMessage: string) {
  if (!config.rewriteNullPackagesInvoke) return null;
  if (
    !/Cannot read properties of null \(reading 'invoke'\)/.test(originalMessage)
  ) {
    return null;
  }
  if (originalMessage.includes(platform.packagesUnboundNextStep)) return null;
  let unboundHelper = originalMessage;
  if (
    !/The optional kody:runtime export "packages" is not bound in this execution context/.test(
      originalMessage,
    )
  ) {
    const helperSeparator = /[.!?]\s*$/.test(originalMessage) ? " " : ". ";
    unboundHelper =
      originalMessage + helperSeparator + platform.packagesUnboundHelperSuffix;
  }
  const nextStepSeparator = /[.!?]\s*$/.test(unboundHelper) ? " " : ". ";
  return unboundHelper + nextStepSeparator + platform.packagesUnboundNextStep;
}

export function enrichUnboundPackagesInvokeError(error: unknown) {
  const errorLike = error as ErrorLike | null | undefined;
  const originalMessage =
    errorLike && typeof errorLike.message === "string"
      ? errorLike.message
      : String(error);
  const rewrittenMessage =
    rewriteNullPackagesInvokeErrorMessage(originalMessage);
  if (!rewrittenMessage) return error;
  const enriched = new Error(rewrittenMessage);
  enriched.name =
    errorLike && typeof errorLike.name === "string" ? errorLike.name : "Error";
  if (errorLike && typeof errorLike.stack === "string") {
    enriched.stack = errorLike.stack.replace(originalMessage, rewrittenMessage);
  }
  return enriched;
}
