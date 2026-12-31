import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  which
} from "./chunk-DMQND47D.js";
import {
  cliConfigDir
} from "./chunk-XC3KBVEO.js";

// src/execution-context/command-sandbox.ts
import {
  accessSync,
  constants,
  existsSync,
  statSync,
  realpathSync
} from "node:fs";
import { mkdir as mkdir2, mkdtemp, realpath as realpath2, rm } from "node:fs/promises";
import { homedir as homedir2, tmpdir } from "node:os";
import {
  basename as basename2,
  delimiter,
  dirname as dirname2,
  isAbsolute as isAbsolute2,
  join as join2,
  normalize as normalize2,
  resolve
} from "node:path";

// src/execution-context/fs-access.ts
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  writeFile
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute as isRooted2,
  join,
  normalize,
  posix,
  win32
} from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";

// src/execution-context/service-env-keys.ts
var reservedServiceEnvKeys = [
  "PATH",
  "KODY_DAEMON_SERVICE",
  "XDG_CONFIG_HOME"
];
var envKeyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
function validateServiceEnvKey(key) {
  if (!envKeyPattern.test(key)) {
    throw new Error(
      `${JSON.stringify(key)} is not a valid variable name. Use letters, digits and _, not starting with a digit.`
    );
  }
  if (reservedServiceEnvKeys.includes(key)) {
    throw new Error(
      `${key} is set by kody in the service file and cannot be overridden.`
    );
  }
}
function normalizeServiceEnv(value) {
  if (value === void 0) return void 0;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(
    ([key, entry]) => envKeyPattern.test(key) && !reservedServiceEnvKeys.includes(key) && typeof entry === "string"
  )) {
    return null;
  }
  return Object.fromEntries(entries);
}

// src/execution-context/machine-capabilities.ts
import { BlockList, isIP } from "node:net";
import { isAbsolute as isRooted } from "node:path";
var emptyMachineCapabilities = {
  commands: [],
  lan: []
};
var namePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;
var defaultTimeoutMs = 12e4;
var maxTimeoutMs = 36e5;
var maxArgLength = 4096;
var maxPatternLength = 200;
var maxDefinitions = 100;
var maxSummaryJsonLength = 4096;
var disallowedControlChars = /[\r\n\0]/;
var safeWindowsBatchArg = /^[A-Za-z0-9._/\\:=@+,-]+$/;
function isUsableShape(shape) {
  return shape.every(
    (rule) => typeof rule !== "string" || !disallowedControlChars.test(rule)
  );
}
function commandSummary(command) {
  return {
    args: command.args.filter(isUsableShape),
    background: command.background,
    timeoutMs: command.timeoutMs
  };
}
function lanSummary(entry) {
  return { hosts: entry.hosts, ports: entry.ports };
}
function withinSummaryLimit(definition, summary, what, fields) {
  if (JSON.stringify(summary(definition)).length > maxSummaryJsonLength) {
    invalid(
      `${what} has too much in ${fields}: together they can be at most ${maxSummaryJsonLength} characters as JSON.`
    );
  }
  return definition;
}
var MachineCapabilityError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "MachineCapabilityError";
    this.code = code;
  }
};
function invalid(message) {
  throw new MachineCapabilityError("machine_capability_invalid", message);
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseName(value, what) {
  if (typeof value !== "string" || !namePattern.test(value)) {
    invalid(
      `${what} needs a "name" of lowercase letters, digits, "-" or "_", starting with a letter or digit (at most 63 characters).`
    );
  }
  return value;
}
function parseDescription(value, what) {
  if (value === void 0) return "";
  if (typeof value !== "string" || value.length > 500) {
    invalid(`${what} "description" must be text of at most 500 characters.`);
  }
  return value;
}
function wholeArgument(pattern) {
  new RegExp(pattern, "u");
  return new RegExp(`^(?:${pattern})$`, "u");
}
function parseArgRule(rule, what) {
  if (typeof rule === "string") {
    if (rule.length > maxArgLength) {
      invalid(`${what} has an argument word that is too long.`);
    }
    return rule;
  }
  const pattern = isRecord(rule) ? rule.pattern : void 0;
  if (!isRecord(rule) || Object.keys(rule).length !== 1 || typeof pattern !== "string") {
    invalid(
      `${what} "args" entries are lists of exact words or {"pattern": "..."}.`
    );
  }
  if (pattern.length === 0 || pattern.length > maxPatternLength) {
    invalid(
      `${what} pattern ${JSON.stringify(pattern)} must be 1 to ${maxPatternLength} characters.`
    );
  }
  try {
    wholeArgument(pattern);
  } catch {
    invalid(
      `${what} pattern ${JSON.stringify(pattern)} is not a valid regular expression.`
    );
  }
  return { pattern };
}
function parseMachineCommandDefinition(value) {
  if (!isRecord(value)) invalid("A command definition must be a JSON object.");
  const name = parseName(value.name, "A command definition");
  const what = `Command "${name}"`;
  const exec = value.exec;
  if (!Array.isArray(exec) || exec.length === 0 || !exec.every(
    (part) => typeof part === "string" && part.length > 0 && part.length <= maxArgLength
  )) {
    invalid(
      `${what} needs "exec": the executable and its fixed leading arguments, for example ["node", "/path/to/script.mjs"].`
    );
  }
  const program = exec[0];
  if (/[\\/]/.test(program) && !isRooted(program)) {
    invalid(
      `${what} "exec" must start with a program name or an absolute path, not the relative path ${JSON.stringify(program)}.`
    );
  }
  const args = value.args;
  if (!Array.isArray(args) || args.length === 0 || !args.every((shape) => Array.isArray(shape))) {
    invalid(
      `${what} needs "args": a list of allowed argument shapes, for example [["ps"], ["logs", {"pattern": "^[a-z0-9-]+$"}]]. Use [[]] for a command that takes no arguments.`
    );
  }
  const cwd = value.cwd;
  if (cwd !== void 0 && (typeof cwd !== "string" || !isRooted(cwd))) {
    invalid(`${what} "cwd" must be an absolute path.`);
  }
  const background = value.background ?? false;
  if (typeof background !== "boolean") {
    invalid(`${what} "background" must be true or false.`);
  }
  const timeoutMs = value.timeoutMs ?? defaultTimeoutMs;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1e3 || timeoutMs > maxTimeoutMs) {
    invalid(
      `${what} "timeoutMs" must be a whole number from 1000 to ${maxTimeoutMs}.`
    );
  }
  const known = /* @__PURE__ */ new Set([
    "name",
    "description",
    "exec",
    "args",
    "cwd",
    "background",
    "timeoutMs",
    "sandbox"
  ]);
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    invalid(`${what} has unknown field(s): ${unknown.join(", ")}.`);
  }
  let sandbox;
  try {
    sandbox = parseSandboxDeclaration(value.sandbox, what);
  } catch (error) {
    if (error instanceof SandboxError) invalid(error.message);
    throw error;
  }
  return withinSummaryLimit(
    {
      name,
      description: parseDescription(value.description, what),
      exec: [...exec],
      args: args.map(
        (shape) => shape.map((rule) => parseArgRule(rule, what))
      ),
      ...typeof cwd === "string" ? { cwd } : {},
      background,
      timeoutMs,
      ...sandbox !== void 0 ? { sandbox } : {}
    },
    commandSummary,
    what,
    '"args"'
  );
}
function isHostRule(host) {
  if (typeof host !== "string") return false;
  const [address, prefix, ...rest] = host.split("/");
  const family = isIP(address ?? "");
  if (family === 0 || rest.length > 0) return false;
  if (prefix === void 0) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  try {
    new BlockList().addSubnet(
      address,
      Number(prefix),
      family === 4 ? "ipv4" : "ipv6"
    );
    return true;
  } catch {
    return false;
  }
}
function parseMachineLanDefinition(value) {
  if (!isRecord(value)) {
    invalid("A local network definition must be a JSON object.");
  }
  const name = parseName(value.name, "A local network definition");
  const what = `Local network "${name}"`;
  const hosts = value.hosts;
  if (!Array.isArray(hosts) || hosts.length === 0 || !hosts.every(isHostRule)) {
    invalid(
      `${what} needs "hosts": IP addresses or CIDR ranges, for example ["192.168.1.10", "10.0.0.0/24"]. Host names are not supported.`
    );
  }
  const ports = value.ports;
  if (!Array.isArray(ports) || ports.length === 0 || !ports.every((port) => Number.isInteger(port) && port >= 1 && port <= 65535)) {
    invalid(`${what} needs "ports": port numbers from 1 to 65535.`);
  }
  const known = /* @__PURE__ */ new Set(["name", "description", "hosts", "ports"]);
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    invalid(`${what} has unknown field(s): ${unknown.join(", ")}.`);
  }
  return withinSummaryLimit(
    {
      name,
      description: parseDescription(value.description, what),
      hosts: [...new Set(hosts)],
      ports: [...new Set(ports)].sort((a, b) => a - b)
    },
    lanSummary,
    what,
    '"hosts" and "ports"'
  );
}
function machineLanCovers(lan, input) {
  const entry = lan.find((candidate) => candidate.name === input.capability);
  if (!entry || !entry.ports.includes(input.port)) return false;
  let address = input.host.replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) address = mapped[1];
  const family = isIP(address);
  if (family === 0) return false;
  const type = family === 4 ? "ipv4" : "ipv6";
  const list = new BlockList();
  for (const host of entry.hosts) {
    const [base = "", prefix] = host.split("/");
    const hostType = isIP(base) === 4 ? "ipv4" : "ipv6";
    if (prefix === void 0) list.addAddress(base, hostType);
    else list.addSubnet(base, Number(prefix), hostType);
  }
  return list.check(address, type);
}
function parseMachineCapabilities(value) {
  if (value === void 0) return emptyMachineCapabilities;
  if (!isRecord(value)) invalid('"capabilities" must be a JSON object.');
  const list = (key) => {
    const entries = value[key] ?? [];
    if (!Array.isArray(entries)) {
      invalid(`"capabilities.${key}" must be a list.`);
    }
    return entries;
  };
  const commands = list("commands").map(parseMachineCommandDefinition);
  const lan = list("lan").map(parseMachineLanDefinition);
  if (commands.length + lan.length > maxDefinitions) {
    invalid(
      `A machine can define at most ${maxDefinitions} named commands and local network destinations.`
    );
  }
  for (const [kind, names] of [
    ["command", commands.map((entry) => entry.name)],
    ["local network", lan.map((entry) => entry.name)]
  ]) {
    const duplicate = names.find((name, index) => names.indexOf(name) !== index);
    if (duplicate) invalid(`More than one ${kind} is named "${duplicate}".`);
  }
  return { commands, lan };
}
function describeShape(shape) {
  return shape.length === 0 ? "(no arguments)" : shape.map((rule) => typeof rule === "string" ? rule : `<${rule.pattern}>`).join(" ");
}
function describeMachineCommandArgs(definition) {
  return definition.args.map(describeShape);
}
function matchesShape(shape, args) {
  return shape.length === args.length && shape.every((rule, index) => {
    const arg = args[index];
    return typeof rule === "string" ? rule === arg : wholeArgument(rule.pattern).test(arg);
  });
}
function machineCommandArgsSafeForWindowsBatch(definition, args) {
  return definition.args.some(
    (shape) => matchesShape(shape, args) && shape.every(
      (rule, index) => typeof rule === "string" || safeWindowsBatchArg.test(args[index])
    )
  );
}
function resolveMachineCommand(definition, args) {
  if (definition.exec.some((part) => disallowedControlChars.test(part))) {
    throw new MachineCapabilityError(
      "machine_capability_invalid",
      `Command "${definition.name}" executable and fixed arguments cannot contain CR, LF or NUL characters.`
    );
  }
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string" && arg.length <= maxArgLength)) {
    throw new MachineCapabilityError(
      "machine_command_args_refused",
      `Command "${definition.name}" takes a list of text arguments.`
    );
  }
  if (args.some((arg) => disallowedControlChars.test(arg))) {
    throw new MachineCapabilityError(
      "machine_command_args_refused",
      `Command "${definition.name}" does not allow CR, LF or NUL characters in arguments.`
    );
  }
  if (!definition.args.some((shape) => matchesShape(shape, args))) {
    throw new MachineCapabilityError(
      "machine_command_args_refused",
      `Command "${definition.name}" does not allow these arguments. Allowed: ${describeMachineCommandArgs(definition).join(" | ")}. The machine's owner changes this with \`kody context capability add command <file>\`.`
    );
  }
  const [file, ...fixed] = definition.exec;
  return {
    file,
    args: [...fixed, ...args],
    ...definition.cwd ? { cwd: definition.cwd } : {},
    background: definition.background,
    timeoutMs: definition.timeoutMs
  };
}
function advertisedMachineCapabilities(policy, folders = []) {
  return [
    ...folders.map((folder) => ({
      kind: "fs",
      name: folder.name,
      description: "",
      summary: { path: folder.path, mode: folder.mode }
    })),
    ...(policy?.commands ?? []).map((command) => ({
      kind: "command",
      name: command.name,
      description: command.description,
      summary: commandSummary(command)
    })),
    ...(policy?.lan ?? []).map((entry) => ({
      kind: "lan",
      name: entry.name,
      description: entry.description,
      summary: lanSummary(entry)
    }))
  ];
}

