import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  localBuildOutput
} from "./chunk-2Q6YQYWO.js";
import {
  checkBuildRequest,
  publishBuildUploadUrl,
  runLocalPublishBuild
} from "./chunk-S65IDIQT.js";
import "./chunk-HK4AN7IP.js";
import "./chunk-KLWZNGUQ.js";
import "./chunk-LQLEFN7F.js";
import "./chunk-JCF2MU6I.js";
import "./chunk-4AIY5PXU.js";
import {
  assertTokenSafeApiUrl
} from "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import {
  publishBuilderVersion
} from "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/provider-upload.ts
async function uploadProviderBuild(input) {
  assertTokenSafeApiUrl(input.apiUrl);
  const {
    commit,
    buildId,
    ticket,
    packageId,
    assetDirectory,
    builderVersion,
    expiresAt
  } = input.job;
  if (typeof commit !== "string" || !/^[a-f0-9]{40}$/.test(commit) || typeof buildId !== "string" || !/^pb_[a-f0-9]{24}$/.test(buildId) || typeof ticket !== "string" || !ticket.startsWith("kpb_") || typeof packageId !== "string" || !packageId || assetDirectory !== null && (typeof assetDirectory !== "string" || !assetDirectory) || assetDirectory === null && !input.job.buildRequest || builderVersion !== publishBuilderVersion || typeof expiresAt !== "string" || !(Date.parse(expiresAt) > Date.now()))
    throw new Error("Expected a current Kody build request on stdin.");
  if (input.job.buildRequest !== void 0)
    checkBuildRequest(input.job.buildRequest, {
      packageId,
      commit,
      assetDirectory
    });
  const uploadUrl = publishBuildUploadUrl(
    input.apiUrl,
    "/v1/publish-builds/" + buildId
  );
  const output = input.job.streamOutput === true ? localBuildOutput(input.fetchFn ?? fetch, { ticket, uploadUrl }) : void 0;
  try {
    return await runLocalPublishBuild({
      ...output ? {
        log: output.line,
        onOutput: output.line,
        flushOutput: () => output.finish()
      } : {},
      dir: input.dir,
      apiUrl: input.apiUrl,
      ...assetDirectory ? { prebuiltDirectory: assetDirectory } : {},
      ...input.job.buildRequest ? { buildRequest: input.job.buildRequest } : {},
      ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
      ticket: {
        ...typeof input.job.builderDigest === "string" ? { builderDigest: input.job.builderDigest } : {},
        commit,
        buildId,
        packageId,
        userId: "",
        ticket,
        uploadUrl
      }
    });
  } catch (error) {
    await output?.finish(true);
    throw error;
  }
}
export {
  uploadProviderBuild
};
