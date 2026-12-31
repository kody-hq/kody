import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  packageGitEnv
} from "./chunk-JCF2MU6I.js";

// src/package-check-files.ts
import { execFile } from "node:child_process";
import {
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  stat
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import ignore from "ignore";
var execFileAsync = promisify(execFile);
var skippedDirectories = /* @__PURE__ */ new Set(["node_modules", ".git"]);
function packageCheckBody(tree) {
  return {
    files: tree.files,
    binary_contents: tree.binaryContents,
    ...tree.externalAssets && { external_assets: tree.externalAssets }
  };
}
async function listGitFiles(root, { trackedOnly = false } = {}) {
  try {
    const { stdout } = await execFileAsync(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        ...trackedOnly ? [] : ["--others", "--exclude-standard"]
      ],
      { cwd: root, env: packageGitEnv(), maxBuffer: 64 * 1024 * 1024 }
    );
    return stdout.split("\0").filter((path) => path.length > 0);
  } catch (error) {
    if (await gitTopLevel(root) !== null || await hasGitMetadata(root))
      throw new Error(
        "Git could not list the package files. Check `git ls-files --cached --others --exclude-standard` before retrying.",
        { cause: error }
      );
    return null;
  }
}
async function hasGitMetadata(root) {
  let dir = await realpath(root);
  for (; ; ) {
    try {
      await lstat(join(dir, ".git"));
      return true;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}
async function gitTopLevel(root) {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: root, env: packageGitEnv() }
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
function isMissingPathError(error) {
  const code = error?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
async function walkFiles(root, dir = root) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (skippedDirectories.has(entry.name)) continue;
      files.push(...await walkFiles(root, join(dir, entry.name)));
    } else if (entry.isFile()) {
      files.push(relative(root, join(dir, entry.name)).split(sep).join("/"));
    }
  }
  return files;
}
var kodyIgnoreFileName = ".kodyignore";
var neverKodyIgnored = /* @__PURE__ */ new Set(["package.json", kodyIgnoreFileName]);
function createKodyIgnoreMatcher(content) {
  if (content == null || content.trim() === "") return null;
  let matcher = ignore().add(content);
  let cachedPaths = 0;
  return (relativePath) => {
    const path = relativePath.replace(/^\/+/, "");
    if (path === "" || neverKodyIgnored.has(path)) return false;
    if (cachedPaths === 1e3) {
      matcher = ignore().add(matcher);
      cachedPaths = 0;
    }
    cachedPaths++;
    try {
      return matcher.ignores(path);
    } catch {
      return false;
    }
  };
}
async function readKodyIgnore(root) {
  try {
    return await readFile(join(root, kodyIgnoreFileName), "utf8");
  } catch {
    return null;
  }
}
async function listPackageCheckPaths(root) {
  const paths = [];
  for await (const { path } of packageCheckEntries(root)) paths.push(path);
  return paths;
}
async function* packageCheckEntries(root, { includeTrackedNodeModules = false } = {}) {
  const listed = await listGitFiles(root);
  const paths = listed ?? await walkFiles(root);
  const isKodyIgnored = createKodyIgnoreMatcher(await readKodyIgnore(root));
  let tracked;
  let gitRoot;
  let eligible;
  const checkedDirectories = /* @__PURE__ */ new Set(["."]);
  for (const path of paths.sort()) {
    const segments = path.split("/");
    if (segments.includes(".git") || isKodyIgnored?.(path)) continue;
    if (segments.includes("node_modules")) {
      if (!listed || !includeTrackedNodeModules) continue;
      tracked ??= new Set(await listGitFiles(root, { trackedOnly: true }));
      if (!tracked.has(path)) continue;
    }
    const fullPath = join(root, path);
    let entryStat;
    try {
      entryStat = await lstat(fullPath);
    } catch (error) {
      if (isMissingPathError(error)) continue;
      throw error;
    }
    let directory = dirname(path);
    while (!checkedDirectories.has(directory)) {
      if ((await lstat(join(root, directory))).isSymbolicLink())
        throw new Error(
          `The tracked file "${path}" is under a directory symlink. Restore the directory or remove the file from the index.`
        );
      checkedDirectories.add(directory);
      directory = dirname(directory);
    }
    if (entryStat.isSymbolicLink()) {
      gitRoot ??= await realpath(await gitTopLevel(root) ?? root);
      const target = await readlink(fullPath);
      let resolved;
      try {
        resolved = await realpath(fullPath);
      } catch {
        throw new Error(
          formatTrackedSymlinkError({ path, target, reason: "missing" })
        );
      }
      if (isAbsolute(target) || !isInsideRoot(gitRoot, resolved)) {
        throw new Error(
          formatTrackedSymlinkError({ path, target, reason: "outside" })
        );
      }
      eligible ??= new Set(
        await realpath(root) === gitRoot ? listed : await listGitFiles(gitRoot)
      );
      const file = relative(gitRoot, resolved).split(sep).join("/");
      if (!eligible.has(file) || !(await stat(resolved)).isFile())
        throw new Error(
          formatTrackedSymlinkError({ path, target, reason: "missing" })
        );
    } else if (!entryStat.isFile()) {
      continue;
    }
    yield { path, fullPath };
  }
}
function unpublishedBundleInputPaths(input) {
  const missing = [];
  for (const absolute of input.absoluteInputs) {
    const rel = relative(input.packageRoot, absolute);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
      missing.push(rel.split(sep).join("/") || absolute);
      continue;
    }
    const posix = rel.split(sep).join("/");
    if (!input.snapshotPaths.has(posix)) {
      missing.push(posix);
    }
  }
  return missing;
}
function formatUnpublishedBundleInputMessage(relativePath, options) {
  if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) {
    return `${relativePath} is imported from outside the package folder, and a package only bundles files inside its own folder (the one with its package.json). Move or copy it into the package and import it from there.`;
  }
  const base = `${relativePath} is imported but will not be in the published snapshot (gitignored, untracked, or matched by .kodyignore). Commit it and keep it out of .kodyignore, or generate it somewhere publish can see.`;
  if (options?.hasPrebuild === true) {
    return `${base} Note: kody.dev.prebuild runs only in \`kody dev\`; publish builds the git snapshot, so commit generated output.`;
  }
  return base;
}
var utf8 = new TextDecoder("utf-8", { fatal: true });
function isInsideRoot(realRoot, target) {
  return target === realRoot || target.startsWith(`${realRoot}${sep}`);
}
function formatTrackedSymlinkError(input) {
  const location = input.reason === "missing" ? "missing from the package" : "outside the repo";
  return `Tracked symlink \`${input.path}\` points to \`${input.target}\`, which is ${location} (publish clones only files git tracks). Commit the files it points to in its place, remove the symlink from git, or list it in \`.kodyignore\` next to package.json.`;
}
async function collectPackageCheckFiles(root, options) {
  const includeBinaryContents = options?.includeBinaryContents !== false;
  const decoder = options?.preserveByteOrderMark ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }) : utf8;
  const files = /* @__PURE__ */ new Map();
  const binaryFiles = /* @__PURE__ */ new Map();
  const binaryContents = /* @__PURE__ */ new Map();
  for await (const { path, fullPath } of packageCheckEntries(root, options)) {
    let bytes;
    try {
      bytes = await readFile(fullPath);
    } catch (error) {
      if (isMissingPathError(error)) continue;
      throw error;
    }
    if (path.toLowerCase().endsWith(".wasm")) {
      binaryFiles.set(path, bytes.byteLength);
      if (includeBinaryContents) {
        binaryContents.set(path, bytes.toString("base64"));
      }
      continue;
    }
    try {
      files.set(path, decoder.decode(bytes));
    } catch {
      binaryFiles.set(path, bytes.byteLength);
      if (includeBinaryContents) {
        binaryContents.set(path, bytes.toString("base64"));
      }
    }
  }
  return {
    files: Object.fromEntries(files),
    binaryFiles: Object.fromEntries(binaryFiles),
    binaryContents: Object.fromEntries(binaryContents)
  };
}

export {
  packageCheckBody,
  createKodyIgnoreMatcher,
  listPackageCheckPaths,
  unpublishedBundleInputPaths,
  formatUnpublishedBundleInputMessage,
  collectPackageCheckFiles
};
