import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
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

// src/local-secrets.ts
import { spawn as nodeSpawn } from "node:child_process";
var localReadOperationPath = "v1/secrets/local-read";
function envNameForSecret(name) {
  const provider = /^secret\/[^:]+:(.+)$/.exec(name.trim());
  const base = provider ? (provider[1] ?? "").split("/").pop() ?? "" : name;
  const snake = base.trim().replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
  if (!snake) {
    throw new Error(
      `Cannot pick an environment variable name for "${name}". Use --secret ${name}=NAME.`
    );
  }
  return /^[0-9]/.test(snake) ? `_${snake}` : snake;
}
var envNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
function parseRunSecretFlags(flags) {
  const seen = /* @__PURE__ */ new Set();
  return flags.map((flag) => {
    const at = flag.lastIndexOf("=");
    const name = (at > 0 ? flag.slice(0, at) : flag).trim();
    const envName = at > 0 ? flag.slice(at + 1).trim() : envNameForSecret(name);
    if (!name) throw new Error("--secret needs a secret name.");
    if (!envNamePattern.test(envName)) {
      throw new Error(
        `"${envName}" is not a valid environment variable name. Use letters, digits, and underscores.`
      );
    }
    if (seen.has(envName)) {
      throw new Error(`Two secrets would both set ${envName}.`);
    }
    seen.add(envName);
    return { name, envName };
  });
}
function parseSecretFormat(value) {
  if (value === void 0) return "raw";
  if (value === "raw" || value === "env" || value === "json") return value;
  throw new Error("--format must be raw, env, or json.");
}
function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
function formatLocalSecrets(secrets, format) {
  switch (format) {
    case "raw": {
      if (secrets.length !== 1) {
        throw new Error(
          "Raw output prints one secret. Use --format env or --format json for more."
        );
      }
      return secrets[0]?.value ?? "";
    }
    case "env":
      return `${secrets.map(
        (secret) => `${envNameForSecret(secret.name)}=${shellQuote(secret.value)}`
      ).join("\n")}
`;
    case "json":
      return `${JSON.stringify(
        Object.fromEntries(
          secrets.map((secret) => [secret.name, secret.value])
        )
      )}
`;
  }
}
async function fetchLocalSecrets(input) {
  const result = await openApiRequest({
    ...input,
    method: "POST",
    path: localReadOperationPath,
    body: { names: [...input.names], command: input.command }
  });
  const secrets = result && typeof result === "object" && "secrets" in result ? result.secrets : null;
  if (!Array.isArray(secrets) || !secrets.every(
    (entry) => entry && typeof entry === "object" && typeof entry.name === "string" && typeof entry.value === "string"
  )) {
    throw new Error("Kody returned no secrets.");
  }
  return secrets;
}
var revealRequiredMessage = "Refusing to print secret values to a terminal. Pipe the output, pass --reveal to show them here, or use kody run to hand them to a program.";
async function runWithSecrets(input) {
  const [command, ...args] = input.argv;
  if (!command) throw new Error("kody run needs a command after --.");
  const spawnFn = input.spawnFn ?? nodeSpawn;
  const child = spawnFn(command, args, {
    stdio: "inherit",
    env: { ...input.baseEnv ?? process.env, ...input.env }
  });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const forward = (signal) => {
    child.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  try {
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code !== null) return resolve(code);
        const numbers = {
          SIGHUP: 1,
          SIGINT: 2,
          SIGTERM: 15,
          SIGKILL: 9
        };
        resolve(128 + (signal ? numbers[signal] ?? 1 : 1));
      });
    });
  } finally {
    for (const signal of signals) process.off(signal, forward);
  }
}
export {
  envNameForSecret,
  fetchLocalSecrets,
  formatLocalSecrets,
  parseRunSecretFlags,
  parseSecretFormat,
  revealRequiredMessage,
  runWithSecrets
};
