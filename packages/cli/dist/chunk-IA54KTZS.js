import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/org-slug.ts
var orgEnvVar = "KODY_ORG";
function orgSlugFromFlag(value) {
  const slug = value.trim().toLowerCase();
  if (!slug) {
    throw new Error(
      "`--org` requires an organization slug. Example: `kody login --org acme`."
    );
  }
  return slug;
}

export {
  orgEnvVar,
  orgSlugFromFlag
};
