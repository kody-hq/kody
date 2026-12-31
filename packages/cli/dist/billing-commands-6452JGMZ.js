import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import "./chunk-XNDQ27F5.js";

// src/billing-commands.ts
var billingCheckoutLinkUsage = "Usage: kody billing checkout-link [--org <slug>] [--interval month|year] [--promo-code <code>] [--json]";
var billingManageLinkUsage = "Usage: kody billing manage-link [--org <slug>] [--json]";
var capsUsage = "kody billing caps [--org <slug>] [--json]";
var setCapUsage = "kody billing set-cap <target> <cents|clear> <version> [--org <slug>] [--json]";
var billingUsage = `${billingCheckoutLinkUsage}
       ${billingManageLinkUsage.slice("Usage: ".length)}
       ${capsUsage}
       ${setCapUsage}`;
function parseBillingCaps(command, args) {
  if (command === "caps") {
    if (args.length) throw new Error(`Usage: ${capsUsage}`);
    return null;
  }
  const [target, amount, version] = args;
  const integer = (text) => text !== void 0 && /^\d+$/.test(text) && Number.isSafeInteger(Number(text));
  if (args.length !== 3 || !target || !/^(?:default|automation|adhoc|(?:package|person):\S+)$/.test(target) || !integer(version) || amount !== "clear" && !integer(amount))
    throw new Error(
      `Usage: ${setCapUsage}. Get target and version from kody billing caps --json.`
    );
  return {
    target,
    version: Number(version),
    cents: amount === "clear" ? null : Number(amount)
  };
}
async function runBillingCaps(input) {
  const result = input.edit ? await input.call("creditCapSet", input.edit) : await input.call("creditCapsGet", {});
  const exitCode = "caps" in result && !result.caps ? 1 : 0;
  if (input.json)
    return { output: `${JSON.stringify(result, null, 2)}
`, exitCode };
  if (!("caps" in result))
    return {
      output: `Credit cap saved. Version ${result.version}.
`,
      exitCode
    };
  if (!result.caps)
    return {
      output: "Credit caps are unavailable for this workspace.\n",
      exitCode
    };
  const { month, version, rows, resetsAt } = result.caps;
  const lines = [`Monthly credit caps: ${month} UTC. Reset: ${resetsAt}.`];
  if (version !== null)
    lines.push(`Version ${version}. Use --json for edit targets.`);
  for (const row of rows) {
    const label = row.label.replaceAll(new RegExp("\\p{Cc}", "gu"), " ");
    const spent = row.spentNanos === null ? "" : `$${(row.spentNanos / 1e9).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 9 })} spent, `;
    const cap = row.cents === null ? "No cap" : `$${(row.cents / 100).toFixed(2)} cap`;
    lines.push(
      `${row.target.startsWith("package:") ? "Package: " : row.target.startsWith("person:") ? "Person: " : ""}${label}: ${spent}${cap}${row.inherited ? " (default)" : ""}${row.reached ? " (reached)" : ""}`
    );
  }
  lines.push(
    "The first month shows usage since rollout.",
    "Caps stop new work once recorded usage reaches the limit. Work already running or reported late can push usage over the cap."
  );
  return { output: `${lines.join("\n")}
`, exitCode };
}
function parseBillingCheckoutLinkCommand(input) {
  if (input.positionals.length > 0) throw new Error(billingCheckoutLinkUsage);
  const interval = input.values.interval;
  const promoCode = input.values["promo-code"];
  if (interval !== void 0 && interval !== "month" && interval !== "year") {
    throw new Error(
      `--interval takes month or year (got "${String(interval)}"). Pass a promo code with --promo-code.`
    );
  }
  if (promoCode !== void 0 && (typeof promoCode !== "string" || !promoCode)) {
    throw new Error("--promo-code takes a code.");
  }
  return {
    ...interval ? { interval } : {},
    ...promoCode ? { promoCode } : {}
  };
}
async function runBillingCheckoutLink(input) {
  const result = await input.call("billingCheckoutLink", {
    plan: "pro",
    ...input.interval ? { interval: input.interval } : {},
    ...input.promoCode ? { promoCode: input.promoCode } : {}
  });
  const exitCode = result.ok ? 0 : 1;
  if (input.json) {
    return { output: `${JSON.stringify(result, null, 2)}
`, exitCode };
  }
  return {
    output: result.ok ? `${result.url}

${result.message}
` : `${result.reason}
`,
    exitCode
  };
}
async function runBillingManageLink(input) {
  const result = await input.call("billingManageLink", {});
  const exitCode = result.ok ? 0 : 1;
  if (input.json) {
    return { output: `${JSON.stringify(result, null, 2)}
`, exitCode };
  }
  return {
    output: result.ok ? `${result.url}

${result.message}
` : `${result.reason}
`,
    exitCode
  };
}
export {
  billingManageLinkUsage,
  billingUsage,
  parseBillingCaps,
  parseBillingCheckoutLinkCommand,
  runBillingCaps,
  runBillingCheckoutLink,
  runBillingManageLink
};
