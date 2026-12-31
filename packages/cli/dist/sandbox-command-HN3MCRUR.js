import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  parseSandboxDeclaration,
  readLocalPolicy,
  sandboxLaunch
} from "./chunk-SACM57UX.js";
import "./chunk-DMQND47D.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/execution-context/sandbox-command.ts
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
var sandboxUsage = "Usage: kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]";
async function runSandboxCommand(input, [action, program, ...args]) {
  const warn = input.warn ?? ((line) => process.stderr.write(`${line}
`));
  if (action !== "exec" || !program) throw new Error(sandboxUsage);
  if (input.values.name && input.values.file) {
    throw new Error(`Pass --name or --file, not both. ${sandboxUsage}`);
  }
  let declaration = {};
  if (input.values.file) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(input.values.file, "utf8"));
    } catch (error) {
      throw new Error(
        `Could not read ${input.values.file} as JSON: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    const result = parseSandboxDeclaration(parsed, input.values.file);
    if (result === false || result === void 0) {
      throw new Error(
        `${input.values.file} must hold a sandbox object like {"write": ["/path"], "network": ["registry.npmjs.org"]}.`
      );
    }
    declaration = result;
  } else if (input.values.name) {
    const command = (await readLocalPolicy()).capabilities?.commands.find(
      (entry) => entry.name === input.values.name
    );
    if (!command) {
      throw new Error(
        `This machine defines no command named "${input.values.name}" (kody context capability list).`
      );
    }
    if (command.sandbox === false) {
      throw new Error(
        `Command "${input.values.name}" sets "sandbox": false, so it has no sandbox to borrow. Use --file with a sandbox object.`
      );
    }
    declaration = command.sandbox ?? {};
  }
  const cwd = process.cwd();
  if (process.env.KODY_SANDBOX && await insideSeatbelt()) {
    warn(
      `[kody sandbox] Already inside a Kody sandbox (${process.env.KODY_SANDBOX}); running ${program} under it, without this command's sandbox.`
    );
    return await runChild(program, args, { cwd, env: process.env });
  }
  const launch = await sandboxLaunch({
    declaration,
    file: program,
    argv: args,
    cwd,
    baseEnv: process.env,
    what: "kody context sandbox exec"
  });
  try {
    return await runChild(launch.file, launch.argv, {
      cwd: launch.cwd,
      env: launch.env
    });
  } finally {
    const { refusedHosts } = await launch.dispose();
    if (refusedHosts.length > 0) {
      warn(
        `[kody sandbox] refused network access to ${refusedHosts.join(", ")}. Allow hosts in "network".`
      );
    }
  }
}
async function insideSeatbelt() {
  if (process.platform !== "darwin") return false;
  return await new Promise((resolve) => {
    const probe = spawn(
      "/usr/bin/sandbox-exec",
      ["-p", "(version 1)(allow default)", "/usr/bin/true"],
      { stdio: "ignore" }
    );
    probe.once("error", () => resolve(false));
    probe.once("close", (code) => resolve(code === 71));
  });
}
async function runChild(file, args, options) {
  const child = spawn(file, args, { ...options, stdio: "inherit" });
  const forward = (signal) => () => child.kill(signal);
  const onInt = forward("SIGINT");
  const onTerm = forward("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  try {
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once(
        "close",
        (code, signal) => resolve(code ?? (signal ? 128 + signalNumber(signal) : 1))
      );
    });
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  }
}
function signalNumber(signal) {
  return signal === "SIGINT" ? 2 : signal === "SIGKILL" ? 9 : 15;
}
export {
  runSandboxCommand
};
