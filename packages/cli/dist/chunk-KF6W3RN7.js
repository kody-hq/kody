import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";

// src/skill.ts
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
var skillRelativePath = "skills/kody/SKILL.md";
var hostedSkillName = "kody-cli";
var skillFrontmatter = `---
name: kody
description: >
  Install and bootstrap the Kody CLI, then prefer \`execute\` when Node and a
  shell are available. Use when the person mentions Kody or wants local execute
  instead of hosted unique worker-days.
---

`;
var hostedAgentSkillsIndexPath = "/.well-known/agent-skills/index.json";
function bundledSkillPath() {
  return join(fileURLToPath(new URL("../", import.meta.url)), skillRelativePath);
}
function agentSkillsOriginFromMcpUrl(mcpUrl = defaultMcpUrl) {
  return new URL(mcpUrl).origin;
}
function userSkillTargets(home = homedir()) {
  return [
    {
      host: "Claude Code",
      path: join(home, ".claude", "skills", "kody", "SKILL.md")
    },
    {
      host: "Cursor",
      path: join(home, ".cursor", "skills", "kody", "SKILL.md")
    },
    {
      host: "Codex",
      path: join(home, ".codex", "skills", "kody", "SKILL.md")
    },
    {
      host: "Agents",
      path: join(home, ".agents", "skills", "kody", "SKILL.md")
    }
  ];
}
function projectSkillTargets(cwd = process.cwd()) {
  return [
    {
      host: "Agents",
      path: join(cwd, ".agents", "skills", "kody", "SKILL.md")
    },
    {
      host: "Cursor",
      path: join(cwd, ".cursor", "skills", "kody", "SKILL.md")
    },
    {
      host: "Codex",
      path: join(cwd, ".codex", "skills", "kody", "SKILL.md")
    },
    {
      host: "Claude Code",
      path: join(cwd, ".claude", "skills", "kody", "SKILL.md")
    }
  ];
}
function sha256Digest(body) {
  return `sha256:${createHash("sha256").update(body, "utf8").digest("hex")}`;
}
function wrapHostedSkillBody(body) {
  const trimmed = body.replace(/^\uFEFF/, "");
  if (trimmed.startsWith("---\n") || trimmed.startsWith("---\r\n")) {
    return trimmed.endsWith("\n") ? trimmed : `${trimmed}
`;
  }
  const normalized = trimmed.endsWith("\n") ? trimmed : `${trimmed}
`;
  return `${skillFrontmatter}${normalized}`;
}
function extractSkillBodyForDigest(fileContents) {
  const trimmed = fileContents.replace(/^\uFEFF/, "");
  if (!trimmed.startsWith("---")) {
    return trimmed.endsWith("\n") ? trimmed : `${trimmed}
`;
  }
  const end = trimmed.indexOf("\n---", 3);
  if (end === -1) {
    return trimmed.endsWith("\n") ? trimmed : `${trimmed}
`;
  }
  const body = trimmed.slice(end + "\n---".length).replace(/^(?:\r?\n)+/, "");
  return body.endsWith("\n") ? body : `${body}
`;
}
var hostedSkillFetchTimeoutMs = 5e3;
async function fetchHostedKodyCliSkill(input) {
  const origin = (input.origin ?? agentSkillsOriginFromMcpUrl()).replace(
    /\/$/,
    ""
  );
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? hostedSkillFetchTimeoutMs;
  try {
    const indexResponse = await fetchImpl(
      `${origin}${hostedAgentSkillsIndexPath}`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
      }
    );
    if (!indexResponse.ok) return null;
    const index = await indexResponse.json();
    const entry = index.skills?.find((skill) => skill.name === hostedSkillName);
    if (!entry?.url || !entry.digest) return null;
    const skillResponse = await fetchImpl(entry.url, {
      headers: { accept: "text/markdown, text/plain;q=0.9, */*;q=0.8" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!skillResponse.ok) return null;
    const rawBody = await skillResponse.text();
    const body = rawBody.endsWith("\n") ? rawBody : `${rawBody}
`;
    if (sha256Digest(body) !== entry.digest) return null;
    return {
      body,
      digest: entry.digest,
      url: entry.url
    };
  } catch {
    return null;
  }
}
async function installSkill(input) {
  const hosted = input.sourcePath ? null : await fetchHostedKodyCliSkill({
    origin: input.origin,
    fetchImpl: input.fetchImpl
  });
  const source = input.sourcePath ?? bundledSkillPath();
  const body = hosted ? wrapHostedSkillBody(hosted.body) : await readFile(source, "utf8");
  const targets = input.project ? projectSkillTargets(input.cwd) : userSkillTargets(input.home);
  for (const target of targets) {
    await mkdir(dirname(target.path), { recursive: true });
    await writeFile(target.path, body, "utf8");
  }
  return targets;
}
async function refreshInstalledSkills(input = {}) {
  const hosted = await fetchHostedKodyCliSkill({
    origin: input.origin,
    fetchImpl: input.fetchImpl
  });
  if (!hosted) return [];
  const nextBody = wrapHostedSkillBody(hosted.body);
  const refreshed = [];
  const candidates = userSkillTargets(input.home);
  for (const target of candidates) {
    try {
      const current = await readFile(target.path, "utf8");
      const currentDigest = sha256Digest(extractSkillBodyForDigest(current));
      if (currentDigest === hosted.digest) continue;
      await writeFileAtomic(target.path, nextBody);
      refreshed.push(target);
    } catch {
      continue;
    }
  }
  return refreshed;
}
async function writeFileAtomic(path, body) {
  const dir = dirname(path);
  const temp = join(
    dir,
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`
  );
  try {
    await writeFile(temp, body, "utf8");
    await rename(temp, path);
  } catch (error) {
    try {
      await unlink(temp);
    } catch {
    }
    throw error;
  }
}
function skillRefreshEntryPath() {
  return fileURLToPath(new URL("./skill-refresh.js", import.meta.url));
}
function scheduleDetachedSkillRefresh(input = {}) {
  const spawnFn = input.spawnImpl ?? spawn;
  const args = [skillRefreshEntryPath()];
  if (input.origin) {
    args.push("--origin", input.origin);
  }
  try {
    const child = spawnFn(process.execPath, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        KODY_SKIP_SKILL_REFRESH: "1"
      }
    });
    child.on?.("error", () => {
    });
    child.unref();
  } catch {
  }
}

export {
  hostedSkillName,
  hostedAgentSkillsIndexPath,
  bundledSkillPath,
  agentSkillsOriginFromMcpUrl,
  userSkillTargets,
  projectSkillTargets,
  sha256Digest,
  wrapHostedSkillBody,
  extractSkillBodyForDigest,
  hostedSkillFetchTimeoutMs,
  fetchHostedKodyCliSkill,
  installSkill,
  refreshInstalledSkills,
  writeFileAtomic,
  scheduleDetachedSkillRefresh
};
