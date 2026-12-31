import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/execution-context/windows-command.ts
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
var isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
function windowsEnv(env, name) {
  const key = Object.keys(env).find(
    (candidate) => candidate.toUpperCase() === name.toUpperCase()
  );
  return key === void 0 ? void 0 : env[key];
}
function pathExts(env) {
  return (windowsEnv(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").map((ext) => ext.trim().toLowerCase()).filter(Boolean);
}
function resolveWindowsExecutable(file, env, exists = isFile) {
  const exts = win32.extname(file) ? [""] : pathExts(env);
  const hasDir = /[\\/]/.test(file) || win32.isAbsolute(file);
  const dirs = hasDir ? [""] : (windowsEnv(env, "PATH") ?? "").split(";").filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = dir ? win32.join(dir, file + ext) : file + ext;
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}
var metaChars = /([()\][%!^"`<>&|;, *?])/g;
var disallowedControlChars = /[\r\n\0]/;
var WindowsCommandError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "WindowsCommandError";
  }
};
function assertNoDisallowedControlChars(value, label) {
  if (disallowedControlChars.test(value)) {
    throw new WindowsCommandError(
      `${label} cannot contain CR, LF or NUL characters.`
    );
  }
}
function isWindowsBatchFile(path) {
  return /\.(cmd|bat)$/i.test(path);
}
function escapeCmdCommand(value) {
  assertNoDisallowedControlChars(value, "Executable path");
  return value.replace(metaChars, "^$1");
}
function escapeCmdArgument(value, doubleEscape) {
  assertNoDisallowedControlChars(value, "Batch command argument");
  let arg = value.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  arg = arg.replace(/(?=(\\+?)?)\1$/, "$1$1");
  arg = `"${arg}"`.replace(metaChars, "^$1");
  return doubleEscape ? arg.replace(metaChars, "^$1") : arg;
}
function cmdExe(env) {
  return windowsEnv(env, "ComSpec") || "cmd.exe";
}
function powershellExe(env, exists = isFile) {
  const pwsh = resolveWindowsExecutable("pwsh.exe", env, exists);
  if (pwsh) return pwsh;
  const root = windowsEnv(env, "SystemRoot") || "C:\\Windows";
  const builtIn = win32.join(
    root,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  return exists(builtIn) ? builtIn : "powershell.exe";
}
var utf8Prelude = "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";
function windowsShellLaunch(command, shell, env, exists = isFile) {
  if (shell === "cmd") {
    return {
      file: cmdExe(env),
      argv: ["/d", "/s", "/c", `"chcp 65001 >nul & ${command}"`],
      verbatim: true
    };
  }
  return {
    file: powershellExe(env, exists),
    argv: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      utf8Prelude + command
    ],
    verbatim: false
  };
}
function windowsFileLaunch(file, args, env, exists = isFile) {
  assertNoDisallowedControlChars(file, "Executable path");
  const resolved = resolveWindowsExecutable(file, env, exists) ?? file;
  assertNoDisallowedControlChars(resolved, "Executable path");
  if (!isWindowsBatchFile(resolved)) {
    return { file: resolved, argv: args, verbatim: false };
  }
  const line = [
    escapeCmdCommand(win32.normalize(resolved)),
    ...args.map((arg) => escapeCmdArgument(arg, true))
  ].join(" ");
  return {
    file: cmdExe(env),
    argv: ["/d", "/s", "/c", `"${line}"`],
    verbatim: true
  };
}
function killWindowsTree(pid, options = {}) {
  const root = Math.trunc(pid);
  const killer = options.leaderExited ? spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      orphanSweep(root)
    ],
    { stdio: "ignore", windowsHide: true }
  ) : spawn("taskkill.exe", ["/PID", String(root), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true
  });
  killer.on("error", () => {
  });
  return new Promise((resolve) => killer.once("close", () => resolve()));
}
function orphanSweep(root) {
  return [
    "$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)",
    `$seen = @{ ${root} = $true }`,
    "$todo = [System.Collections.Generic.Queue[int]]::new()",
    `$todo.Enqueue(${root})`,
    "while ($todo.Count) {",
    "  $parent = $todo.Dequeue()",
    "  foreach ($p in $all) {",
    "    if ($p.ParentProcessId -eq $parent -and -not $seen.ContainsKey([int]$p.ProcessId)) {",
    "      $seen[[int]$p.ProcessId] = $true",
    "      $todo.Enqueue([int]$p.ProcessId)",
    "      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue",
    "    }",
    "  }",
    "}"
  ].join("\n");
}

export {
  resolveWindowsExecutable,
  WindowsCommandError,
  isWindowsBatchFile,
  windowsShellLaunch,
  windowsFileLaunch,
  killWindowsTree
};
