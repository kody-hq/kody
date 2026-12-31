import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  publishBuildUploadUrl,
  ticketFetch
} from "./chunk-S65IDIQT.js";
import {
  uploadedMessage
} from "./chunk-HK4AN7IP.js";
import {
  packageCheckBody
} from "./chunk-LQLEFN7F.js";
import {
  packageGitEnv
} from "./chunk-JCF2MU6I.js";
import {
  assetBuildScript,
  isGeneratedAssetPath,
  maxGeneratedAssetBytes,
  maxGeneratedAssetFileBytes,
  maxGeneratedAssets
} from "./chunk-4AIY5PXU.js";
import {
  isExternalAssetDirectory,
  normalizePackageAppAssetsPath,
  readPackageAppAssetsDirectoryValue
} from "./chunk-7PQPGAFX.js";

// src/publish-assets.ts
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, constants } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

// ../shared/src/package-app-client-module-name.ts
var clientModuleHashLength = 16;
var packageAppClientModuleNamePattern = new RegExp(
  `^client\\.[A-Za-z0-9_-]{${clientModuleHashLength}}\\.js$`
);
var packageAppVersionAssetName = "__version.json";

// src/publish-assets.ts
var exec = promisify(execFile);
var mib = 1024 * 1024;
function sourceSizes(tree) {
  const files = Object.entries({
    ...Object.fromEntries(
      Object.entries(tree.files).map(([path, text]) => [
        path,
        Buffer.byteLength(text)
      ])
    ),
    ...tree.binaryFiles
  }).sort((a, b) => Number(b[1]) - Number(a[1]));
  return {
    raw_bytes: files.reduce((sum, [, bytes]) => sum + Number(bytes), 0),
    files: files.length,
    encoded_bytes: Buffer.byteLength(JSON.stringify(packageCheckBody(tree))),
    largest: files.slice(0, 5)
  };
}
function quote(path) {
  return "'" + path.replaceAll("'", "'\\''") + "'";
}
function checkSizeAdvice(tree) {
  const raw = tree.files["package.json"];
  if (!raw) return "";
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    return " Check the package.json syntax.";
  }
  const assets = readPackageAppAssetsDirectoryValue(pkg?.kody?.app?.assets);
  const dir = assets && normalizePackageAppAssetsPath(assets);
  return dir && Object.keys({ ...tree.files, ...tree.binaryFiles }).some(
    (path) => path.startsWith(dir + "/")
  ) ? "\n" + migrationCommands(dir) : "";
}
function migrationCommands(directory) {
  return [
    `printf '%s\\n' ${quote("/" + directory + "/")} >> .gitignore`,
    `git rm -r --cached -- ${quote(directory)}`,
    "git add .gitignore package.json",
    "git commit -m 'Keep generated assets outside Git'",
    "git push",
    "kody package publish"
  ].join("\n");
}
async function checkedPath(path, directory) {
  const stat = await lstat(path);
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || await realpath(path) !== path)
    throw new Error("Asset paths cannot use symlinks: " + path);
  return stat;
}
async function openAsset(path, bytes) {
  const stat = await checkedPath(path, false);
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  );
  try {
    const current = await handle.stat();
    if (current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== bytes || !current.isFile())
      throw new Error("Asset changed during publish: " + path);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function discoverCheckAssets(cwd, snapshotPaths) {
  return (await discoverAssetDirectory(cwd, "check", snapshotPaths))?.manifest;
}
async function assetDirectoryOnDisk(cwd, directory) {
  if (!isExternalAssetDirectory(directory))
    throw new Error("Use a dedicated package asset directory.");
  const root = join(await realpath(cwd), directory);
  if (!existsSync(root)) return null;
  if (await realpath(root) !== root)
    throw new Error("Asset directories cannot use symlinks.");
  return root;
}
async function validateDevAssets(cwd, directory) {
  const root = await assetDirectoryOnDisk(cwd, directory);
  if (!root || !(await scanAssets(root, { mode: "serve" })).files.length)
    throw new Error(
      `No publishable files under "${directory}". Build the declared app assets before starting kody dev.`
    );
}
function discoverAssetSizes(cwd) {
  return discoverAssetDirectory(cwd, "dry-run");
}
async function discoverAssets(cwd) {
  const assets = await discoverAssetDirectory(cwd, "publish");
  if (!assets) return null;
  const git = (...args) => exec("git", args, { cwd, env: packageGitEnv() });
  const commit = (await git("rev-parse", "HEAD")).stdout.trim();
  if ((await git(
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    "package.json"
  )).stdout.trim())
    throw new Error("Commit package.json before publishing generated assets.");
  return { ...assets, commit };
}
async function discoverAssetDirectory(cwd, mode, snapshotPaths) {
  const pkg = join(cwd, "package.json");
  if (!existsSync(pkg)) return null;
  const json = JSON.parse(await readFile(pkg, "utf8"));
  if (mode === "publish" && Object.hasOwn(json.scripts ?? {}, assetBuildScript))
    return null;
  const declaration = json.kody?.app?.assets;
  const raw = readPackageAppAssetsDirectoryValue(declaration);
  if (!raw) return null;
  const directory = normalizePackageAppAssetsPath(raw);
  if (!directory) throw new Error("Use a dedicated package asset directory.");
  const inSource = snapshotPaths && [...snapshotPaths].some((path) => path.startsWith(directory + "/"));
  const missing = () => {
    if (mode === "check")
      throw new Error(
        `No publishable files under "${directory}". Generate the declared app assets, or include the source files in the publish snapshot.`
      );
    return null;
  };
  const root = await assetDirectoryOnDisk(cwd, directory);
  if (!root) return missing();
  const git = (...args) => exec("git", args, { cwd, env: packageGitEnv(), maxBuffer: 16 * mib });
  const inGit = await git("rev-parse", "--is-inside-work-tree").then(
    ({ stdout }) => stdout.trim() === "true",
    () => false
  );
  if (!inGit) {
    if (mode === "dry-run" || inSource) return null;
    if (mode === "check") return missing();
    throw new Error("Publish generated assets from a Git checkout.");
  }
  const list = mode === "publish" ? ["ls-tree", "-r", "-z", "HEAD"] : ["ls-files", "--cached", "-z"];
  const tracked = (await git("--literal-pathspecs", ...list, "--", directory)).stdout.length > 0;
  if (tracked || inSource) {
    const { stdout } = await git(
      "--literal-pathspecs",
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
      "--",
      directory
    );
    if (stdout.split("\0").some((path) => isGeneratedAssetPath(path.slice(directory.length + 1))))
      throw new Error(
        tracked ? "The asset directory has Git-ignored output and also contains tracked files. Keep the directory in source or move all generated files outside Git.\n" + migrationCommands(directory) : "The asset directory mixes source files and Git-ignored output. Keep all assets in source or ignore the entire output directory."
      );
    if (mode !== "dry-run") return inSource ? null : missing();
  } else {
    const ignored = await git(
      "check-ignore",
      "--no-index",
      "--",
      directory + "/"
    ).then(
      () => true,
      (error) => {
        if (Number(error.code) === 1) return false;
        throw error;
      }
    );
    if (!ignored) return missing();
  }
  const { files, total } = await scanAssets(root, { mode });
  if (!files.length) return missing();
  const immutable = (declaration.immutable ?? []).map(
    normalizePackageAppAssetsPath
  );
  if (immutable.some((path) => !path))
    throw new Error("Invalid immutable app asset prefix.");
  return {
    root,
    tracked,
    total,
    manifest: { directory, immutable, files }
  };
}
async function uploadAssets(assets, apiUrl, created, fetchFn = fetch) {
  const ticket = {
    ticket: created.upload_ticket,
    uploadUrl: publishBuildUploadUrl(apiUrl, created.upload_path)
  };
  return uploadAssetDirectory(assets, ticket, fetchFn);
}
async function uploadAssetDirectory(assets, ticket, fetchFn, signal, onOutput) {
  const { manifest } = assets;
  const call = (path, init) => ticketFetch(fetchFn, ticket, "/assets/" + path, {
    ...init,
    ...signal ? { signal } : {}
  });
  const prepared = await call("prepare", {
    method: "POST",
    body: JSON.stringify(manifest),
    headers: { "content-type": "application/json" }
  });
  const missing = new Set(prepared.body.missing);
  const total = missing.size;
  const initial = { unit: "asset", done: 0, total };
  onOutput?.(
    total ? "Uploading " + total + (total === 1 ? " asset." : " assets.") : uploadedMessage(initial),
    initial
  );
  let lastUpdate = Date.now();
  let uploaded = 0;
  for (const file of manifest.files) {
    if (!missing.delete(file.sha256)) continue;
    for (let attempt = 0; ; attempt++) {
      try {
        const handle = await openAsset(join(assets.root, file.path), file.bytes);
        try {
          const init = {
            method: "PUT",
            duplex: "half",
            headers: { "content-length": String(file.bytes) },
            body: file.bytes ? handle.readableWebStream() : null
          };
          await call(file.sha256, init);
        } finally {
          await handle.close();
        }
        break;
      } catch (error) {
        signal?.throwIfAborted();
        if (attempt >= 2) {
          onOutput?.("[error] Asset upload failed for " + file.path);
          throw error;
        }
        onOutput?.("[warn] Retrying asset upload for " + file.path);
        process.stderr.write("Retrying asset upload: " + file.path + "\n");
      }
    }
    uploaded++;
    if (onOutput && (uploaded === total || Date.now() - lastUpdate >= 500)) {
      lastUpdate = Date.now();
      const progress = { ...initial, done: uploaded };
      onOutput(uploadedMessage(progress), progress);
    }
  }
  const sealed = await call("seal", { method: "POST" });
  return { uploaded, digest: sealed.body.digest };
}
async function scanAssets(root, {
  mode = "publish",
  strict,
  signal
}) {
  const files = [];
  let total = 0;
  async function walk(folder) {
    await checkedPath(resolve(root, folder), true);
    for (const entry of await readdir(join(root, folder), {
      withFileTypes: true
    })) {
      signal?.throwIfAborted();
      const path = folder + entry.name;
      if (strict && !isGeneratedAssetPath(path))
        throw new Error(
          "Generated files must be public files inside kody.app.assets."
        );
      if (entry.name.startsWith(".") && entry.name !== ".well-known") continue;
      if (entry.isDirectory()) {
        await walk(path + "/");
        continue;
      }
      if (!entry.isFile())
        throw new Error(
          "Use regular build files in the asset directory: " + path
        );
      const full = join(root, path);
      const stat = await checkedPath(full, false);
      if ((strict || mode === "serve") && stat.nlink !== 1)
        throw new Error("Use regular build files without links.");
      const bytes = stat.size;
      total += bytes;
      if (mode !== "dry-run") {
        if (!isGeneratedAssetPath(path) || path.length > 512 || path === packageAppVersionAssetName || packageAppClientModuleNamePattern.test(path))
          throw new Error("Reserved or unsafe asset path: " + path);
        if (bytes > maxGeneratedAssetFileBytes)
          throw new Error(
            path + " is " + bytes + " bytes. Compress or split it below 95 MiB."
          );
        if (total > maxGeneratedAssetBytes || files.length >= maxGeneratedAssets)
          throw new Error("Reduce assets to 512 MiB and 2,000 files.");
      }
      let sha256 = "0".repeat(64);
      if (mode === "publish" || mode === "check") {
        const hash = createHash("sha256");
        const handle = await openAsset(full, bytes);
        try {
          for await (const chunk of handle.createReadStream({
            autoClose: false,
            ...signal ? { signal } : {}
          }))
            hash.update(chunk);
        } finally {
          await handle.close();
        }
        sha256 = hash.digest("hex");
      }
      files.push({ path, bytes, sha256 });
    }
  }
  await walk("");
  return { files, total };
}
async function uploadGeneratedAssets(cwd, directory, manifestText, ticket, fetchFn, signal, onOutput) {
  onOutput?.("Checking generated assets.");
  const root = join(await realpath(cwd), directory);
  const { files } = await scanAssets(root, {
    strict: true,
    ...signal ? { signal } : {}
  });
  if (!files.length) throw new Error("Expected generated assets.");
  const immutable = (JSON.parse(manifestText).kody.app.assets.immutable ?? []).map(normalizePackageAppAssetsPath);
  return uploadAssetDirectory(
    { root, manifest: { directory, immutable, files } },
    ticket,
    fetchFn,
    signal,
    onOutput
  );
}

export {
  sourceSizes,
  checkSizeAdvice,
  discoverCheckAssets,
  validateDevAssets,
  discoverAssetSizes,
  discoverAssets,
  uploadAssets,
  uploadGeneratedAssets
};