// src/execution-context/fs-access.ts
var emptyEffectiveFs = {
  mounts: [],
  refused: [],
  grantRoots: [],
  denied: []
};
function credentialDenylist(home = homedir(), platform = process.platform, env = process.env) {
  const xdgConfig = env.XDG_CONFIG_HOME || join(home, ".config");
  const paths = [
    cliConfigDir(home),
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(home, ".git-credentials"),
    join(xdgConfig, "git", "credentials"),
    join(home, ".netrc"),
    join(home, "_netrc"),
    join(home, ".aws"),
    join(home, ".azure"),
    join(xdgConfig, "gcloud"),
    join(xdgConfig, "gh"),
    join(home, ".kube"),
    join(home, ".docker", "config.json"),
    join(home, ".npmrc"),
    join(home, ".yarnrc.yml"),
    join(home, ".pypirc"),
    join(home, ".cargo", "credentials"),
    join(home, ".cargo", "credentials.toml"),
    join(home, ".password-store"),
    join(home, ".local", "share", "keyrings")
  ];
  if (platform === "darwin") paths.push(join(home, "Library", "Keychains"));
  if (platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA || join(home, "AppData", "Local");
    paths.push(
      join(appData, "Microsoft", "Credentials"),
      join(appData, "Microsoft", "Protect"),
      join(localAppData, "Microsoft", "Credentials"),
      join(appData, "gcloud"),
      join(appData, "GitHub CLI")
    );
  }
  return [...new Set(paths.map((path) => normalize(path)))];
}
async function deniedRoots(paths) {
  const roots = /* @__PURE__ */ new Set();
  for (const path of paths) {
    roots.add(normalize(path));
    const real2 = await realpath(path).catch(() => null);
    if (real2) roots.add(real2);
  }
  return [...roots].sort();
}
function isDenyCaseInsensitive(platform) {
  return platform === "win32" || platform === "darwin";
}
function isDeniedPath(path, denied, platform = process.platform) {
  const caseInsensitive = isDenyCaseInsensitive(platform);
  return denied.some((root) => isWithin(path, root, platform, caseInsensitive));
}
function containsDeniedPath(path, denied, platform = process.platform) {
  const caseInsensitive = isDenyCaseInsensitive(platform);
  return denied.some((root) => isWithin(root, path, platform, caseInsensitive));
}
function isInsideReadOnlyMount(path, mounts, platform = process.platform) {
  const caseInsensitive = isDenyCaseInsensitive(platform);
  const deepest = mounts.filter(
    (candidate) => isWithin(path, candidate.path, platform, caseInsensitive)
  ).sort((a, b) => b.path.length - a.path.length)[0];
  return deepest?.mode === "ro" ? deepest : void 0;
}
function containsReadOnlyMount(path, mounts, platform = process.platform) {
  const caseInsensitive = isDenyCaseInsensitive(platform);
  return mounts.find(
    (candidate) => candidate.mode === "ro" && isWithin(candidate.path, path, platform, caseInsensitive)
  );
}
var deniedMessage = (path) => `${path} holds credentials (the Kody CLI login and context keys, SSH, GPG, git, cloud CLI or package-manager logins, or the OS keyring), so runs can never use it, even inside a host folder.`;
var containsDeniedMessage = (path) => `${path} contains a protected credential path, so runs cannot remove, rename, or replace it.`;
function localPolicyPath(configDir = cliConfigDir()) {
  return join(configDir, "execution-context-policy.json");
}
var FsAccessError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
  code;
};
function isFsMode(value) {
  return value === "ro" || value === "rw";
}
function hasDotSegments(path) {
  return path.split(/[\\/]+/).some((part) => part === "." || part === "..");
}
function plainPath(path, platform = process.platform) {
  if (platform !== "win32") return path;
  if (/^[\\/]{2}\?[\\/]UNC[\\/]/i.test(path)) return `\\\\${path.slice(8)}`;
  if (/^[\\/]{2}\?[\\/]/.test(path)) return path.slice(4);
  return path;
}
function isAbsolute(path, platform = process.platform) {
  if (platform !== "win32") return isRooted2(path);
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/?.]/.test(path);
}
function samePath(a, b, platform = process.platform, caseInsensitive = platform === "win32") {
  return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function isWithin(child, parent, platform = process.platform, caseInsensitive = platform === "win32") {
  if (caseInsensitive) {
    child = child.toLowerCase();
    parent = parent.toLowerCase();
  }
  if (child === parent) return true;
  const sep = platform === "win32" ? win32.sep : posix.sep;
  const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`;
  return child.startsWith(prefix);
}
function examplePath(platform = process.platform) {
  return platform === "win32" ? "C:\\Users\\you\\project" : "/absolute/path";
}
function narrower(a, b) {
  return a === "ro" || b === "ro" ? "ro" : "rw";
}
async function canonicalize(path) {
  path = plainPath(path);
  if (!isAbsolute(path)) {
    throw new FsAccessError("EINVAL", `${path} is not an absolute path.`);
  }
  if (hasDotSegments(path)) {
    throw new FsAccessError(
      "EINVAL",
      `${path} contains "." or ".." segments. Use the plain absolute path.`
    );
  }
  return await realpath(normalize(path));
}
async function readLocalPolicy(path = localPolicyPath()) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, fs: [] };
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      `${path} is not valid JSON. Fix it or recreate it with \`kody context policy allow <path>\`.`
    );
  }
  const fs = parsed?.fs;
  if (parsed?.version !== 1 || !Array.isArray(fs) || !fs.every(
    (rule) => typeof rule?.path === "string" && isAbsolute(rule.path) && isFsMode(rule.mode) && (rule.name === void 0 || typeof rule.name === "string" && folderNamePattern.test(rule.name))
  )) {
    throw new Error(
      `${path} must look like {"version":1,"fs":[{"path":${JSON.stringify(examplePath())},"mode":"ro"|"rw"}]}.`
    );
  }
  const commands = parsed.commands;
  if (commands !== void 0 && typeof commands?.enabled !== "boolean") {
    throw new Error(
      `${path} has an invalid "commands" entry. Use \`kody context commands on|off\` to fix it.`
    );
  }
  const autoUpdate = parsed.autoUpdate;
  if (autoUpdate !== void 0 && typeof autoUpdate?.enabled !== "boolean") {
    throw new Error(
      `${path} has an invalid "autoUpdate" entry. Use \`kody daemon auto-update on|off\` to fix it.`
    );
  }
  const serviceEnv = normalizeServiceEnv(
    parsed.serviceEnv
  );
  if (serviceEnv === null) {
    throw new Error(
      `${path} has an invalid "serviceEnv" entry. Use \`kody daemon env set|unset\` to fix it.`
    );
  }
  let capabilities;
  try {
    capabilities = parseMachineCapabilities(
      parsed.capabilities
    );
  } catch (error) {
    throw new Error(
      `${path} has an invalid "capabilities" entry: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const hasCapabilities = capabilities.commands.length > 0 || capabilities.lan.length > 0;
  const toggle = (value) => ({
    enabled: value.enabled,
    ...typeof value.changedAt === "string" ? { changedAt: value.changedAt } : {}
  });
  return {
    version: 1,
    fs: fs.map(({ path: path2, mode, name }) => ({
      path: path2,
      mode,
      ...name ? { name } : {}
    })),
    ...commands ? { commands: toggle(commands) } : {},
    ...autoUpdate ? { autoUpdate: toggle(autoUpdate) } : {},
    ...serviceEnv ? { serviceEnv } : {},
    ...hasCapabilities ? { capabilities } : {}
  };
}
async function setLocalAutoUpdateEnabled(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const current = await readLocalPolicy(policyPath);
  const next = {
    ...current,
    autoUpdate: { enabled: input.enabled, changedAt: (/* @__PURE__ */ new Date()).toISOString() }
  };
  await writeLocalPolicy(policyPath, next);
  return next;
}
async function readLocalCommandsEnabled(path = localPolicyPath()) {
  return (await readLocalPolicy(path)).commands?.enabled === true;
}
async function setLocalCommandsEnabled(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const current = await readLocalPolicy(policyPath);
  const next = {
    ...current,
    commands: { enabled: input.enabled, changedAt: (/* @__PURE__ */ new Date()).toISOString() }
  };
  await writeLocalPolicy(policyPath, next);
  return next;
}
async function setLocalCapability(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const current = await readLocalPolicy(policyPath);
  const key = input.kind === "command" ? "commands" : "lan";
  const capabilities = current.capabilities ?? { commands: [], lan: [] };
  const others = capabilities[key].filter(
    (entry) => entry.name !== input.definition.name
  );
  const replaced = others.length !== capabilities[key].length;
  const next = {
    ...current,
    // Parsed as a whole, so a set the next read would refuse is never written.
    capabilities: parseMachineCapabilities({
      ...capabilities,
      [key]: [...others, input.definition].sort(
        (a, b) => a.name.localeCompare(b.name)
      )
    })
  };
  assertReportFits(next);
  await writeLocalPolicy(policyPath, next);
  return { policy: next, replaced };
}
async function removeLocalCapability(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const current = await readLocalPolicy(policyPath);
  const key = input.kind === "command" ? "commands" : "lan";
  const capabilities = current.capabilities ?? { commands: [], lan: [] };
  const kept = capabilities[key].filter((entry) => entry.name !== input.name);
  const removed = kept.length !== capabilities[key].length;
  const next = {
    ...current,
    capabilities: { ...capabilities, [key]: kept }
  };
  if (removed) await writeLocalPolicy(policyPath, next);
  return { policy: next, removed };
}
async function writeLocalPolicy(path, policy) {
  await mkdir(dirname(path), { recursive: true, mode: 448 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(policy, null, 2)}
`, {
    mode: 384
  });
  await rename(temp, path);
}
async function canonicalHostPath(path) {
  return await canonicalize(path).catch((error) => {
    if (error.code === "ENOENT") {
      throw new Error(`${path} does not exist on this machine.`);
    }
    throw error;
  });
}
async function allowLocalPath(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const canonical = await canonicalHostPath(input.path);
  const policy = await readLocalPolicy(policyPath);
  const names = folderCapabilityNames(policy.fs);
  const named = policy.fs.map((rule, index) => ({
    ...rule,
    name: names[index]
  }));
  const previous = named.find((rule) => samePath(rule.path, canonical));
  const kept = named.filter((rule) => rule !== previous);
  const added = {
    path: canonical,
    mode: input.mode,
    name: previous?.name ?? folderCapabilityNames([
      ...kept,
      { path: canonical, mode: input.mode }
    ]).at(-1)
  };
  const fs = [...kept, added].sort((a, b) => a.path.localeCompare(b.path));
  const next = { ...policy, fs };
  assertReportFits(next);
  await writeLocalPolicy(policyPath, next);
  return { policy: next, added };
}
async function removeLocalPath(input) {
  const policyPath = input.policyPath ?? localPolicyPath();
  const policy = await readLocalPolicy(policyPath);
  const canonical = await canonicalize(input.path).catch(() => input.path);
  const fs = policy.fs.filter(
    (rule) => !samePath(rule.path, canonical) && !samePath(rule.path, input.path)
  );
  const removed = fs.length !== policy.fs.length;
  const next = { ...policy, fs };
  if (removed) await writeLocalPolicy(policyPath, next);
  return { policy: next, removed };
}
var folderNamePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;
function folderSlug(path) {
  const slug = basename(plainPath(path)).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 50).replace(/-+$/, "");
  return slug || "folder";
}
function folderCapabilityNames(policy) {
  const names = policy.map(
    (rule, index) => rule.name && policy.findIndex((other) => other.name === rule.name) === index ? rule.name : null
  );
  const taken = new Set(names.filter((name) => name !== null));
  const slugs = policy.map((rule) => folderSlug(rule.path));
  const unnamed = policy.map((_, index) => index).filter((index) => names[index] === null).sort(
    (a, b) => policy[a].path < policy[b].path ? -1 : 1
  );
  for (const index of unnamed) {
    const slug = slugs[index];
    const shared = unnamed.some(
      (other) => other !== index && slugs[other] === slug
    );
    let name = slug;
    for (let attempt = 0; shared || taken.has(name); attempt += 1) {
      name = `${slug}-${createHash("sha256").update(
        `${policy[index].path}${attempt ? `\0${attempt}` : ""}`
      ).digest("hex").slice(0, 8)}`;
      if (!taken.has(name)) break;
    }
    taken.add(name);
    names[index] = name;
  }
  return names;
}
var maxReportedEntries = 100;
function assertReportFits(policy) {
  const count = policy.fs.length + (policy.capabilities?.commands.length ?? 0) + (policy.capabilities?.lan.length ?? 0);
  if (count > maxReportedEntries) {
    throw new Error(
      `A machine can have at most ${maxReportedEntries} host folders, named commands and local network destinations together. Remove one first.`
    );
  }
}
async function effectiveFs(grant, policy, denylist = credentialDenylist()) {
  const denied = await deniedRoots(denylist);
  const names = folderCapabilityNames(policy);
  const missingReadOnly = /* @__PURE__ */ new Set();
  async function rememberRestriction(path) {
    const plain = plainPath(path);
    if (isAbsolute(plain) && !hasDotSegments(plain)) {
      missingReadOnly.add(await resolveExisting(normalize(plain), true));
    }
  }
  const rules = [];
  for (const [index, rule] of policy.entries()) {
    const path = await canonicalize(rule.path).catch(() => null);
    if (path)
      rules.push({ path, mode: rule.mode, name: names[index] });
    else if (rule.mode === "ro") await rememberRestriction(rule.path);
  }
  const mounts = /* @__PURE__ */ new Map();
  const refused = [];
  const grantRoots = /* @__PURE__ */ new Set();
  for (const entry of grant) {
    const mode = entry.mode === "rw" ? "rw" : "ro";
    const grantPath = plainPath(entry.path);
    if (!isAbsolute(grantPath) || hasDotSegments(grantPath)) {
      refused.push({
        path: entry.path,
        layer: "server_grant",
        reason: "grant paths must be plain absolute paths"
      });
      continue;
    }
    grantRoots.add(normalize(grantPath));
    const path = await realpath(grantPath).catch(() => null);
    if (!path) {
      if (mode === "ro") await rememberRestriction(grantPath);
      refused.push({
        path: entry.path,
        layer: "local_policy",
        reason: "it does not exist on this machine"
      });
      continue;
    }
    grantRoots.add(path);
    let matched = false;
    for (const rule of rules) {
      const overlap = isWithin(path, rule.path) ? path : isWithin(rule.path, path) ? rule.path : null;
      if (!overlap) continue;
      matched = true;
      const next = narrower(mode, rule.mode);
      const current = mounts.get(overlap);
      mounts.set(overlap, current === "rw" ? "rw" : next);
    }
    if (!matched) {
      refused.push({
        path: entry.path,
        layer: "local_policy",
        reason: "this machine's local policy does not allow it"
      });
    }
  }
  for (const restriction of missingReadOnly) {
    if ([...mounts.keys()].some((root) => isWithin(restriction, root)))
      mounts.set(restriction, "ro");
  }
  for (const path of mounts.keys()) {
    if (!isDeniedPath(path, denied)) continue;
    mounts.delete(path);
    refused.push({
      path,
      layer: "credential_denylist",
      reason: "it holds credentials and is never shared with runs"
    });
  }
  return {
    mounts: [...mounts].map(([path, mode]) => ({
      path,
      mode,
      // The deepest allowed folder the mount sits in.
      name: rules.filter((rule) => isWithin(path, rule.path)).sort((a, b) => b.path.length - a.path.length)[0]?.name
    })).sort((a, b) => a.path.localeCompare(b.path)),
    refused,
    grantRoots: [...grantRoots].sort(),
    denied
  };
}
async function resolveExisting(path, followFinal, depth = 0) {
  if (!followFinal) {
    const parent = dirname(path);
    if (parent === path) return path;
    return join(await resolveExisting(parent, true), basename(path));
  }
  try {
    return await realpath(path);
  } catch (error) {
    const code = error.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    const parent = dirname(path);
    if (parent === path) return path;
    const resolvedParent = await resolveExisting(parent, true);
    const entry = join(resolvedParent, basename(path));
    const link = await lstat(entry).catch(() => null);
    if (link?.isSymbolicLink()) {
      if (depth >= 40) {
        throw new FsAccessError("EACCES", `Too many symlinks at ${path}.`);
      }
      const target = plainPath(await readlink(entry));
      return await resolveExisting(
        isAbsolute(target) ? target : join(resolvedParent, target),
        true,
        depth + 1
      );
    }
    return entry;
  }
}
function deepestMount(mounts, path, platform = process.platform) {
  return mounts.filter((candidate) => isWithin(path, candidate.path, platform)).sort((a, b) => b.path.length - a.path.length)[0];
}
async function resolveHostPath(effective, path, access, options = {}) {
  if (typeof path !== "string" || !isAbsolute(plainPath(path))) {
    throw new FsAccessError(
      "EINVAL",
      `Execution context host folders need absolute paths like ${examplePath()} (got ${String(path)}).`
    );
  }
  const lexical = normalize(plainPath(path));
  const real2 = await resolveExisting(lexical, options.followFinal ?? true);
  if (isDeniedPath(lexical, effective.denied) || isDeniedPath(real2, effective.denied)) {
    throw new FsAccessError("EACCES", deniedMessage(path));
  }
  const mount = deepestMount(effective.mounts, real2);
  if (!mount) {
    const granted = effective.grantRoots.some(
      (root) => isWithin(lexical, root) || isWithin(real2, root)
    );
    throw new FsAccessError(
      "EACCES",
      granted ? `${path} is in this execution context's server grant, but this machine's local policy does not allow it. The machine owner can allow it with \`kody context policy allow <folder> --mode ro|rw\`.` : `${path} is outside this execution context's server grant (grant.fs). Someone with Contribute or Manage on the context can add the folder with \`kody context grant allow <folder> --mode ro|rw\` (or executionContextUpdate grant.fs); the machine's local policy must also allow it.`
    );
  }
  if (access === "write" && !options.allowMountRoot && (containsDeniedPath(lexical, effective.denied) || containsDeniedPath(real2, effective.denied))) {
    throw new FsAccessError("EACCES", containsDeniedMessage(path));
  }
  const denyCaseInsensitive = isDenyCaseInsensitive(process.platform);
  await effective.authorize?.(mount);
  if (access === "write") {
    for (const inner of effective.mounts) {
      if (inner !== mount && (isWithin(inner.path, lexical, process.platform, denyCaseInsensitive) || isWithin(inner.path, real2, process.platform, denyCaseInsensitive))) {
        await effective.authorize?.(inner);
      }
    }
  }
  if (access === "write") {
    const roMount = (mount.mode === "ro" ? mount : void 0) ?? isInsideReadOnlyMount(lexical, effective.mounts) ?? isInsideReadOnlyMount(real2, effective.mounts);
    if (roMount) {
      throw new FsAccessError(
        "EROFS",
        `${path} is read-only in this execution context: ${roMount.path} is mounted ro (the narrower of the server grant and this machine's local policy).`
      );
    }
  }
  if (access === "write" && !options.allowMountRoot) {
    const roChild = containsReadOnlyMount(lexical, effective.mounts) ?? containsReadOnlyMount(real2, effective.mounts);
    if (roChild) {
      throw new FsAccessError(
        "EROFS",
        `${path} contains a read-only mount (${roChild.path}), so runs cannot remove, rename, or replace it.`
      );
    }
  }
  if (access === "write" && !options.allowMountRoot && samePath(real2, mount.path, process.platform, denyCaseInsensitive)) {
    throw new FsAccessError(
      "EACCES",
      `${path} is the root of a host folder mount and cannot be removed or renamed from a run.`
    );
  }
  return real2;
}
function fsFeatures(effective) {
  return effective.mounts.length > 0 ? ["fs"] : [];
}

