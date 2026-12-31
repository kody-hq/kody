import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  cliConfigDir
} from "./chunk-XC3KBVEO.js";
import {
  cliName
} from "./chunk-G3ETQIRG.js";

// ../shared/src/base64.ts
var base64ChunkSize = 32768;
var utf8Encoder = new TextEncoder();
function bytesToBase64(bytes) {
  const nativeToBase64 = bytes.toBase64;
  if (typeof nativeToBase64 === "function") {
    return nativeToBase64.call(bytes);
  }
  if (bytes.byteLength === 0) return "";
  const parts = [];
  for (let offset = 0; offset < bytes.byteLength; offset += base64ChunkSize) {
    parts.push(
      String.fromCharCode.apply(
        null,
        bytes.subarray(
          offset,
          offset + base64ChunkSize
        )
      )
    );
  }
  return btoa(parts.join(""));
}
function base64ToBytes(value) {
  const nativeFromBase64 = Uint8Array.fromBase64;
  if (typeof nativeFromBase64 === "function") {
    return nativeFromBase64(value);
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
function bytesToBase64Url(bytes) {
  const nativeToBase64 = bytes.toBase64;
  if (typeof nativeToBase64 === "function") {
    return nativeToBase64.call(bytes, {
      alphabet: "base64url",
      omitPadding: true
    });
  }
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function base64UrlToBytes(value) {
  const nativeFromBase64 = Uint8Array.fromBase64;
  if (typeof nativeFromBase64 === "function") {
    if (!value.includes("+") && !value.includes("/")) {
      return nativeFromBase64(value, { alphabet: "base64url" });
    }
    const normalized2 = value.replaceAll("-", "+").replaceAll("_", "/");
    return nativeFromBase64(normalized2);
  }
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(
    normalized.length + (4 - normalized.length % 4) % 4,
    "="
  );
  return base64ToBytes(padded);
}

// ../shared/src/execution-context-protocol/envelope.ts
var ecpFrameSignaturePrefix = "kody-ecp/1\n";
var ecpKeySetSignaturePrefix = "kody-ecp-keys/1\n";
var ecpHttpSignaturePrefix = "kody-ecp-http/1\n";
var ecpContextKeyId = "ctx";
var ecpPingFrame = '{"t":"ping"}';
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
var base64UrlPattern = /^[A-Za-z0-9_-]+$/;
function normalizeEd25519PublicJwk(value) {
  if (!isRecord(value)) return null;
  if (value.kty !== "OKP" || value.crv !== "Ed25519") return null;
  if (typeof value.x !== "string" || !base64UrlPattern.test(value.x)) {
    return null;
  }
  if (base64UrlToBytes(value.x).byteLength !== 32) return null;
  return { kty: "OKP", crv: "Ed25519", x: value.x };
}
async function ed25519JwkThumbprint(jwk) {
  const canonical = `{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(canonical)
  );
  return bytesToBase64Url(new Uint8Array(digest));
}
async function importEd25519PublicKey(jwk) {
  return await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
    { name: "Ed25519" },
    false,
    ["verify"]
  );
}
async function importEd25519PrivateKey(jwk) {
  return await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d },
    { name: "Ed25519" },
    false,
    ["sign"]
  );
}
async function signDetached(input) {
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    input.privateKey,
    encoder.encode(input.prefix + input.message)
  );
  return bytesToBase64Url(new Uint8Array(signature));
}
async function verifyDetached(input) {
  if (!base64UrlPattern.test(input.signature)) return false;
  const signature = base64UrlToBytes(input.signature);
  if (signature.byteLength !== 64) return false;
  try {
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      input.publicKey,
      signature,
      encoder.encode(input.prefix + input.message)
    );
  } catch (error) {
    console.info("verify-detached-signature-verify", error);
    return false;
  }
}
function encodeEnvelopePayload(payload) {
  return bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
}
function decodeEnvelopePayload(p) {
  if (!base64UrlPattern.test(p)) return null;
  try {
    return JSON.parse(decoder.decode(base64UrlToBytes(p)));
  } catch {
    return null;
  }
}
function parseEnvelope(value) {
  if (!isRecord(value)) return null;
  const { p, s, k } = value;
  if (typeof p !== "string" || typeof s !== "string" || typeof k !== "string") {
    return null;
  }
  if (!p || !s || !k) return null;
  return { p, s, k };
}
async function signEnvelope(input) {
  const p = encodeEnvelopePayload(input.payload);
  const s = await signDetached({
    prefix: input.prefix,
    message: p,
    privateKey: input.privateKey
  });
  return { p, s, k: input.kid };
}
async function verifyEnvelope(input) {
  const ok = await verifyDetached({
    prefix: input.prefix,
    message: input.envelope.p,
    signature: input.envelope.s,
    publicKey: input.publicKey
  });
  if (!ok) return null;
  return decodeEnvelopePayload(input.envelope.p);
}

// ../shared/src/execution-context-protocol/replay.ts
var ecpFrameClockSkewMs = 6e4;
function checkNextSeq(lastSeen, received) {
  return Number.isSafeInteger(received) && received === lastSeen + 1 ? "ok" : "replay";
}
function checkFrameClock(ts, now) {
  return Number.isFinite(ts) && Math.abs(now - ts) <= ecpFrameClockSkewMs ? "ok" : "clock_skew";
}

// ../shared/src/execution-context-protocol/frames.ts
var ecpProtocolVersion = 1;
var ecpFrameFormatVersion = 1;
var ecpMaxFrameBytes = 6 * 1024 * 1024;
var ecpPingIntervalMs = 3e4;
var ecpPongTimeoutMs = 1e4;
var ecpLostAfterDeadlineMs = 3e4;
var ecpMaxConcurrentRunsCap = 8;
var ecpDefaultGrant = {
  fs: [],
  egress: { mode: "public" },
  runtime: { mode: "all" },
  limits: { timeoutMs: 9e4, memoryMb: 512, maxConcurrent: 2 },
  payload: {
    maxRequestBytes: 5 * 1024 * 1024,
    maxResultBytes: 100 * 1024,
    resultContentTypes: ["application/json", "text/plain"]
  },
  commands: { enabled: false }
};
var ecpGrantMaximums = {
  timeoutMs: 15 * 6e4,
  memoryMb: 8192,
  maxConcurrent: ecpMaxConcurrentRunsCap,
  maxRequestBytes: 5 * 1024 * 1024,
  maxResultBytes: 1024 * 1024
};
var publishBuilderVersion = 3;
var ecpBuildLogMaxLines = 1024;
var ecpBuildLogMaxChars = 256 * 1024;
var ecpBuildLogLineLimit = 16 * 1024;
var ecpHostOperatorOnlyFeature = "host-operator-only";
var ecpSandboxFeature = "sandbox-host-commands";
var ecpRunStartAckFeature = "run-start-ack";
var ecpCancelTimingFeature = "cancel-timing";
var ecpTypeScriptSourceFeature = "typescript-source";
var ecpPublishBuildFeature = "publish-build-server-plan";
var ecpAssetBuildFeature = "publish-build-assets-v1";
var ecpPackageRuntimeStoreFeature = "package-runtime-store";
var ecpHopAttributionMaxBytes = 8 * 1024;
var ecpHopRecordingChunkSize = 256;
var ecpStorageInventoryRegionPattern = /^[A-Za-z0-9_-]{1,32}$/;
var ecpHopOpMaxLength = 80;
var ecpHopOperationLimit = 20;
var ecpSlowHopLimit = 10;
function boundHopAttribution(hopOps, hopSlowest) {
  const attribution = { hopOps, hopSlowest };
  const encoder3 = new TextEncoder();
  while (encoder3.encode(JSON.stringify(attribution)).byteLength > ecpHopAttributionMaxBytes) {
    if (hopSlowest.length > 0) hopSlowest.pop();
    else hopOps.pop();
  }
  return attribution;
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseFramePayload(value) {
  if (!isRecord2(value)) return null;
  const { v, t, ec, sid, seq, ts, re, body } = value;
  if (typeof v !== "number" || typeof t !== "string" || !t) return null;
  if (typeof ec !== "string" || typeof sid !== "string") return null;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq)) return null;
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  if (re !== void 0 && (typeof re !== "number" || !Number.isSafeInteger(re)))
    return null;
  if (!isRecord2(body)) return null;
  return {
    v,
    t,
    ec,
    sid,
    seq,
    ts,
    ...re === void 0 ? {} : { re },
    body
  };
}
function classifyFrameText(text) {
  if (text.length > ecpMaxFrameBytes) {
    return { kind: "invalid", code: "frame_too_large" };
  }
  if (text === ecpPingFrame) return { kind: "ping" };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "invalid", code: "bad_signature" };
  }
  const envelope = parseEnvelope(parsed);
  if (!envelope) return { kind: "invalid", code: "bad_signature" };
  return { kind: "frame", envelope };
}
async function signFrame(input) {
  const envelope = await signEnvelope({
    prefix: ecpFrameSignaturePrefix,
    payload: input.payload,
    privateKey: input.privateKey,
    kid: input.kid
  });
  return JSON.stringify(envelope);
}
async function verifyFrame(input) {
  if (input.expect.kid !== void 0 && input.envelope.k !== input.expect.kid) {
    return { ok: false, code: "bad_signature" };
  }
  const decoded = await verifyEnvelope({
    prefix: ecpFrameSignaturePrefix,
    envelope: input.envelope,
    publicKey: input.publicKey
  });
  const frame = parseFramePayload(decoded);
  if (!frame || frame.v !== ecpFrameFormatVersion) {
    return { ok: false, code: "bad_signature" };
  }
  if (frame.ec !== input.expect.ec || frame.sid !== input.expect.sid) {
    return { ok: false, code: "bad_signature" };
  }
  if (checkNextSeq(input.expect.lastSeq, frame.seq) !== "ok") {
    return { ok: false, code: "replay" };
  }
  if (checkFrameClock(frame.ts, input.now) !== "ok") {
    return { ok: false, code: "clock_skew" };
  }
  return { ok: true, frame };
}

// ../shared/src/execution-context-protocol/http-signature.ts
var ecpSignatureHeader = "Kody-ECP-Signature";
var ecpRunHeader = "Kody-ECP-Run";
var ecpGatewayHopTimingHeader = "Kody-ECP-Gateway-Timing";
var capabilityProxyGatewayFetchPath = "/v1/capability-proxy/gateway-fetch";
var ecpHttpClockSkewMs = 6e4;
var encoder2 = new TextEncoder();
async function sha256Base64Url(body) {
  const bytes = typeof body === "string" ? encoder2.encode(body) : new Uint8Array(body);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToBase64Url(new Uint8Array(digest));
}
async function ecpHttpSignatureInput(input) {
  return [
    input.method.toUpperCase(),
    input.pathAndQuery,
    String(input.ts),
    input.nonce,
    await sha256Base64Url(input.body)
  ].join("\n");
}
function randomEcpNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}
function formatEcpSignatureHeader(signature) {
  return `ec=${signature.ec}, ts=${signature.ts}, n=${signature.n}, s=${signature.s}`;
}
async function signEcpHttpRequest(input) {
  const ts = input.now ?? Date.now();
  const n = input.nonce ?? randomEcpNonce();
  const message = await ecpHttpSignatureInput({ ...input, ts, nonce: n });
  const s = await signDetached({
    prefix: ecpHttpSignaturePrefix,
    message,
    privateKey: input.privateKey
  });
  return { ec: input.ec, ts, n, s };
}

// ../shared/src/execution-context-protocol/server-keys.ts
var ecpRootPublicKeys = [
  { kid: "root-1", x: "snJD_ruDIz9ejTdYyRuDT38rlmScNQyXSYpeUCxOBRQ" },
  { kid: "root-2", x: "8TMMLGTn67-wjqM4tU7hUcKtvEgENM2cE4DFjLdBz-w" }
];
var ecpTestRootPublicKey = {
  kid: "root-test-1",
  x: "6qRBa8n9QOpgMVvKw2Ck3hUGuaVAi0D-bNGjum0u5rk"
};
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parsePublishedKey(value) {
  if (!isRecord3(value)) return null;
  const { kid, x, notAfter } = value;
  if (typeof kid !== "string" || !kid) return null;
  if (typeof notAfter !== "number" || !Number.isFinite(notAfter)) return null;
  const jwk = normalizeEd25519PublicJwk({ kty: "OKP", crv: "Ed25519", x });
  if (!jwk) return null;
  return { kid, x: jwk.x, notAfter };
}
function parseKeySetPayload(value) {
  if (!isRecord3(value) || value.v !== 1) return null;
  if (!Array.isArray(value.keys) || typeof value.issuedAt !== "number") {
    return null;
  }
  const keys = [];
  for (const entry of value.keys) {
    const key = parsePublishedKey(entry);
    if (!key) return null;
    keys.push(key);
  }
  return { v: 1, keys, issuedAt: value.issuedAt };
}
async function verifyServerKeySet(input) {
  const envelope = parseEnvelope(input.document);
  if (!envelope) return null;
  const root = (input.roots ?? ecpRootPublicKeys).find(
    (candidate) => candidate.kid === envelope.k
  );
  if (!root) return null;
  const rootJwk = normalizeEd25519PublicJwk({
    kty: "OKP",
    crv: "Ed25519",
    x: root.x
  });
  if (!rootJwk) return null;
  const ok = await verifyDetached({
    prefix: ecpKeySetSignaturePrefix,
    message: envelope.p,
    signature: envelope.s,
    publicKey: await importEd25519PublicKey(rootJwk)
  });
  if (!ok) return null;
  return parseKeySetPayload(decodeEnvelopePayload(envelope.p));
}
function publishedKeyJwk(key) {
  return { kty: "OKP", crv: "Ed25519", x: key.x };
}

// src/cpu-budget-retry.ts
var orgCpuBudgetExceededErrorCode = "org_cpu_budget_exceeded";
var defaultCpuBudgetMaxTotalWaitMs = 3e4;
var fallbackInitialDelayMs = 1e3;
var fallbackMaxDelayMs = 1e4;
var jitterFraction = 0.25;
function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.max(1e3, Math.ceil(seconds * 1e3));
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(1e3, parsedDate - nowMs);
  }
  return null;
}
function computeCpuBudgetBackoffMs(input) {
  const baseMs = parseRetryAfterMs(input.retryAfterHeader, input.nowMs) ?? Math.min(fallbackMaxDelayMs, fallbackInitialDelayMs * 2 ** input.attempt);
  const rand = Math.min(1, Math.max(0, (input.random ?? Math.random)()));
  return baseMs + Math.round(baseMs * jitterFraction * rand);
}
function sleepWithAbort(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException("This operation was aborted", "AbortError")
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error ? signal.reason : new DOMException("This operation was aborted", "AbortError")
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
async function withCpuBudgetRetry(input) {
  const maxTotalWaitMs = input.options?.maxTotalWaitMs ?? defaultCpuBudgetMaxTotalWaitMs;
  const sleep = input.options?.sleep ?? sleepWithAbort;
  const random = input.options?.random ?? Math.random;
  const now = input.options?.now ?? Date.now;
  const signal = input.options?.signal;
  let totalWaitedMs = 0;
  let attempt = 0;
  for (; ; ) {
    const result = await input.execute();
    if (!input.isOrgCpuBudgetExceeded(result)) {
      return result;
    }
    const waitMs = computeCpuBudgetBackoffMs({
      retryAfterHeader: input.readRetryAfterHeader(result),
      attempt,
      random,
      nowMs: now()
    });
    if (totalWaitedMs + waitMs > maxTotalWaitMs) {
      return result;
    }
    await sleep(waitMs, signal);
    totalWaitedMs += waitMs;
    attempt += 1;
  }
}

// src/package-info.ts
import { createRequire } from "node:module";
var require2 = createRequire(import.meta.url);
function packageMetadata() {
  try {
    return require2("../package.json");
  } catch {
    return {};
  }
}
function readPackageBuiltAt() {
  const { kodyBuiltAt } = packageMetadata();
  return typeof kodyBuiltAt === "string" ? kodyBuiltAt : void 0;
}
function readPackageVersion() {
  const { version } = packageMetadata();
  return typeof version === "string" && version.trim() ? version.trim() : "0.0.0";
}

// src/client-telemetry.ts
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
function readInstallId(dir) {
  const path = join(dir, "client-install-id");
  try {
    mkdirSync(dir, { recursive: true, mode: 448 });
    writeFileSync(path, randomUUID(), { flag: "wx", mode: 384 });
  } catch {
  }
  try {
    const id = readFileSync(path, "utf8");
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id
    ))
      return id;
  } catch {
  }
}
function cliApiHeaders(env = process.env, configDir) {
  const version = readPackageVersion();
  const builtAt = readPackageBuiltAt();
  const installId = env.KODY_TELEMETRY === "0" || env.DO_NOT_TRACK === "1" ? void 0 : readInstallId(configDir ?? cliConfigDir());
  return {
    "user-agent": `${cliName}/${version}`,
    "x-kody-client": "cli",
    "x-kody-client-version": version,
    "x-kody-client-platform": `${process.platform}/${process.arch}/node${process.versions.node.split(".")[0]}`,
    ...builtAt ? { "x-kody-client-built-at": builtAt } : {},
    ...installId ? { "x-kody-client-install-id": installId } : {}
  };
}

export {
  ecpContextKeyId,
  ecpPingFrame,
  ed25519JwkThumbprint,
  importEd25519PublicKey,
  importEd25519PrivateKey,
  decodeEnvelopePayload,
  ecpProtocolVersion,
  ecpPingIntervalMs,
  ecpPongTimeoutMs,
  ecpLostAfterDeadlineMs,
  ecpMaxConcurrentRunsCap,
  ecpDefaultGrant,
  publishBuilderVersion,
  ecpBuildLogMaxLines,
  ecpBuildLogMaxChars,
  ecpBuildLogLineLimit,
  ecpHostOperatorOnlyFeature,
  ecpSandboxFeature,
  ecpRunStartAckFeature,
  ecpCancelTimingFeature,
  ecpTypeScriptSourceFeature,
  ecpPublishBuildFeature,
  ecpAssetBuildFeature,
  ecpPackageRuntimeStoreFeature,
  ecpHopRecordingChunkSize,
  ecpStorageInventoryRegionPattern,
  ecpHopOpMaxLength,
  ecpHopOperationLimit,
  ecpSlowHopLimit,
  boundHopAttribution,
  classifyFrameText,
  signFrame,
  verifyFrame,
  ecpSignatureHeader,
  ecpRunHeader,
  ecpGatewayHopTimingHeader,
  capabilityProxyGatewayFetchPath,
  ecpHttpClockSkewMs,
  formatEcpSignatureHeader,
  signEcpHttpRequest,
  ecpRootPublicKeys,
  ecpTestRootPublicKey,
  verifyServerKeySet,
  publishedKeyJwk,
  orgCpuBudgetExceededErrorCode,
  parseRetryAfterMs,
  withCpuBudgetRetry,
  readPackageVersion,
  cliApiHeaders
};
