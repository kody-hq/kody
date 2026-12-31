import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";

// src/dev/dev-host.ts
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
var defaultDevHost = "127.0.0.1";
function parseDevHost(raw) {
  const trimmed = raw.trim();
  const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const lower = unbracketed.toLowerCase();
  if (lower === "localhost") return "localhost";
  const family = isIP(lower);
  if (family === 4) return lower;
  if (family === 6 && !lower.includes("%")) return lower;
  throw new StructuredCliError({
    code: "invalid_host",
    message: `--host must be an IP address to listen on, like 127.0.0.1, 0.0.0.0, ::, or a LAN IP such as 192.168.1.20 (got "${raw}").`,
    fix: "Pass --host 0.0.0.0 to reach kody dev from other devices on your network, or omit --host to stay on 127.0.0.1."
  });
}
function isLoopbackDevHost(host) {
  const value = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (value === "localhost" || value === "::1") return true;
  const v4 = value.startsWith("::ffff:") ? value.slice(7) : value;
  return isIP(v4) === 4 && v4.startsWith("127.");
}
function isWildcardDevHost(host) {
  return host === "0.0.0.0" || host === "::";
}
function formatUrlHost(host) {
  return isIP(host) === 6 ? `[${host}]` : host;
}
function devLanAddresses(bindHost, interfaces = networkInterfaces()) {
  if (isLoopbackDevHost(bindHost)) return [];
  if (!isWildcardDevHost(bindHost)) return [bindHost];
  const includeV6 = bindHost === "::";
  const addresses = /* @__PURE__ */ new Set();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      const address = entry.address.toLowerCase();
      if (entry.family === "IPv4") {
        addresses.add(address);
      } else if (includeV6 && !address.startsWith("fe80:")) {
        addresses.add(address);
      }
    }
  }
  return [...addresses].sort((a, b) => lanRank(a) - lanRank(b));
}
function lanRank(address) {
  if (address.startsWith("192.168.")) return 0;
  if (address.startsWith("10.")) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  if (isIP(address) === 4) return 3;
  return 4;
}
function planDevListen(input) {
  const { bindHost, port } = input;
  const readInterfaces = input.interfaces ?? networkInterfaces;
  const origin = (host) => `http://${formatUrlHost(host)}:${port}`;
  const appHosts = input.appOrigin ? [new URL(input.appOrigin).host] : [];
  if (isLoopbackDevHost(bindHost)) {
    const url = origin(bindHost);
    const appOrigin = ["127.0.0.1", "::1", "localhost"].includes(bindHost) ? input.appOrigin : null;
    return {
      hostedUrl: appOrigin ?? url,
      localUrl: url,
      // The app origin is not a loopback name, so the loopback addresses
      // it resolves to are listed here.
      extraAllowedHosts: () => appOrigin ? [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`] : [],
      networkUrls: []
    };
  }
  if (!isWildcardDevHost(bindHost)) {
    const url = origin(bindHost);
    return {
      hostedUrl: url,
      localUrl: url,
      extraAllowedHosts: () => [],
      networkUrls: [url]
    };
  }
  const localUrl = origin(bindHost === "::" ? "::1" : "127.0.0.1");
  const lan = devLanAddresses(bindHost, readInterfaces());
  return {
    hostedUrl: lan[0] ? origin(lan[0]) : localUrl,
    localUrl,
    // Re-read per request: Wi-Fi changes and DHCP renewals move addresses.
    extraAllowedHosts: () => [
      ...appHosts,
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
      ...devLanAddresses(bindHost, readInterfaces()).map(
        (address) => `${formatUrlHost(address)}:${port}`
      )
    ],
    networkUrls: lan.map(origin)
  };
}
function assertDevHostAllowed(input) {
  if (isLoopbackDevHost(input.bindHost)) return;
  if (input.target !== "prod" || input.exposeProd) return;
  throw new StructuredCliError({
    code: "dev_host_prod_refused",
    target: input.target,
    message: `Refusing --host ${input.bindHost} with --target prod: anyone on the network who can reach this port could use the app with your real Kody credentials.`,
    fix: "Use the default --target mock (fake credentials, scratch storage) for device testing. If you really need prod data on the network, add --expose-prod."
  });
}
function devHostExposureWarning(input) {
  if (isLoopbackDevHost(input.bindHost)) return null;
  const credentials = input.target === "prod" ? "With --target prod it acts with your real Kody credentials, storage, and secrets." : "It runs on --target mock (fake credentials, scratch storage); with --target prod it would act with your real Kody credentials.";
  return `warning: kody dev is listening on ${input.bindHost}, so it is exposed to every device on your network. Anyone who can reach this port can use the app. ${credentials} Use --host only on networks you trust, and stop kody dev when you are done.
`;
}

export {
  defaultDevHost,
  parseDevHost,
  isLoopbackDevHost,
  devLanAddresses,
  planDevListen,
  assertDevHostAllowed,
  devHostExposureWarning
};
