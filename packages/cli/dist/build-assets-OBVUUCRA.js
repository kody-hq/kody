import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  assetBuildDirectory,
  assetBuildScript,
  isGeneratedAssetPath,
  maxGeneratedAssetBytes,
  maxGeneratedAssetFileBytes,
  maxGeneratedAssets
} from "./chunk-4AIY5PXU.js";
import {
  sandboxLaunch
} from "./chunk-SACM57UX.js";
import "./chunk-DMQND47D.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/execution-context/build-assets.ts
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { open, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { once } from "node:events";
var runner = String.raw`
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const [manager, script, directory] = process.argv.slice(1)
const run = (...args) => execFileSync(manager, args, { stdio: ['ignore', 2, 2] })
if (manager === 'pnpm') run('install', '--frozen-lockfile')
else run('ci')
run('run', script)

// Keep the raw bytes inside a bounded stream. The parent validates every
// header independently and never follows a path in the untrusted build tree.
const { once } = require('node:events')
async function send(data) {
 if (!process.stdout.write(data)) await once(process.stdout, 'drain')
}
async function visit(path) {
 const stat = fs.lstatSync(path)
 if(stat.isDirectory()){
  for (const name of fs.readdirSync(path)) await visit(path+'/'+name)
  return
 }
 if(!stat.isFile() || stat.nlink!==1)throw Error('Only regular output files are supported.')
 await send(JSON.stringify([path,stat.size])+'\n')
 for await(const chunk of fs.createReadStream(path)) await send(chunk)
}
if(fs.realpathSync(directory)!==process.cwd()+'/'+directory)throw Error('The output directory cannot be a link.')
visit(directory).catch(err=>{console.error(err);process.exitCode=1})
`;
async function receiveBuildAssets(stream, root, directory) {
  let header = Buffer.alloc(0);
  let remaining = 0, total = 0, count = 0;
  let file;
  try {
    for await (let chunk of stream) {
      while (chunk.length) {
        if (file) {
          const bytes = chunk.subarray(0, remaining);
          await file.writeFile(bytes);
          remaining -= bytes.length;
          chunk = chunk.subarray(bytes.length);
          if (!remaining) {
            await file.close();
            file = void 0;
          }
          continue;
        }
        const end = chunk.indexOf(10);
        header = Buffer.concat([
          header,
          end < 0 ? chunk : chunk.subarray(0, end)
        ]);
        if (header.length > 8192)
          throw new Error("Asset header exceeds the limit.");
        if (end < 0) break;
        chunk = chunk.subarray(end + 1);
        const entry = JSON.parse(header.toString());
        header = Buffer.alloc(0);
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !Number.isSafeInteger(entry[1]) || entry[1] < 0 || entry[1] > maxGeneratedAssetFileBytes || ++count > maxGeneratedAssets || (total += entry[1]) > maxGeneratedAssetBytes)
          throw new Error("Invalid or oversized generated asset.");
        if (!entry[0].startsWith(directory + "/") || !isGeneratedAssetPath(entry[0]))
          throw new Error(
            "Generated files must be public files inside kody.app.assets."
          );
        const path = join(root, entry[0]);
        await mkdir(dirname(path), { recursive: true });
        file = await open(path, "wx", 384);
        remaining = entry[1];
        if (!remaining) {
          await file.close();
          file = void 0;
        }
      }
    }
    if (header.length || remaining) throw new Error("Truncated asset stream.");
  } finally {
    await file?.close();
  }
}
async function buildContextAssets(input) {
  if (!input.packageId || process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID !== input.packageId)
    throw new Error(
      "The context operator must set KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID to " + input.packageId + " to allow this package to build assets."
    );
  if (process.platform !== "darwin")
    throw new Error("Context asset builds currently require macOS.");
  const manifest = input.tree.find((file) => file.path === "package.json");
  if (!manifest || !("bytes" in manifest) || createHash("sha256").update(manifest.bytes).digest("hex") !== input.manifestSha256 || assetBuildDirectory(manifest.bytes.toString()) !== input.directory)
    throw new Error("The build plan does not match package.json.");
  const lockfile = input.tree.find((file) => file.path === "pnpm-lock.yaml") ?? input.tree.find((file) => file.path === "package-lock.json");
  if (!lockfile)
    throw new Error(
      "Commit pnpm-lock.yaml or package-lock.json before building assets."
    );
  const manager = lockfile.path === "pnpm-lock.yaml" ? "pnpm" : "npm";
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "kody-assets-")));
  try {
    for (const file of input.tree) {
      input.signal?.throwIfAborted();
      if (file.path.split("/").some(
        (part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git"
      ) || file.path === input.directory || file.path.startsWith(input.directory + "/"))
        throw new Error("Use a clean Git tree without generated assets.");
      const bytes = "bytes" in file ? file.bytes : await file.readBytes();
      if (bytes === null) {
        if (file === lockfile)
          throw new Error(
            `The committed ${file.path} must resolve to a regular file before building assets.`
          );
        continue;
      }
      const dest = join(cwd, file.path);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes, { flag: "wx" });
    }
    const bin = dirname(process.execPath);
    if (dirname(bin) === "/")
      throw new Error(
        "Install Node in a dedicated tool directory before running context builds."
      );
    const launch = await sandboxLaunch({
      cwd,
      file: process.execPath,
      argv: ["-e", runner, manager, assetBuildScript, input.directory],
      baseEnv: { PATH: bin + ":/usr/bin:/bin" },
      declaration: { network: ["registry.npmjs.org"] },
      buildToolRoot: dirname(bin)
    });
    try {
      const root = await realpath(await mkdtemp(join(tmpdir(), "kody-output-")));
      try {
        await runAssetBuilder(
          launch,
          root,
          input.directory,
          input.signal,
          input.onOutput
        );
        input.signal?.throwIfAborted();
        await input.upload(root);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    } finally {
      await launch.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
async function runAssetBuilder(launch, root, directory, signal, onOutput) {
  signal?.throwIfAborted();
  const child = spawn(launch.file, launch.argv, {
    cwd: launch.cwd,
    env: { ...launch.env, HOME: launch.env.TMPDIR },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let failure = "";
  const stop = () => {
    if (child.pid === void 0) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH")
        failure = "Could not stop the asset build process group.";
    }
  };
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => {
    failure = "Asset build exceeded eight minutes.";
    stop();
  }, 48e4);
  let log = "";
  let partial = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    log = (log + chunk).slice(-4096);
    if (!onOutput) return;
    for (const fragment of chunk.split(/(?<=\n)/)) {
      if (partial.length <= 16384) partial += fragment;
      if (!fragment.endsWith("\n")) continue;
      onOutput(partial.replace(/\r?\n$/, ""));
      partial = "";
    }
  });
  child.stderr.once("end", () => {
    if (partial) onOutput?.(partial);
  });
  child.once("exit", stop);
  try {
    const closed = once(child, "close");
    const [[code]] = await Promise.all([
      closed,
      receiveBuildAssets(child.stdout, root, directory).catch((error) => {
        stop();
        throw error;
      })
    ]);
    signal?.throwIfAborted();
    if (failure || code !== 0) {
      onOutput?.(
        "[error] " + (failure || (typeof code === "number" ? "Asset build exited with code " + code + "." : "The asset build stopped."))
      );
      throw new Error(failure || "Asset build failed. " + log);
    }
  } finally {
    signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
  }
}
export {
  buildContextAssets,
  receiveBuildAssets
};