// src/execution-context/sandbox-proxy.ts
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  createServer,
  request as httpRequest
} from "node:http";
import { BlockList as BlockList2, connect, isIP as isIP2 } from "node:net";
var nonPublic = new BlockList2();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
]) {
  nonPublic.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8]
]) {
  nonPublic.addSubnet(address, prefix, "ipv6");
}
function isPublicAddress(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const plain = mapped?.[1] ?? address;
  const family = isIP2(plain);
  if (family === 0) return false;
  return !nonPublic.check(plain, family === 4 ? "ipv4" : "ipv6");
}
function proxyAllows(rules, host, port) {
  const name = host.toLowerCase().replace(/\.$/, "");
  return rules.some(
    (rule) => rule.ports.includes(port) && (rule.subdomains ? name.endsWith(`.${rule.host}`) : name === rule.host)
  );
}
function splitHostPort(authority, defaultPort) {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(authority);
  if (bracketed) {
    return {
      host: bracketed[1],
      port: bracketed[2] ? Number(bracketed[2]) : defaultPort
    };
  }
  const index = authority.lastIndexOf(":");
  if (index > 0 && /^\d+$/.test(authority.slice(index + 1))) {
    return {
      host: authority.slice(0, index),
      port: Number(authority.slice(index + 1))
    };
  }
  return { host: authority, port: defaultPort };
}
function refusal(host, port, why) {
  return `Kody sandbox: ${host}:${port} ${why}. The machine's operator allows hosts in the command's "sandbox.network".
`;
}
async function startSandboxProxy(input) {
  const lookup = input.lookup ?? ((host) => dnsLookup(host, { all: true, verbatim: true }));
  const refused = /* @__PURE__ */ new Set();
  const sockets = /* @__PURE__ */ new Set();
  let closed = false;
  const password = randomBytes(32).toString("hex");
  const auth = "Basic " + Buffer.from("kody:" + password).toString("base64");
  const requests = /* @__PURE__ */ new Set();
  async function resolve2(host, port2) {
    if (!proxyAllows(input.rules, host, port2)) {
      refused.add(`${host}:${port2}`);
      return {
        error: refusal(
          host,
          port2,
          "is not in this command's network allowlist"
        )
      };
    }
    const addresses = isIP2(host) ? [{ address: host, family: isIP2(host) }] : await lookup(host).catch(() => []);
    if (addresses.length === 0) {
      return { error: refusal(host, port2, "did not resolve") };
    }
    if (!addresses.every((entry) => isPublicAddress(entry.address))) {
      refused.add(`${host}:${port2}`);
      return {
        error: refusal(
          host,
          port2,
          "resolves to a private or local address, which the sandbox never reaches"
        )
      };
    }
    return { address: addresses[0].address };
  }
  const server = createServer(async (req, res) => {
    if (req.headers["proxy-authorization"] !== auth) {
      res.writeHead(407, { "proxy-authenticate": 'Basic realm="Kody"' }).end();
      return;
    }
    let target;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("Kody sandbox proxy: send absolute URLs.\n");
      return;
    }
    if (target.protocol !== "http:") {
      res.writeHead(400).end("Kody sandbox proxy: use CONNECT for HTTPS.\n");
      return;
    }
    const host = target.hostname.replace(/^\[|\]$/g, "");
    const port2 = target.port ? Number(target.port) : 80;
    const resolved = await resolve2(host, port2);
    if (closed || req.socket.destroyed || res.destroyed) return;
    if ("error" in resolved) {
      res.writeHead(403, { "content-type": "text/plain" }).end(resolved.error);
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = httpRequest(
      {
        host: resolved.address,
        port: port2,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: { ...headers, host: target.host }
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      }
    );
    requests.add(upstream);
    const cancel = () => upstream.destroy();
    res.once("close", cancel);
    upstream.once("close", () => {
      requests.delete(upstream);
      res.off("close", cancel);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  server.on(
    "connect",
    async (req, client, head) => {
      if (req.headers["proxy-authorization"] !== auth) {
        client.end(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Kody"\r\nConnection: close\r\n\r\n'
        );
        return;
      }
      sockets.add(client);
      client.on("close", () => sockets.delete(client));
      client.on("error", () => {
      });
      const { host: rawHost, port: port2 } = splitHostPort(req.url ?? "", 443);
      const host = rawHost.replace(/^\[|\]$/g, "");
      const resolved = await resolve2(host, port2);
      if (closed || client.destroyed) return;
      if ("error" in resolved) {
        const body = resolved.error;
        client.end(
          `HTTP/1.1 403 Forbidden\r
content-type: text/plain\r
content-length: ${Buffer.byteLength(body)}\r
connection: close\r
\r
${body}`
        );
        return;
      }
      const upstream = connect({ host: resolved.address, port: port2 });
      sockets.add(upstream);
      upstream.on("close", () => sockets.delete(upstream));
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => {
        if (!client.destroyed) {
          client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
        }
      });
      client.on("close", () => upstream.destroy());
    }
  );
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  server.unref();
  return {
    port,
    password,
    refused,
    close: async () => {
      closed = true;
      for (const request of requests) request.destroy();
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => server.close(() => done()));
    }
  };
}

// src/execution-context/command-sandbox.ts
var SandboxError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "SandboxError";
  }
  code;
};
var hostRulePattern = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/i;
var envNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
var maxEntries = 64;
function sandboxInvalid(message) {
  throw new SandboxError("sandbox_invalid", message);
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parsePaths(value, what, field) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value) || value.length > maxEntries || !value.every(
    (path) => typeof path === "string" && (isAbsolute2(path) || path.startsWith("~/")) && !path.split("/").some((part) => part === "..")
  )) {
    sandboxInvalid(
      `${what} "sandbox.${field}" must be a list of absolute paths or paths starting with "~/" (no "..").`
    );
  }
  return [...value];
}
function parseSandboxDeclaration(value, what) {
  if (value === void 0) return void 0;
  if (value === false) return false;
  if (!isRecord2(value)) {
    sandboxInvalid(
      `${what} "sandbox" must be false or an object like {"write": [...], "network": ["registry.npmjs.org"]}.`
    );
  }
  const known = /* @__PURE__ */ new Set([
    "write",
    "read",
    "network",
    "localhost",
    "env",
    "writeGit"
  ]);
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    sandboxInvalid(
      `${what} "sandbox" has unknown field(s): ${unknown.join(", ")}.`
    );
  }
  const network = value.network;
  if (network !== void 0 && network !== "none" && network !== "all" && !(Array.isArray(network) && network.length > 0 && network.length <= maxEntries && network.every(
    (host) => typeof host === "string" && hostRulePattern.test(host)
  ))) {
    sandboxInvalid(
      `${what} "sandbox.network" is "none", "all", or host names like ["registry.npmjs.org", "*.kody.codes", "example.com:8443"].`
    );
  }
  for (const flag of ["localhost", "writeGit"]) {
    if (value[flag] !== void 0 && typeof value[flag] !== "boolean") {
      sandboxInvalid(`${what} "sandbox.${flag}" must be true or false.`);
    }
  }
  const env = value.env;
  if (env !== void 0 && (!isRecord2(env) || Object.keys(env).length > maxEntries || !Object.entries(env).every(
    ([key, entry]) => envNamePattern.test(key) && typeof entry === "string"
  ))) {
    sandboxInvalid(`${what} "sandbox.env" must map variable names to text.`);
  }
  const write = parsePaths(value.write, what, "write");
  const read = parsePaths(value.read, what, "read");
  return {
    ...write ? { write } : {},
    ...read ? { read } : {},
    ...network !== void 0 ? {
      network: Array.isArray(network) ? network.map((host) => host.toLowerCase()) : network
    } : {},
    ...value.localhost !== void 0 ? { localhost: value.localhost } : {},
    ...env !== void 0 ? { env: { ...env } } : {},
    ...value.writeGit !== void 0 ? { writeGit: value.writeGit } : {}
  };
}
function availableSandbox(platform = process.platform, env = process.env) {
  if (platform === "darwin") {
    return existsSync("/usr/bin/sandbox-exec") ? { kind: "seatbelt", program: "/usr/bin/sandbox-exec" } : null;
  }
  if (platform === "linux") {
    for (const dir of (env.PATH ?? "/usr/bin:/bin").split(delimiter)) {
      if (!dir) continue;
      const candidate = join2(dir, "bwrap");
      try {
        if (statSync(candidate).isFile()) {
          accessSync(candidate, constants.X_OK);
          return { kind: "bubblewrap", program: candidate };
        }
      } catch {
      }
    }
  }
  return null;
}
function sandboxUnavailableMessage(platform) {
  return platform === "linux" ? 'This run is not your own personal work, so its commands run in a sandbox, and this machine has no bubblewrap. Install it (`apt install bubblewrap`, `dnf install bubblewrap`) or, for a named command you trust, set "sandbox": false in its definition.' : `This run is not your own personal work, so its commands run in a sandbox, and Kody has no sandbox for ${platform}. For a named command you trust, set "sandbox": false in its definition.`;
}
function sandboxPrivateDataPaths(home = homedir2(), platform = process.platform) {
  if (platform === "darwin") {
    const support = join2(home, "Library", "Application Support");
    return [
      join2(support, "Google", "Chrome"),
      join2(support, "Chromium"),
      join2(support, "BraveSoftware"),
      join2(support, "Microsoft Edge"),
      join2(support, "Arc"),
      join2(support, "Firefox"),
      join2(support, "com.operasoftware.Opera"),
      join2(support, "Vivaldi"),
      join2(support, "@kodycodes"),
      join2(home, "Library", "Safari"),
      join2(home, "Library", "Cookies"),
      join2(home, "Library", "Messages"),
      join2(home, "Library", "Mail")
    ];
  }
  return [
    join2(home, ".config", "google-chrome"),
    join2(home, ".config", "chromium"),
    join2(home, ".config", "BraveSoftware"),
    join2(home, ".config", "microsoft-edge"),
    join2(home, ".mozilla"),
    join2(home, ".config", "@kodycodes")
  ];
}
function persistencePaths(home, platform) {
  return platform === "darwin" ? [join2(home, "Library", "LaunchAgents")] : [join2(home, ".config", "autostart"), join2(home, ".config", "systemd")];
}
function expandHome(path, home) {
  return path.startsWith("~/") ? join2(home, path.slice(2)) : path;
}
async function real(path) {
  return await realpath2(path).catch(() => normalize2(path));
}
function fixedPrograms(exec, cwd, path) {
  const paths = [];
  let i = 0;
  while (i < exec.length) {
    const command = exec[i++];
    const binary = command.includes("/") ? resolve(cwd, command) : which(command, { PATH: envPath(path, cwd) });
    if (binary) paths.push(binary);
    const name = basename2(command);
    if (!["env", "nice", "nohup", "time", "timeout"].includes(name)) {
      for (const script of fixedScripts(name, exec.slice(i)))
        paths.push(resolve(cwd, script));
      break;
    }
    while (i < exec.length && exec[i].startsWith("-")) {
      const flag = exec[i++];
      if (flag === "--") break;
      if (name === "env") {
        if (flag === "-i" || flag === "-" || flag === "--ignore-environment")
          path = void 0;
        else if (flag === "-u" || flag === "--unset") {
          if (exec[i++] === "PATH") path = void 0;
        } else
          sandboxInvalid(
            "Use a direct command instead of unsupported env options in sandboxed exec."
          );
      } else if (name === "nice" && flag === "-n" || name === "time" && ["-f", "-o", "--format", "--output"].includes(flag) || name === "timeout" && ["-k", "-s", "--kill-after", "--signal"].includes(flag))
        i++;
    }
    if (name === "env") {
      while (i < exec.length && /^[a-zA-Z_][a-zA-Z0-9_]*=/.test(exec[i])) {
        const assignment = exec[i++];
        if (assignment.startsWith("PATH=")) path = assignment.slice(5);
      }
    }
    if (name === "timeout") i++;
  }
  return paths;
}
function fixedScripts(name, args) {
  const paths = [];
  if (!/^(?:node(?:js)?|tsx|ts-node|deno|bun|python(?:[0-9.]+)?|ruby|perl|php|lua|bash|dash|sh|zsh|ksh|fish)$/.test(
    name
  ))
    return paths;
  const shell = /^(?:bash|dash|sh|zsh|ksh|fish)$/.test(name);
  const node = /^(?:node(?:js)?|tsx|ts-node|bun|deno)$/.test(name);
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && (arg === "-" || shell && /^-[a-zA-Z]*c/.test(arg) || name.startsWith("python") && (arg === "-c" || arg === "-m") || node && ["-e", "-p", "--eval", "--print"].includes(arg) || !shell && arg === "-e"))
      break;
    if (options && node && [
      "-r",
      "--require",
      "--loader",
      "--import",
      "--experimental-loader"
    ].includes(arg)) {
      const preload = args[++i];
      if (preload) paths.push(preload);
      continue;
    }
    if (options && (name.startsWith("python") && ["-W", "-X", "--check-hash-based-pycs"].includes(arg) || shell && ["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(arg) || node && [
      "--conditions",
      "-C",
      "--env-file",
      "--env-file-if-exists",
      "--title",
      "--icu-data-dir",
      "--openssl-config",
      "--tsconfig",
      "--config"
    ].includes(arg) || ["ruby", "perl"].includes(name) && arg === "-I")) {
      i++;
      continue;
    }
    if (options && arg.startsWith("-")) continue;
    if (options && (name === "deno" || name === "bun") && arg === "run")
      continue;
    paths.push(arg);
    break;
  }
  return paths;
}
function envPath(path, cwd) {
  return (path ?? "/usr/bin:/bin").split(delimiter).map((dir) => resolve(cwd, dir)).join(delimiter);
}
async function bothSpellings(paths) {
  const out = /* @__PURE__ */ new Set();
  for (const path of paths) {
    out.add(normalize2(path));
    out.add(await real(path));
  }
  return [...out];
}
async function planSandbox(input) {
  const home = input.home ?? homedir2();
  const platform = input.platform ?? process.platform;
  const what = input.what ?? "The sandbox";
  const realHome = await real(home);
  const denied = await bothSpellings([
    ...input.denylist ?? credentialDenylist(home, platform),
    ...sandboxPrivateDataPaths(home, platform)
  ]);
  const tooWide = (path) => path === "/" || isWithin(home, path, platform) || isWithin(realHome, path, platform);
  const isDenied = (path) => denied.some(
    (root) => isWithin(path, root, platform) || isWithin(root, path, platform)
  );
  const writable = [input.tmp];
  if (input.cwd) {
    const cwd = await real(input.cwd);
    if (!tooWide(cwd) && !isDenied(cwd)) writable.push(cwd);
  }
  for (const raw of input.declaration.write ?? []) {
    const path = await real(expandHome(raw, home));
    if (tooWide(path)) {
      throw new SandboxError(
        "sandbox_invalid",
        `${what} cannot write ${raw}: it is your home folder or contains it. Name the project folder instead.`
      );
    }
    if (isDenied(path)) {
      throw new SandboxError(
        "sandbox_invalid",
        `${what} cannot write ${raw}: it holds or contains credentials or private app data.`
      );
    }
    writable.push(path);
  }
  const readable = await bothSpellings(
    (input.declaration.read ?? []).map((path) => expandHome(path, home))
  );
  const programs = fixedPrograms(
    input.programPaths ?? [],
    input.cwd ?? input.tmp,
    input.declaration.env?.PATH ?? process.env.PATH
  );
  const readOnly = await bothSpellings([
    ...persistencePaths(home, platform),
    ...input.readOnlyFolders ?? [],
    ...programs
  ]);
  const network = input.declaration.network;
  const env = {};
  for (const [key, value] of Object.entries(input.declaration.env ?? {})) {
    env[key] = expandHome(value, home);
  }
  const uniqueWritable = [...new Set(writable)];
  return {
    kind: input.kind,
    writable: uniqueWritable,
    tmp: input.tmp,
    tmpRoot: input.tmpRoot,
    denied,
    readable,
    readOnly,
    gitReadOnlyUnder: input.declaration.writeGit ? [] : uniqueWritable.filter((path) => path !== input.tmp),
    network: network === "all" ? { mode: "all" } : Array.isArray(network) ? { mode: "allowlist", hosts: network } : { mode: "none" },
    localhost: input.declaration.localhost === true,
    env
  };
}
function sbString(path) {
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
function sbRegexLiteral(path) {
  return path.replace(
    /[.*+?^${}()|[\]\\/"]/g,
    (char) => char === '"' ? '\\"' : `\\${char}`
  );
}
function seatbeltProfile(plan, options = {}) {
  const subpaths = (paths) => paths.map((path) => `(subpath ${sbString(path)})`).join(" ");
  const lines = [
    "(version 1)",
    "(allow default)",
    ...options.buildToolRoot ? [
      '(deny file-read-data (subpath "/Users") (subpath "/private") (subpath "/Volumes") (subpath "/Library") (subpath "/opt"))',
      `(allow file-read-data ${subpaths([...plan.writable, options.buildToolRoot, "/private/etc", "/private/var/db/timezone"])})`,
      "(deny mach-lookup)",
      '(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center"))'
    ] : [],
    "; Writes: only the command's folders, its temp folder and terminal devices.",
    "(deny file-write*)",
    `(allow file-write* ${subpaths(plan.writable)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys[0-9]+$"))`,
    "; pnpm 11+ keeps its lock folders in /tmp whatever TMPDIR says.",
    '(allow file-write* (regex #"^/private/tmp/pnpm-[a-z-]+-[0-9]+(/|$)"))',
    "; Other commands' temp folders stay private (the folder itself stays visible: realpath walks it).",
    `(deny file-read* file-write* (regex #"^${sbRegexLiteral(plan.tmpRoot)}/"))`,
    `(allow file-read* file-write* (subpath ${sbString(plan.tmp)}))`
  ];
  if (plan.gitReadOnlyUnder.length > 0) {
    lines.push(
      "; .git stays read-only: a host step may run git here later.",
      `(deny file-write* ${plan.gitReadOnlyUnder.map((root) => `(regex #"^${sbRegexLiteral(root)}/(.*/)?\\.git(/|$)")`).join(" ")})`
    );
  }
  const parents = protectedParents(plan);
  if (parents.length > 0)
    lines.push(
      `(deny file-write-unlink ${parents.map((path) => "(literal " + sbString(path) + ")").join(" ")})`
    );
  if (plan.readOnly.length > 0) {
    lines.push(`(deny file-write* ${subpaths(plan.readOnly)})`);
  }
  lines.push(
    "; Credentials and private app data: never read or written.",
    `(deny file-read* file-write* ${subpaths(plan.denied)})`
  );
  if (plan.readable.length > 0) {
    lines.push(
      "; Opened for reading by the operator.",
      `(allow file-read* ${subpaths(plan.readable)})`
    );
  }
  lines.push(
    "; The keychain, the clipboard, opening apps, scripting apps.",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.pasteboard.1"))',
    "(deny lsopen)",
    "(deny appleevent-send)"
  );
  if (plan.network.mode !== "all") {
    lines.push("; Network: none, except what follows.", "(deny network*)");
    if (plan.network.mode === "allowlist" && options.proxyPort) {
      lines.push(
        `(allow network-outbound (remote ip "localhost:${options.proxyPort}"))`
      );
    }
    if (plan.localhost) {
      lines.push(
        '(allow network-bind (local ip "localhost:*"))',
        '(allow network-inbound (local ip "localhost:*"))',
        '(allow network-outbound (remote ip "localhost:*"))'
      );
    }
  }
  return `${lines.join("\n")}
`;
}
function protectedParents(plan) {
  const parents = /* @__PURE__ */ new Set();
  for (const path of plan.readOnly) {
    for (const root of plan.writable) {
      if (!isWithin(path, root) || path === root) continue;
      for (let parent = dirname2(path); parent !== root && isWithin(parent, root); parent = dirname2(parent))
        parents.add(parent);
    }
  }
  return [...parents].sort((a, b) => a.length - b.length);
}
function bubblewrapArgs(plan, options) {
  if (plan.network.mode === "allowlist") {
    throw new SandboxError(
      "sandbox_unavailable",
      'A domain allowlist ("sandbox.network": [...]) is macOS only for now. On Linux use "none" or "all".'
    );
  }
  if (plan.gitReadOnlyUnder.length)
    throw new SandboxError(
      "sandbox_unavailable",
      "Linux cannot protect nested Git metadata in writable folders. Use a read-only working directory or explicitly allow writeGit on a trusted named command."
    );
  const exists = options.exists ?? ((path) => {
    try {
      return statSync(path).isDirectory() ? "dir" : "file";
    } catch {
      return null;
    }
  });
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--unshare-ipc",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp"
  ];
  if (plan.tmpRoot !== "/tmp" && !isWithin(plan.tmpRoot, "/tmp", "linux")) {
    if (exists(plan.tmpRoot)) args.push("--tmpfs", plan.tmpRoot);
  }
  const restoreCwd = isWithin(options.cwd, "/tmp", "linux") && options.cwd !== "/tmp" && !plan.writable.some((root) => isWithin(options.cwd, root, "linux"));
  for (const path of [
    ...plan.writable,
    ...plan.readable,
    ...restoreCwd || isWithin(options.cwd, plan.tmpRoot, "linux") ? [options.cwd] : []
  ]) {
    if (path !== plan.tmp && (isWithin(path, plan.tmpRoot, "linux") || isWithin(plan.tmpRoot, path, "linux")))
      throw new SandboxError(
        "sandbox_invalid",
        "Choose a folder outside the private sandbox scratch directory."
      );
  }
  for (const path of plan.writable) args.push("--bind", path, path);
  if (restoreCwd) args.push("--ro-bind", options.cwd, options.cwd);
  const pinned = protectedParents(plan);
  const protectedPaths = plan.readOnly.filter(
    (path) => plan.writable.some((root) => isWithin(path, root, "linux"))
  );
  for (const path of [...pinned, ...protectedPaths]) {
    if (!exists(path) || !options.exists && realpathSync(path) !== path)
      throw new SandboxError(
        "sandbox_unavailable",
        "Linux cannot protect a missing or symlinked program path inside a writable folder."
      );
  }
  for (const path of pinned) args.push("--bind", path, path);
  for (const path of protectedPaths) args.push("--ro-bind", path, path);
  for (const path of plan.denied) {
    const kind = exists(path);
    if (kind === "dir") args.push("--tmpfs", path);
    else if (kind === "file") args.push("--ro-bind", "/dev/null", path);
  }
  for (const path of plan.readable) {
    if (exists(path)) args.push("--ro-bind", path, path);
  }
  const runtimeDirs = /* @__PURE__ */ new Set(["/run"]);
  for (const path of ["/var/run", process.env.XDG_RUNTIME_DIR]) {
    if (!path || !isAbsolute2(path) || !existsSync(path)) continue;
    const runtime = realpathSync(path);
    if (!isWithin(runtime, "/run", "linux")) runtimeDirs.add(runtime);
  }
  for (const dir of runtimeDirs) args.push("--tmpfs", dir);
  if (plan.network.mode === "all") {
    const resolver = options.resolverPath ?? "/etc/resolv.conf";
    if (existsSync(resolver)) {
      const target = realpathSync(resolver);
      if (statSync(target).isFile() && [...runtimeDirs].some((dir) => isWithin(target, dir, "linux")))
        args.push("--ro-bind", target, target);
    }
  }
  if (plan.network.mode === "none") args.push("--unshare-net");
  args.push("--chdir", options.cwd);
  return args;
}
var keptEnv = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "TERM",
  "TZ",
  "SYSTEMROOT"
];
function sandboxEnv(input) {
  const env = {};
  for (const key of keptEnv) {
    if (input.base[key] !== void 0) env[key] = input.base[key];
  }
  const tmp = input.plan.tmp;
  Object.assign(env, {
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: join2(tmp, ".cache"),
    XDG_DATA_HOME: join2(tmp, ".local", "share"),
    XDG_STATE_HOME: join2(tmp, ".local", "state"),
    // Package managers cache in the home folder, which is read-only here.
    npm_config_cache: join2(tmp, ".npm"),
    PNPM_HOME: join2(tmp, ".pnpm"),
    npm_config_store_dir: join2(tmp, ".pnpm", "store"),
    YARN_CACHE_FOLDER: join2(tmp, ".yarn"),
    KODY_SANDBOX: input.plan.kind
  });
  if (input.proxyUrl) {
    Object.assign(env, {
      HTTP_PROXY: input.proxyUrl,
      HTTPS_PROXY: input.proxyUrl,
      http_proxy: input.proxyUrl,
      https_proxy: input.proxyUrl,
      npm_config_proxy: input.proxyUrl,
      npm_config_https_proxy: input.proxyUrl,
      NODE_USE_ENV_PROXY: "1",
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1"
    });
  }
  Object.assign(env, input.plan.env);
  return env;
}
function sandboxTmpRoot() {
  return join2(tmpdir(), "kody-sandbox");
}
async function sandboxLaunch(input) {
  const platform = input.platform ?? process.platform;
  const sandbox = input.sandbox === void 0 ? availableSandbox(platform) : input.sandbox;
  if (!sandbox) {
    throw new SandboxError(
      "sandbox_unavailable",
      sandboxUnavailableMessage(platform)
    );
  }
  const tmpRootPath = sandboxTmpRoot();
  await mkdir2(tmpRootPath, { recursive: true, mode: 448 });
  const tmpRoot = await realpath2(tmpRootPath);
  const tmp = await mkdtemp(join2(tmpRoot, "cmd-"));
  let proxy = null;
  const cleanup = async () => {
    await proxy?.close();
    await rm(tmp, { recursive: true, force: true }).catch((error) => {
      process.stderr.write(
        "Kody could not remove sandbox scratch files: " + String(error) + "\n"
      );
    });
  };
  try {
    const plan = await planSandbox({
      kind: sandbox.kind,
      declaration: input.declaration,
      cwd: input.cwdWritable === false ? null : input.cwd,
      readOnlyFolders: input.readOnlyFolders ?? [],
      ...input.programPaths ? { programPaths: input.programPaths } : {},
      tmp,
      tmpRoot,
      platform,
      ...input.what ? { what: input.what } : {}
    });
    if (plan.network.mode === "allowlist" && sandbox.kind === "bubblewrap") {
      bubblewrapArgs(plan, { cwd: tmp });
    }
    if (plan.network.mode === "allowlist") {
      proxy = await startSandboxProxy({
        rules: plan.network.hosts.map(parseProxyRule)
      });
    }
    const cwd = input.cwd ?? tmp;
    const env = sandboxEnv({
      plan,
      base: input.baseEnv,
      ...proxy ? { proxyUrl: `http://kody:${proxy.password}@127.0.0.1:${proxy.port}` } : {}
    });
    const variables = Object.entries(input.extraEnv ?? {}).map(
      ([key, value]) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
          throw new SandboxError(
            "sandbox_invalid",
            "Invalid command environment name."
          );
        return key + "=" + value;
      }
    );
    const target = [
      ...variables.length ? ["/usr/bin/env", ...variables] : [],
      input.file,
      ...input.argv
    ];
    const launched = sandbox.kind === "seatbelt" ? {
      file: sandbox.program,
      argv: [
        "-p",
        seatbeltProfile(plan, {
          ...proxy ? { proxyPort: proxy.port } : {},
          ...input.buildToolRoot ? { buildToolRoot: input.buildToolRoot } : {}
        }),
        ...target
      ]
    } : {
      file: sandbox.program,
      argv: [...bubblewrapArgs(plan, { cwd }), "--", ...target]
    };
    const activeProxy = proxy;
    let disposed;
    return {
      kind: sandbox.kind,
      ...launched,
      env,
      cwd,
      dispose: () => disposed ??= (async () => {
        const refusedHosts = activeProxy ? [...activeProxy.refused] : [];
        await cleanup();
        return { refusedHosts };
      })()
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
function parseProxyRule(rule) {
  const match = /^(\*\.)?([^:]+)(?::(\d+))?$/.exec(rule);
  if (!match)
    throw new SandboxError("sandbox_invalid", `Bad host rule ${rule}.`);
  return {
    host: match[2].toLowerCase(),
    subdomains: match[1] !== void 0,
    ports: match[3] ? [Number(match[3])] : [80, 443]
  };
}

export {
  reservedServiceEnvKeys,
  validateServiceEnvKey,
  normalizeServiceEnv,
  SandboxError,
  parseSandboxDeclaration,
  availableSandbox,
  sandboxUnavailableMessage,
  planSandbox,
  seatbeltProfile,
  bubblewrapArgs,
  sandboxEnv,
  sandboxLaunch,
  parseProxyRule,
  MachineCapabilityError,
  parseMachineCommandDefinition,
  parseMachineLanDefinition,
  machineLanCovers,
  describeMachineCommandArgs,
  machineCommandArgsSafeForWindowsBatch,
  resolveMachineCommand,
  advertisedMachineCapabilities,
  emptyEffectiveFs,
  credentialDenylist,
  isDeniedPath,
  localPolicyPath,
  FsAccessError,
  plainPath,
  isAbsolute,
  samePath,
  isWithin,
  readLocalPolicy,
  setLocalAutoUpdateEnabled,
  readLocalCommandsEnabled,
  setLocalCommandsEnabled,
  setLocalCapability,
  removeLocalCapability,
  writeLocalPolicy,
  canonicalHostPath,
  allowLocalPath,
  removeLocalPath,
  folderCapabilityNames,
  effectiveFs,
  deepestMount,
  resolveHostPath,
  fsFeatures
};
