import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  orgSlugFromFlag
} from "./chunk-IA54KTZS.js";
import {
  setActiveOrg
} from "./chunk-XC3KBVEO.js";
import {
  defaultMcpUrl
} from "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/org.ts
import { createInterface } from "node:readline";
function formatOrgListHuman(orgs) {
  if (orgs.length === 0) {
    return "Not logged in. Run `kody login`.\n";
  }
  const lines = [];
  for (const org of orgs) {
    const mark = org.active ? "*" : " ";
    const pending = org.pending ? "  (slug pending)" : "";
    lines.push(`${mark} ${org.slug}${org.active ? "  (active)" : ""}${pending}`);
  }
  return `${lines.join("\n")}
`;
}
function formatOrgListJson(orgs) {
  return `${JSON.stringify(
    {
      orgs: orgs.map((org) => ({
        slug: org.pending ? null : org.slug,
        active: org.active,
        ...org.pending ? { pending: true } : {}
      }))
    },
    null,
    2
  )}
`;
}
async function chooseOrgInteractively(input) {
  const isTTY = input.isTTY ?? Boolean(process.stdin.isTTY);
  if (!isTTY) {
    throw new Error(
      "`kody org use` without a slug requires a TTY. Pass an org slug: `kody org use <slug>`."
    );
  }
  const usable = input.orgs.filter((org) => !org.pending);
  if (usable.length === 0) {
    throw new Error(
      "No named org logins yet. Run `kody login`, or an authenticated command to finish migrating a legacy session."
    );
  }
  const stdout = input.stdout ?? process.stdout;
  stdout.write("Select an organization:\n");
  usable.forEach((org, index) => {
    const active = org.active ? " (active)" : "";
    stdout.write(`  ${index + 1}) ${org.slug}${active}
`);
  });
  const rl = createInterface({
    input: input.stdin ?? process.stdin,
    output: stdout,
    terminal: true
  });
  try {
    const answer = await new Promise((resolve) => {
      rl.question("Number (or slug): ", (line) => resolve(line.trim()));
    });
    if (!answer) {
      throw new Error("No organization selected.");
    }
    const asNumber = Number(answer);
    if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= usable.length) {
      return usable[asNumber - 1].slug;
    }
    return orgSlugFromFlag(answer);
  } finally {
    rl.close();
  }
}
function useOrg(slug, mcpUrl = defaultMcpUrl, backend, resolution, options) {
  return setActiveOrg(
    mcpUrl,
    orgSlugFromFlag(slug),
    backend,
    resolution,
    options
  );
}
export {
  chooseOrgInteractively,
  formatOrgListHuman,
  formatOrgListJson,
  useOrg
};
