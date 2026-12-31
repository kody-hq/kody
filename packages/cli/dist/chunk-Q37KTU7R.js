import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  devCallPath,
  findRunningDevServer
} from "./chunk-DWNQLNSV.js";
import {
  StructuredCliError
} from "./chunk-KHZYP6U4.js";

// src/dev/dev-port.ts
import { createHash } from "node:crypto";
import { createServer } from "node:http";
var devPortRange = { min: 4100, max: 4999 };
var fallbackAttempts = 20;
function defaultDevPort(kodyId) {
  const span = devPortRange.max - devPortRange.min + 1;
  const hash = createHash("sha256").update(kodyId).digest();
  return devPortRange.min + hash.readUInt32BE(0) % span;
}
function parseDevPort(raw) {
  const port = /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port > 65535) {
    throw new StructuredCliError({
      code: "invalid_port",
      message: `--port must be an integer from 0 to 65535 (got "${raw}").`,
      fix: "Pass --port 0 for any free port, or omit --port to use this package\u2019s stable default."
    });
  }
  return port;
}
async function listenDevServer(server, input) {
  const attempts = input.explicit || input.port === 0 ? 1 : fallbackAttempts;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = input.port === 0 ? 0 : wrapPort(input.port + attempt);
    try {
      await listenOnce(server, input.host, port);
      return server.address().port;
    } catch (error) {
      if (isAddressUnavailable(error)) throw hostUnavailableError(input.host);
      if (input.explicit) {
        if (isAddressInUse(error)) throw portInUseError(input.host, port);
        throw error;
      }
      if (!isAddressInUse(error) && !isPortReserved(error)) throw error;
    }
  }
  throw new StructuredCliError({
    code: "dev_port_in_use",
    message: `Ports ${input.port}\u2013${wrapPort(input.port + attempts - 1)} on ${input.host} are all in use.`,
    fix: "Stop old `kody dev` processes, or pass --port 0 for any free port."
  });
}
async function reserveDevPort(input) {
  const probe = createServer();
  const port = await listenDevServer(probe, input);
  await new Promise((resolve) => probe.close(() => resolve()));
  return port;
}
function portInUseError(host, port) {
  return new StructuredCliError({
    code: "dev_port_in_use",
    message: `Port ${port} on ${host} is already in use.`,
    fix: `Find the owner with \`lsof -nP -iTCP:${port} -sTCP:LISTEN\` and stop it, pass another --port, or omit --port to use this package\u2019s default (it moves to the next free port automatically).`
  });
}
function hostUnavailableError(host) {
  return new StructuredCliError({
    code: "dev_host_unavailable",
    message: `Cannot listen on ${host}: it is not an address of this machine.`,
    fix: "Pass one of this machine\u2019s IP addresses, or --host 0.0.0.0 to listen on all of them."
  });
}
function isAddressUnavailable(error) {
  return error?.code === "EADDRNOTAVAIL";
}
function wrapPort(port) {
  return port > 65535 ? devPortRange.min + (port - 65536) : port;
}
function listenOnce(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}
function isAddressInUse(error) {
  return error?.code === "EADDRINUSE";
}
function isPortReserved(error) {
  return error?.code === "EACCES";
}

// src/dev/local-kody-session.ts
async function callLocalDevOperation(upstream, operation, args) {
  const packageId = upstream.packageId();
  if (!packageId || operation === "jobList" || operation === "jobRunNow")
    return upstream.call(operation, args);
  if (operation === "webhookSyntheticDispatch") {
    return upstream.call(operation, { ...args, packageId });
  }
  return upstream.call(operation, { ...args, package_id: packageId });
}
var devCallUnavailable = /* @__PURE__ */ Symbol("devCallUnavailable");
async function resolveLocalKodySession(input) {
  const running = await findRunningDevServer({
    root: input.manifest.root,
    target: "mock"
  });
  if (running) {
    const { registration } = running;
    const call = async (operation, args) => {
      const response = await fetch(
        new URL(`${registration.basePath}${devCallPath}`, registration.origin),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ operation, input: args })
        }
      );
      const body = await response.json().catch(() => null);
      if (response.status === 404) return devCallUnavailable;
      if (!response.ok) {
        throw new StructuredCliError({
          code: "dev_local_call_failed",
          message: body?.error ?? `Local Kody ${operation} failed (HTTP ${response.status}).`,
          target: "mock"
        });
      }
      return body?.result;
    };
    return {
      kind: "attached",
      api: registration.localKody,
      call,
      sync: async () => {
        if (await call("sync", {}) === devCallUnavailable) {
          throw new Error("Restart kody dev to enable local package execution.");
        }
      },
      ranOn: `running kody dev (pid ${registration.pid})`,
      close: async () => {
      }
    };
  }
  if (input.requireRunningServer || process.env.KODY_DEV_STUB_RUNTIME === "1")
    return null;
  input.onStatus?.(
    "Starting one-shot local Kody with the package dev-state store."
  );
  const local = await import("./local-kody-J64PMWHA.js");
  const kody = await local.startLocalKody({
    manifest: input.manifest,
    waitForJobCompletion: input.waitForJobCompletion,
    packageAppPort: defaultDevPort(input.manifest.kodyId),
    passthroughHosts: input.passthroughHosts,
    allowPrivateNetwork: input.allowPrivateNetwork,
    onStatus: input.onStatus
  });
  try {
    const upstream = local.createLocalKodyUpstream({
      kody,
      manifest: input.manifest,
      onWarning: input.onStatus
    });
    await upstream.sync();
    return {
      kind: "one-shot",
      api: { origin: kody.origin, apiToken: kody.apiToken },
      call: async (operation, args) => {
        return callLocalDevOperation(upstream, operation, args);
      },
      sync: upstream.sync,
      ranOn: "a one-shot local Kody",
      close: kody.close
    };
  } catch (error) {
    await kody.close();
    throw error;
  }
}

export {
  defaultDevPort,
  parseDevPort,
  listenDevServer,
  reserveDevPort,
  callLocalDevOperation,
  devCallUnavailable,
  resolveLocalKodySession
};
