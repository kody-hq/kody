import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import "./chunk-XNDQ27F5.js";

// src/target.ts
var targetEnvVar = "KODY_TARGET";
function defaultTargetFor(command) {
  switch (command) {
    case "dev":
      return "mock";
    case "execute":
    case "search":
    case "whoami":
      return "prod";
    default: {
      const exhaustive = command;
      throw new Error(
        `Unhandled command for target default: ${String(exhaustive)}`
      );
    }
  }
}
function resolveTarget(input) {
  const env = input.env ?? process.env;
  const raw = input.flag ?? env[targetEnvVar];
  if (raw === void 0 || raw === "") {
    return defaultTargetFor(input.command);
  }
  return parseTargetFlag(raw);
}
function parseTargetFlag(value) {
  const normalized = value.trim().toLowerCase();
  if (normalized === "prod" || normalized === "mock") return normalized;
  throw new Error(
    `\`--target\` must be \`prod\` or \`mock\` (got ${JSON.stringify(value)}). Example: \`kody execute --target mock --code '\u2026'\`.`
  );
}
export {
  parseTargetFlag,
  resolveTarget,
  targetEnvVar
};
