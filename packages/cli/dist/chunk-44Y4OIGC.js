import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/publish-limit-advice.ts
var executionContextPublishDocsUrl = "https://kody.codes/docs/execution-contexts#try-publishing-from-a-context";
var publishOutsideCloudAdvice = `This package is near Kody cloud's build CPU or memory limit. Build it on your machine with \`npx -y @kodycodes/cli@latest package publish <package> --build local\`, or on an execution context with \`--context <name>\`. Kody serves that build as is and does not build it again, so these limits do not apply to it. Guide: ${executionContextPublishDocsUrl}. \`kody dev check --build local\` validates that local-build publish path (local build plus Kody online checks, skipping the cloud rebuild) before you publish.`;

export {
  executionContextPublishDocsUrl,
  publishOutsideCloudAdvice
};
