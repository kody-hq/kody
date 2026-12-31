import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  localBuildOutput
} from "./chunk-2Q6YQYWO.js";
import {
  executionContextPublishDocsUrl
} from "./chunk-44Y4OIGC.js";
import {
  discoverAssets,
  uploadAssets
} from "./chunk-ZRILB4Y5.js";
import {
  PublishBuilderNotFoundError,
  publishBuildUploadUrl,
  pushHeadForPublish,
  runLocalPublishBuild
} from "./chunk-S65IDIQT.js";
import "./chunk-HK4AN7IP.js";
import "./chunk-KLWZNGUQ.js";
import "./chunk-LQLEFN7F.js";
import "./chunk-JCF2MU6I.js";
import "./chunk-4AIY5PXU.js";
import "./chunk-7PQPGAFX.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/publish-offload.ts
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
var publishLargePackagesDocsUrl = "https://kody.codes/docs/publish-large-packages";
var publishPushRemoteTtlSeconds = 900;
var publishBuilderRetryDelaysMs = [1e3, 2e3, 4e3];
function packageRef(target) {
  return Object.fromEntries(
    ["package_id", "name", "kody_id"].flatMap(
      (key) => target[key] === void 0 ? [] : [[key, target[key]]]
    )
  );
}
function isResourceLimitRefusal(result) {
  const text = JSON.stringify(result ?? null);
  if (/clone limit|cloning the package repo|source snapshot|staging the package files|source check|check upload|reading the package source tree|the package checks \(credential|the lint check|source limits/i.test(
    text
  ))
    return false;
  return text.includes(publishLargePackagesDocsUrl) || text.includes(executionContextPublishDocsUrl);
}
function offloadCommandsText(ref) {
  return [
    "This package is near Kody cloud's build CPU or memory limit. Build it outside Kody cloud instead:",
    `  kody package publish ${ref} --build local          # on this machine (clean checkout; pushes HEAD first)`,
    `  kody package publish ${ref} --context <name>       # on an execution context you operate`,
    `Docs: ${executionContextPublishDocsUrl}`,
    `More: ${publishLargePackagesDocsUrl}`
  ].join("\n");
}
async function askBuildHere(writeErr) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    writeErr("Kody cloud ran out of room building this package.\n");
    const answer = await rl.question("Build it here now and publish? [y/N] ");
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
async function buildThenPublish(input) {
  const log = (line) => input.writeErr(`${line}
`);
  const pushed = input.pushedCommit ? { head: input.pushedCommit } : input.origin === "cli" ? await pushHeadForPublish(
    input.cwd,
    async () => await input.call("packageGetGitRemote", {
      ...packageRef(input.target),
      scope: "write",
      ttl_seconds: publishPushRemoteTtlSeconds
    }),
    log
  ) : null;
  const { assets_build_id: _assetTicket, ...buildTarget } = input.target;
  const createBuild = async () => await input.call("packagePublishBuildCreate", {
    ...buildTarget,
    origin: input.origin,
    ...pushed ? { expected_commit: pushed.head } : {}
  });
  let created = await createBuild();
  if (pushed) {
    for (let retry = 0; ; retry++) {
      if (created.commit !== pushed.head) {
        throw new Error(
          `Kody sees ${String(created.commit).slice(0, 12)} for this package, not your HEAD ${pushed.head.slice(0, 12)}. Nothing was built or uploaded. Push HEAD to the package's Kody remote and try again.`
        );
      }
      if (!created.upload_ticket) {
        throw new Error("Kody did not return an upload ticket for this build.");
      }
      const uploadUrl = publishBuildUploadUrl(input.apiUrl, created.upload_path);
      const output = created.stream_output ? localBuildOutput(input.fetchFn ?? fetch, {
        uploadUrl,
        ticket: created.upload_ticket
      }) : void 0;
      try {
        const built = await runLocalPublishBuild({
          dir: input.cwd,
          apiUrl: input.apiUrl,
          ticket: {
            buildId: created.build_id,
            packageId: created.package_id,
            commit: created.commit,
            ...created.builder_digest === void 0 ? {} : { builderDigest: created.builder_digest },
            ...created.source_root ? { sourceRoot: created.source_root } : {},
            ...created.manifest_path ? { manifestPath: created.manifest_path } : {},
            userId: "",
            uploadUrl,
            ticket: created.upload_ticket
          },
          log: (line) => {
            log(line);
            output?.line(line);
          },
          ...output ? { onOutput: output.line, flushOutput: () => output.finish() } : {},
          ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
          ...input.loadBuilder ? { loadBuilder: input.loadBuilder } : {}
        });
        input.writeErr(
          `Built ${built.targets} targets locally in ${built.buildMs} ms (${built.uploadedChunks} chunks uploaded, ${built.reusedChunks} reused).
`
        );
        break;
      } catch (error) {
        await output?.finish(true);
        if (!(error instanceof PublishBuilderNotFoundError)) throw error;
        const waitMs = publishBuilderRetryDelaysMs[retry];
        if (waitMs === void 0) {
          throw new Error(
            "The advertised publish builder is still unavailable (HTTP 404) after retrying with fresh tickets. Kody may be deploying. Wait briefly and run publish again.",
            { cause: error }
          );
        }
        log(
          "The advertised publish builder is unavailable (HTTP 404). Retrying with a fresh ticket."
        );
        await delay(waitMs);
        created = await createBuild();
      }
    }
  } else {
    input.writeErr(
      `Built on execution context ${created.context_name ?? ""}.
`
    );
  }
  const { context: _context, ...publishTarget } = input.target;
  return await input.call("packagePublishExternalPush", {
    ...publishTarget,
    publish_build_id: created.build_id
  });
}
async function runPublishWithBuild(input) {
  if (input.build !== null && input.build !== "local" && input.build !== "context") {
    throw new Error("--build must be local or context.");
  }
  const context = input.context?.trim() || null;
  if (context && input.build === "local") {
    throw new Error(
      "--context names an execution context, so it cannot be combined with --build local."
    );
  }
  const assets = input.target.assets_manifest_digest ? null : await discoverAssets(input.cwd);
  if (assets) {
    if (input.build === "local")
      await pushHeadForPublish(
        input.cwd,
        async () => await input.call("packageGetGitRemote", {
          ...packageRef(input.target),
          scope: "write",
          ttl_seconds: publishPushRemoteTtlSeconds
        }),
        input.writeErr
      );
    const created = await input.call("packagePublishBuildCreate", {
      ...packageRef(input.target),
      origin: "cli",
      assets_only: true,
      expected_commit: assets.commit
    });
    const result2 = await uploadAssets(
      assets,
      input.apiUrl,
      created,
      input.fetchFn
    );
    input.writeErr(
      `Assets: ${result2.uploaded} objects uploaded, ${assets.total} bytes in release, digest ${result2.digest}
`
    );
    input = {
      ...input,
      target: { ...input.target, assets_build_id: created.build_id }
    };
  }
  if (input.build) {
    return await buildThenPublish({
      pushedCommit: input.build === "local" ? assets?.commit : void 0,
      ...input,
      target: context && input.build === "context" ? { ...input.target, context } : input.target,
      origin: input.build === "local" ? "cli" : "context"
    });
  }
  if (context) {
    return await input.call("packagePublishExternalPush", {
      ...input.target,
      context
    });
  }
  const ref = String(input.target.package_id ?? input.target.kody_id ?? "");
  const offerOffload = async () => {
    if (input.interactive && await askBuildHere(input.writeErr)) {
      return { built: await buildThenPublish({ ...input, origin: "cli" }) };
    }
    input.writeErr(`${offloadCommandsText(ref)}
`);
    return null;
  };
  let result;
  try {
    result = await input.call("packagePublishExternalPush", input.target);
  } catch (error) {
    if (!isResourceLimitRefusal(error instanceof Error ? error.message : error)) {
      throw error;
    }
    const offloaded2 = await offerOffload();
    if (offloaded2) return offloaded2.built;
    throw error;
  }
  if (!isResourceLimitRefusal(result)) return result;
  const offloaded = await offerOffload();
  return offloaded ? offloaded.built : result;
}
export {
  isResourceLimitRefusal,
  offloadCommandsText,
  publishLargePackagesDocsUrl,
  runPublishWithBuild
};
