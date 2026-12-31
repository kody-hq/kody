import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  packageGitEnv
} from "./chunk-JCF2MU6I.js";
import "./chunk-XNDQ27F5.js";

// src/publish-git-sizes.ts
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

// ../shared/src/artifacts-limits.ts
var artifactsLimits = {
  pushBytes: 64 * 1024 * 1024,
  pushObjects: 5e4,
  fileBytes: 32 * 1024 * 1024
};

// src/publish-git-sizes.ts
var exec = promisify(execFile);
async function publishGitSizes(cwd) {
  const env = packageGitEnv({
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: ""
  });
  const resolve = (ref) => exec("git", ["rev-parse", "--verify", ref], { cwd, env }).then(
    ({ stdout }) => stdout.trim(),
    () => null
  );
  const head = await resolve("HEAD");
  if (!head) return null;
  const unavailable = {
    head,
    unavailable: "Could not measure the full tip from local Git objects."
  };
  const root = await resolve(`${head}^{tree}`);
  if (!root) return unavailable;
  const tree = spawn("git", ["ls-tree", "--full-tree", "-rltz", head], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "ignore"]
  });
  const pack = spawn(
    "git",
    [
      "pack-objects",
      "--stdout",
      "--quiet",
      "--window-memory=64m",
      "--threads=1"
    ],
    {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"]
    }
  );
  let trackedFiles = 0;
  let trackedBytes = 0;
  const stats = {
    largest: null
  };
  async function* objects() {
    yield head + "\n" + root + "\n";
    let rest = "";
    for await (const chunk of tree.stdout.setEncoding("utf8")) {
      const lines = (rest + chunk).split("\0");
      rest = lines.pop();
      for (const line of lines) {
        const tab = line.indexOf("	");
        const [, type, oid, size] = line.slice(0, tab).split(/ +/);
        if (type === "commit") continue;
        if (type === "blob") {
          const bytes2 = Number(size);
          if (!Number.isSafeInteger(bytes2)) throw new Error("Missing Git blob.");
          trackedFiles++;
          trackedBytes += bytes2;
          if (!stats.largest || bytes2 > stats.largest.bytes)
            stats.largest = { path: line.slice(tab + 1), bytes: bytes2 };
        }
        yield oid + "\n";
      }
    }
  }
  const header = Buffer.alloc(12);
  let bytes = 0;
  async function measure() {
    for await (const chunk of pack.stdout) {
      if (bytes < header.length) chunk.copy(header, bytes);
      bytes += chunk.byteLength;
    }
  }
  try {
    const [[treeCode], [packCode]] = await Promise.all([
      once(tree, "close"),
      once(pack, "close"),
      pipeline(objects(), pack.stdin),
      measure()
    ]);
    if (treeCode !== 0 || packCode !== 0 || bytes < header.length || header.toString("ascii", 0, 4) !== "PACK")
      return unavailable;
    return {
      head,
      tracked_files: trackedFiles,
      tracked_bytes: trackedBytes,
      largest_file: stats.largest,
      depth_one_pack_bytes: bytes,
      depth_one_objects: header.readUInt32BE(8),
      push_limit_bytes: artifactsLimits.pushBytes,
      push_limit_objects: artifactsLimits.pushObjects,
      file_limit_bytes: artifactsLimits.fileBytes,
      publish_download: "filtered_blobs",
      publish_pack_bytes: 0
    };
  } catch {
    return unavailable;
  } finally {
    if (tree.exitCode === null && tree.signalCode === null) tree.kill();
    if (pack.exitCode === null && pack.signalCode === null) pack.kill();
  }
}
export {
  publishGitSizes
};
