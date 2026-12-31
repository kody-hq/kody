import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/open-url.ts
import { spawn } from "node:child_process";
var openerSettleMs = 1500;
async function openUrl(url, options = {}) {
  const platform = options.platform ?? process.platform;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  const spawnFn = options.spawnFn ?? spawn;
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (opened) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(opened);
    };
    const timer = setTimeout(
      () => finish(true),
      options.settleMs ?? openerSettleMs
    );
    let child;
    try {
      child = spawnFn(command, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
    } catch {
      finish(false);
      return;
    }
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0 || code === null));
    child.unref();
  });
}

export {
  openUrl
};
