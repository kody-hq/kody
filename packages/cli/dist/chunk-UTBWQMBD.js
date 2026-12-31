import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  redact
} from "./chunk-YMQTU32J.js";

// src/dev/workerd-process.ts
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
var workerdStartTimeoutMs = 3e4;
async function startWorkerd(input) {
  const child = spawn(
    input.workerdPath,
    ["serve", input.configPath, "--control-fd=3"],
    {
      cwd: input.cwd,
      env: input.env,
      stdio: ["ignore", "pipe", "pipe", "pipe"]
    }
  );
  if (child.pid !== void 0) input.onSpawn?.(child.pid);
  let startupStderr = "";
  let listening = false;
  forEachLine(child.stdout, input.onStdoutLine);
  forEachLine(child.stderr, (line) => {
    if (!listening) startupStderr += `${line}
`;
    input.onStderrLine(line);
  });
  const exited = new Promise((resolve) => {
    child.once(
      "exit",
      (code, signal) => resolve(`workerd exit ${signal ?? code}`)
    );
    child.once("error", (error) => resolve(`workerd error: ${error.message}`));
  });
  const port = await waitForListen(child, exited, () => {
    const trimmed = redact(startupStderr.trim());
    return trimmed ? `
${trimmed}` : "";
  });
  listening = true;
  return {
    pid: child.pid ?? -1,
    port,
    exited,
    kill: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      await Promise.race([
        exited,
        new Promise((resolve) => setTimeout(resolve, 1e3))
      ]);
    }
  };
}
function forEachLine(stream, onLine) {
  if (!stream) return;
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (line.length > 0) onLine(line);
  });
}
function waitForListen(child, exited, stderr) {
  return new Promise((resolve, reject) => {
    const control = child.stdio[3];
    let buffered = "";
    let settled = false;
    const settle = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      settle(() => {
        child.kill("SIGKILL");
        reject(
          new Error(
            `workerd did not start within ${workerdStartTimeoutMs / 1e3}s.${stderr()}`
          )
        );
      });
    }, workerdStartTimeoutMs);
    control?.on("data", (chunk) => {
      buffered += chunk.toString("utf8");
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        const port = parseListenPort(line);
        if (port !== null) settle(() => resolve(port));
      }
    });
    void exited.then((detail) => {
      settle(
        () => reject(new Error(`workerd failed to start (${detail})${stderr()}`))
      );
    });
  });
}
function parseListenPort(line) {
  if (!line.trim()) return null;
  try {
    const event = JSON.parse(line);
    return event.event === "listen" && event.socket === "http" && typeof event.port === "number" ? event.port : null;
  } catch {
    return null;
  }
}
function cleanWorkerdStderrLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (/^stack:(\s+\S+@[0-9a-fx]+)+\s*$/i.test(trimmed)) return null;
  const prefixed = /^workerd\/\S+:\d+: (?:error|warning|info|debug): (.*)$/.exec(trimmed);
  const body = prefixed ? prefixed[1] : trimmed;
  return body.replace(/\S+\.(?:c\+\+|h):\d+: failed: /g, "").replace(/(?:remote\.)?jsg\.(\w*Error)(?=:)/g, "$1");
}

export {
  startWorkerd,
  cleanWorkerdStderrLine
};
