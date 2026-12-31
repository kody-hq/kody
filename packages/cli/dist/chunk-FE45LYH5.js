import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  egressBlockedHeader,
  egressGateModuleName,
  lanNetworkServiceName
} from "./chunk-RNNGFGYN.js";
import {
  appendEdgeRateLimitHeaders,
  assertTokenSafeApiUrl,
  capabilityProxyUrl
} from "./chunk-5ITO4A65.js";
import {
  capabilityProxyForbiddenMessage,
  currentStoredTokenLifetimeAlias,
  featureDisabledMessage,
  insufficientScopeMessage,
  isScopedApiToken,
  profileDenialMessage,
  readInsufficientScopeDetails,
  rejectedApiTokenMessage,
  rejectedOauthBearerMessage
} from "./chunk-BVPGVMHT.js";
import {
  cliApiHeaders
} from "./chunk-JKEQPHZU.js";
import {
  parseJson,
  rateLimitOf,
  readRateLimit
} from "./chunk-KAHVE5CQ.js";
import {
  userCacheDir
} from "./chunk-YONLTW2W.js";
import {
  formatUnreachableApiMessage,
  requestSentStatus
} from "./chunk-XGSAJ47H.js";

// ../shared/src/hex.ts
function toHex(bytes) {
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("");
}

// ../shared/src/sha256.ts
async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    typeof value === "string" ? new TextEncoder().encode(value) : value
  );
  return new Uint8Array(digest);
}
async function sha256Hex(value) {
  return toHex(await sha256Bytes(value));
}

// ../shared/src/wasm-binary.ts
var WasmBinaryError = class extends Error {
  name = "WasmBinaryError";
};
var externalKinds = [
  "function",
  "table",
  "memory",
  "global",
  "tag"
];
var importSectionId = 2;
var memorySectionId = 5;
var exportSectionId = 7;
function hasWasmBinaryHeader(bytes) {
  return bytes.length >= 8 && bytes[0] === 0 && bytes[1] === 97 && bytes[2] === 115 && bytes[3] === 109 && bytes[4] === 1 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0;
}
function readWasmBinaryInfo(bytes) {
  if (!hasWasmBinaryHeader(bytes)) {
    throw new WasmBinaryError(
      'Not a WebAssembly binary: it must start with "\\0asm" and version 1.'
    );
  }
  const reader = new ByteReader(bytes, 8);
  const info = { imports: [], exports: [], sharedMemory: false };
  while (!reader.done()) {
    const id = reader.byte();
    const size = reader.u32();
    const end = reader.offset + size;
    if (end > bytes.length) {
      throw new WasmBinaryError(`WebAssembly section ${id} runs past the end.`);
    }
    const section = new ByteReader(bytes.subarray(0, end), reader.offset);
    if (id === importSectionId) readImports(section, info);
    else if (id === memorySectionId) {
      for (let count = section.u32(); count > 0; count--) {
        if (readLimits(section).shared) info.sharedMemory = true;
      }
    } else if (id === exportSectionId) {
      for (let count = section.u32(); count > 0; count--) {
        const name = section.name();
        const kind = externalKind(section.byte());
        section.u32();
        info.exports.push({ name, kind });
      }
    }
    reader.offset = end;
  }
  return info;
}
function readImports(section, info) {
  for (let count = section.u32(); count > 0; count--) {
    const module = section.name();
    const name = section.name();
    const kind = externalKind(section.byte());
    if (kind === "function") section.u32();
    else if (kind === "table") {
      readRefType(section);
      readLimits(section);
    } else if (kind === "memory") {
      if (readLimits(section).shared) info.sharedMemory = true;
    } else if (kind === "global") {
      readRefType(section);
      section.byte();
    } else {
      section.byte();
      section.u32();
    }
    info.imports.push({ module, name, kind });
  }
}
function externalKind(code) {
  const kind = externalKinds[code];
  if (!kind) {
    throw new WasmBinaryError(`Unknown WebAssembly external kind ${code}.`);
  }
  return kind;
}
function readRefType(reader) {
  const code = reader.byte();
  if (code === 99 || code === 100) reader.leb(64);
}
function readLimits(reader) {
  const flags = reader.byte();
  const bits = flags & 4 ? 64 : 32;
  reader.leb(bits);
  if (flags & 1) reader.leb(bits);
  return { shared: (flags & 2) !== 0 };
}
var ByteReader = class {
  bytes;
  offset;
  constructor(bytes, offset) {
    this.bytes = bytes;
    this.offset = offset;
  }
  done() {
    return this.offset >= this.bytes.length;
  }
  byte() {
    const value = this.bytes[this.offset];
    if (value === void 0) {
      throw new WasmBinaryError("WebAssembly binary ends unexpectedly.");
    }
    this.offset++;
    return value;
  }
  /** Unsigned LEB128, at most `bits` wide; returns the low 32 bits. */
  leb(bits) {
    let result = 0;
    let shift = 0;
    for (let index = 0; index < Math.ceil(bits / 7); index++) {
      const value = this.byte();
      if (shift < 32) result |= (value & 127) << shift;
      if ((value & 128) === 0) return result >>> 0;
      shift += 7;
    }
    throw new WasmBinaryError("WebAssembly integer is too long.");
  }
  u32() {
    return this.leb(32);
  }
  name() {
    const length = this.u32();
    const end = this.offset + length;
    if (end > this.bytes.length) {
      throw new WasmBinaryError("WebAssembly name runs past the end.");
    }
    const value = new TextDecoder("utf-8", { fatal: true }).decode(
      this.bytes.subarray(this.offset, end)
    );
    this.offset = end;
    return value;
  }
};

// ../shared/src/wasm-bundle-plugin.ts
var bundledWasmModuleDirectory = ".__kody_wasm__";
var packageWasmModuleMaxBytes = 16 * 1024 * 1024;
var packageWasmPackageMaxBytes = 32 * 1024 * 1024;
var wasmSpecifierPattern = /\.wasm(?:[?#].*)?$/;
function isWasmImportSpecifier(specifier) {
  return !specifier.startsWith("kody:") && wasmSpecifierPattern.test(specifier);
}
function bundledWasmModulePath(sha256) {
  return `${bundledWasmModuleDirectory}/${sha256}.wasm`;
}
async function collectWasmModule(input) {
  const bytes = await input.readBytes({
    path: input.path,
    resolveDir: input.resolveDir
  });
  if (bytes === void 0) return { error: "no such file in the package." };
  if (bytes.byteLength > packageWasmModuleMaxBytes) {
    return {
      error: `it is ${bytes.byteLength} bytes, over the ${packageWasmModuleMaxBytes} byte limit per WebAssembly module.`
    };
  }
  let info;
  try {
    info = readWasmBinaryInfo(bytes);
  } catch (error) {
    if (error instanceof WasmBinaryError) return { error: error.message };
    throw error;
  }
  if (info.sharedMemory) {
    return {
      error: "it declares shared memory (threads), which Kody does not run."
    };
  }
  const sha256 = await sha256Hex(bytes);
  if (!input.collected.has(sha256)) {
    input.collected.set(sha256, { sha256, bytes, info });
    const total = [...input.collected.values()].reduce(
      (sum, module) => sum + module.bytes.byteLength,
      0
    );
    if (total > packageWasmPackageMaxBytes) {
      return {
        error: `the package's WebAssembly modules total ${total} bytes, over the ${packageWasmPackageMaxBytes} byte limit per package.`
      };
    }
  }
  return { sha256 };
}
function createWasmModulesBundlePlugin(input) {
  return {
    name: "kody-wasm-modules",
    setup(build) {
      build.onResolve({ filter: wasmSpecifierPattern }, async (args) => {
        if (args.kind === "entry-point" || !isWasmImportSpecifier(args.path)) {
          return;
        }
        const fail = (text) => ({
          errors: [{ text: `Cannot import "${args.path}": ${text}` }]
        });
        if (args.kind === "dynamic-import") {
          return fail(
            'WebAssembly must be a static import (`import mod from "./x.wasm"`); dynamic `import()` of .wasm is not supported.'
          );
        }
        if (/[?#]/.test(args.path)) {
          return fail(
            "server bundles import the .wasm file itself; query and hash suffixes are for browser client bundles."
          );
        }
        const collected = await collectWasmModule({
          ...input,
          path: args.path,
          resolveDir: args.resolveDir
        });
        if ("error" in collected) return fail(collected.error);
        const { sha256 } = collected;
        return { path: `./${bundledWasmModulePath(sha256)}`, external: true };
      });
    }
  };
}
var clientWasmAssetDirectory = "wasm";
function clientWasmAssetName(sha256) {
  return `${clientWasmAssetDirectory}/${sha256}.wasm`;
}
var clientWasmUrlNamespace = "kody-wasm-url";
var wasmUrlSuffix = "?url";
function createWasmUrlBundlePlugin(input) {
  return {
    name: "kody-wasm-url",
    setup(build) {
      build.onResolve({ filter: wasmSpecifierPattern }, async (args) => {
        if (args.kind === "entry-point" || !isWasmImportSpecifier(args.path)) {
          return;
        }
        const fail = (text) => ({
          errors: [{ text: `Cannot import "${args.path}": ${text}` }]
        });
        if (!args.path.endsWith(wasmUrlSuffix)) {
          return fail(
            args.path.endsWith(".wasm") ? `browser client bundles import WebAssembly as a URL: \`import url from "${args.path}?url"\`, then \`WebAssembly.instantiateStreaming(fetch(url), imports)\`.` : "the only supported suffix on a .wasm import is `?url`."
          );
        }
        if (args.kind === "dynamic-import") {
          return fail(
            'import the URL statically (`import url from "./x.wasm?url"`); dynamic `import()` of .wasm is not supported.'
          );
        }
        const collected = await collectWasmModule({
          ...input,
          path: args.path.slice(0, -wasmUrlSuffix.length),
          resolveDir: args.resolveDir
        });
        if ("error" in collected) return fail(collected.error);
        return { path: collected.sha256, namespace: clientWasmUrlNamespace };
      });
      build.onLoad(
        { filter: /.*/, namespace: clientWasmUrlNamespace },
        (args) => ({
          contents: `export default new URL(${JSON.stringify(`./${clientWasmAssetName(args.path)}`)}, import.meta.url).href
`,
          loader: "js"
        })
      );
    }
  };
}

// ../../node_modules/.pnpm/es-module-lexer@3.0.4/node_modules/es-module-lexer/dist/lexer.js
var A = false;
var Q = 1 === new Uint8Array(new Uint16Array([1]).buffer)[0];
var B = "undefined" != typeof Buffer;
var E = /\r\n?/g;
function C(A2, Q2, B2) {
  if (B2 < 1 || Q2 + B2 > A2.length) throw new SyntaxError();
  let E2 = 0;
  const C2 = Q2 + B2;
  for (let B3 = Q2; B3 < C2; B3++) {
    const Q3 = A2.charCodeAt(B3), C3 = 32 | Q3, g2 = Q3 >= 48 && Q3 <= 57 ? Q3 - 48 : C3 >= 97 && C3 <= 102 ? C3 - 87 : -1;
    if (-1 === g2) throw new SyntaxError();
    E2 = 16 * E2 + g2;
  }
  return E2;
}
function parse(R2, H2 = "@") {
  w || k();
  const o = R2.length + 1, L = (w.__heap_base.value || w.__heap_base) + 4 * o + 16 - w.memory.buffer.byteLength;
  L > 0 && w.memory.grow(Math.ceil(L / 65536));
  const G = w.sa(o - 1);
  if (R2.length >= 64 && B) Buffer.from(w.memory.buffer, G, 2 * (o - 1)).write(R2, "utf16le");
  else {
    const A2 = w.memory.buffer;
    (null == D ? void 0 : D.buffer) !== A2 && (D = new Uint16Array(A2, G)), (Q ? I : g)(R2, D);
  }
  if (!w.parse()) throw Object.assign(new Error(`Parse error ${H2}:${R2.slice(0, w.e()).split("\n").length}:${w.e() - R2.lastIndexOf("\n", w.e() - 1)}`), { idx: w.e() });
  const N = [], M = [];
  for (; w.ri(); ) {
    const A2 = w.is(), Q2 = w.ie(), B2 = w.it(), E2 = 15 & B2, C2 = w.ai(), g2 = w.id(), I2 = w.ss(), D2 = w.se(), H3 = w.ip();
    let k2, o2 = false;
    if (1 & H3 ? k2 = i(-1 === g2 ? A2 : A2 + 1, -1 === g2 ? Q2 : Q2 - 1, A2, !!(2 & H3)) : -1 !== g2 && "`" === R2[A2] && (k2 = U(A2, Q2), o2 = void 0 !== k2), 3 === E2) N.push({ type: "import-meta", specifier: null, typeOnly: false, start: A2, end: Q2, importStart: I2, importEnd: D2 });
    else if (-1 !== g2) {
      const w2 = 5 === E2 ? "source" : 7 === E2 ? "defer" : null;
      N.push({ type: "dynamic", specifier: k2, glob: o2, phase: w2, start: A2, end: Q2, importStart: I2, importEnd: D2, dynamicStart: g2, attributes: null, attributesStart: C2, probablyTypeOnly: !!(16 & B2) });
    } else {
      let g3 = null;
      if (-1 !== C2) {
        for (g3 = [], w.rsa(); w.ra(); ) {
          const A3 = w.aks(), Q3 = w.ake(), B3 = w.avs(), E3 = w.ave();
          g3.push([Y(A3, Q3), Y(B3, E3)]);
        }
        0 === g3.length && (g3 = null);
      }
      const R3 = 4 === E2 ? "source" : 6 === E2 ? "defer" : null;
      N.push({ type: 8 === E2 ? "reexport-star" : "static", specifier: k2, phase: R3, start: A2, end: Q2, importStart: I2, importEnd: D2, attributes: g3, attributesStart: C2, typeOnly: !!(16 & B2) });
    }
  }
  let s = w.re();
  const J = 0 === s ? void 0 : new DataView(w.memory.buffer);
  for (; 0 !== s; ) {
    A;
    const Q2 = J.getUint32(s, true) - G >>> 1, B2 = J.getUint32(s + 4, true) - G >>> 1, E2 = J.getUint32(s + 8, true), C2 = 0 === E2 ? -1 : E2 - G >>> 1, g2 = J.getUint32(s + 12, true), I2 = 0 === g2 ? -1 : g2 - G >>> 1, D2 = J.getUint32(s + 16, true) - G >>> 1, R3 = J.getUint32(s + 20, true), H3 = J.getUint8(s + 24), k2 = J.getUint8(s + 25), o2 = !!(4 & k2);
    if (3 === H3) M.push({ type: "reexport-all", from: N[R3].specifier, importIndex: R3, start: Q2, end: B2, exportStart: D2, typeOnly: o2 });
    else {
      const A2 = Y(Q2, B2);
      if (1 === H3) {
        const E3 = C2 < 0 ? void 0 : Y(C2, I2);
        M.push({ type: "direct", name: A2, localName: E3, start: Q2, end: B2, localStart: C2, localEnd: I2, exportStart: D2, typeOnly: o2 });
      } else {
        const E3 = 3 & k2, g3 = 0 === E3 ? Y(C2, I2) : 1 === E3 ? "default" : null;
        M.push({ type: "reexport", name: A2, importName: g3, importNameStart: 0 === E3 ? C2 : -1, importNameEnd: 0 === E3 ? I2 : -1, from: N[R3].specifier, importIndex: R3, start: Q2, end: B2, exportStart: D2, typeOnly: o2 });
      }
    }
    s = w.re();
  }
  function i(A2, Q2, B2, g2 = false) {
    try {
      return (function(A3, Q3) {
        let B3 = A3.indexOf("\\");
        if (-1 === B3) return Q3 ? A3.replace(E, "\n") : A3;
        let g3 = A3.slice(0, B3), I2 = Q3 ? g3.replace(E, "\n") : g3;
        for (; ; ) {
          let D2 = B3 + 1;
          if (D2 >= A3.length) throw new SyntaxError();
          const w2 = A3.charCodeAt(D2++);
          switch (w2) {
            case 13:
              10 === A3.charCodeAt(D2) && D2++;
              break;
            case 10:
            case 8232:
            case 8233:
              break;
            case 114:
              I2 += "\r";
              break;
            case 110:
              I2 += "\n";
              break;
            case 116:
              I2 += "	";
              break;
            case 98:
              I2 += "\b";
              break;
            case 102:
              I2 += "\f";
              break;
            case 118:
              I2 += "\v";
              break;
            case 120:
              I2 += String.fromCharCode(C(A3, D2, 2)), D2 += 2;
              break;
            case 117: {
              let Q4;
              if (123 === A3.charCodeAt(D2)) {
                const B4 = A3.indexOf("}", ++D2);
                if (-1 === B4) throw new SyntaxError();
                Q4 = C(A3, D2, B4 - D2), D2 = B4 + 1;
              } else Q4 = C(A3, D2, 4), D2 += 4;
              if (Q4 > 1114111) throw new SyntaxError();
              Q4 <= 65535 ? I2 += String.fromCharCode(Q4) : (Q4 -= 65536, I2 += String.fromCharCode(55296 + (Q4 >> 10), 56320 + (1023 & Q4)));
              break;
            }
            case 48: {
              const Q4 = A3.charCodeAt(D2);
              if (Q4 >= 48 && Q4 <= 57) throw new SyntaxError();
              I2 += "\0";
              break;
            }
            default:
              if (w2 >= 49 && w2 <= 57) throw new SyntaxError();
              I2 += String.fromCharCode(w2);
          }
          const R3 = A3.indexOf("\\", D2);
          if (-1 === R3) return g3 = A3.slice(D2), I2 + (Q3 ? g3.replace(E, "\n") : g3);
          g3 = A3.slice(D2, R3), I2 += Q3 ? g3.replace(E, "\n") : g3, B3 = R3;
        }
      })(R2.slice(A2, Q2), g2);
    } catch (A3) {
      throw Object.assign(new Error(`Parse error ${H2}:${R2.slice(0, B2).split("\n").length}:${B2 - R2.lastIndexOf("\n", B2 - 1)}`), { idx: B2 });
    }
  }
  function Y(A2, Q2) {
    const B2 = R2.charCodeAt(A2);
    return 34 === B2 || 39 === B2 ? i(A2 + 1, Q2 - 1, A2) : R2.slice(A2, Q2);
  }
  function U(A2, Q2) {
    if (w.rts(), !w.rt()) return;
    let B2 = "", E2 = A2 + 1, C2 = A2 + 1, g2 = w.te();
    for (; C2 < Q2; ) {
      const A3 = R2.charCodeAt(C2);
      if (96 === A3) break;
      92 !== A3 ? 42 !== A3 ? 36 === A3 && 123 === R2.charCodeAt(C2 + 1) && C2 + 2 <= g2 ? (B2 += R2.slice(E2, C2) + "*", C2 = E2 = g2, g2 = w.rt() ? w.te() : -1) : C2++ : (B2 += R2.slice(E2, C2) + "\\*", E2 = ++C2) : C2 += 2;
    }
    return B2 + R2.slice(E2, C2);
  }
  return [N, M, !!w.f(), !!w.ms()];
}
function g(A2, Q2) {
  const B2 = A2.length;
  let E2 = 0;
  for (; E2 < B2; ) {
    const B3 = A2.charCodeAt(E2);
    Q2[E2++] = (255 & B3) << 8 | B3 >>> 8;
  }
}
function I(A2, Q2) {
  const B2 = A2.length;
  let E2 = 0;
  for (; E2 < B2; ) Q2[E2] = A2.charCodeAt(E2++);
}
var D;
var w;
var R = () => {
  return A2 = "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RQRAQcgMKAIAIANBA3RqQQhrKAIAQQVHDQFBzAwoAgAgAUECdGpBBGsoAgAiASgCBA0BIAEgBEECajYCBCAEIAEoAixHBEAgAUEANgIkC0HYDCACQQJqNgIAQQEQKhogAUHYDCgCACIBNgIQQdgMIAFBAms2AgAMAQsgAw0AAkACQEG0DCgCAEEBag4DAAIBAgsgBkEMahArRQ0BCxAsC0GsDEHYDCgCADYCAAtBACEFQYEMLQAADQELQdgMKAIAIQEMAQsLIAZBEGokACAFC+ABAQJ/AkACQAJAIABBIkYgAEEnRnJFBEAgAEEvRg0BIABB4ABHDQNB3AwoAgAhAkHYDCgCACEAA0ACQCAAIgFBAmoiACACSw0AAkACQCAALwEAIgNB3ABrDgUAAwMDAgELIAFBBGohAAwCCyADQSRHDQEgAS8BBEH7AEcNAUHYDCABQQRqNgIAEEoaQdgMQdgMKAIAQQJrIgA2AgAMAQsLQdgMIAA2AgAMAgsgABAuDAELQdgMKAIALwECIgBBKkcEQCAAQS9HDQIQIgwBCyABQQFzECNBAQ8LQQEhAgsgAgvAAQECf0HYDCgCACEBQQEhAiAAQQBBARAqIgBBLEYbRQRAAn8CQAJAAkACQAJAIABBOmsOBgEEBAIEAQALIABBJkYgAEH8AEZyDQAgAEHlAEYNAiAAQS5HDQMLQdgMKAIAQQJqIQFBAQwDC0HYDCgCACIALwECQT5HDQEgAEEEaiEBQQEMAgtB2AwoAgAiAEECakH6CkEMEB4NACAALwEOECZFDQAgAEEOaiEBQQEMAQtBAAshAkHYDCABNgIACyACCykBAX8gAEGgAUYgAEEJayICQRdNQQBBASACdCABcRtyRQRAQQAPC0EBCwvdAwEAQYAIC9UDeABwAG8AcgB0AHAAbwByAHQAbABhAHMAcwByAG8AbQBlAHQAYQB2AG8AeQBpAGUAZABlAGwAZQBpAG4AcwB0AGEAbgB0AHkAcgBlAHQAdQByAGQAZQBiAHUAZwBnAGUAYQB3AGEAaQB0AGgAcgB3AGgAaQBsAGUAZgBvAHIAaQBmAGMAYQB0AGMAZgBpAG4AYQBsAGwAZQBsAHMAYgByAGUAYQBjAG8AbgB0AGkAbgBzAHkAbgBjAHUAbgBjAHQAaQBvAG4AbwB1AHIAYwBlAGUAZgBlAHIAOwB5AHAAZQBuAHQAZQByAGYAYQBjAGUAbgBlAHcAawBlAHkAbwBmAGkAbgBmAGUAcgB0AHkAcABlAG8AZgB1AG4AaQBxAHUAZQBpAG0AcABvAHIAdAByAGUAYQBkAG8AbgBsAHkAYQBiAHMAdAByAGEAYwB0AHQAaABlAG4AYwBhAHQAYwBoAGYAaQBuAGEAbABsAHkAZQBjAGwAYQByAGUAeAB0AGUAbgBkAHMAbgB1AG0AYQBtAGUAcwBwAGEAYwBlAG8AbgBzAHQAbwBkAHUAbABlAGUAcQB1AGkAcgBlAGwAbwBiAGEAbABzAGEAdABpAHMAZgBpAGUAcw==", "undefined" != typeof Buffer ? Buffer.from(A2, "base64") : Uint8Array.from(atob(A2), (A3) => A3.charCodeAt(0));
  var A2;
};
var H;
var init = () => H || (H = w ? Promise.resolve() : WebAssembly.compile(R()).then(WebAssembly.instantiate).then(({ exports: A2 }) => {
  w || (w = A2);
}));
var k = () => {
  if (w) return;
  const A2 = new WebAssembly.Module(R());
  w = new WebAssembly.Instance(A2).exports;
};

// ../shared/src/minted-client-source.ts
var mintedClientSource = `
function __kodyMintedClient(handle, send, placement = {kind: 'bearer'}) {
  if (handle?.kind !== 'sealed-token' || typeof handle.token !== 'string' ||
      !handle.token.startsWith('kody-sealed.')) {
    throw new Error('The token issuer did not return a sealed credential.');
  }
  const envelope = JSON.stringify({ handle, placement });
  return Object.freeze({
    __proto__: null,
    async fetch(input, init) {
      const headers = new Headers(init?.headers ?? input?.headers);
      if (headers.has('authorization') || headers.has('x-kody-credential-client')) {
        throw new Error('A minted credential client supplies its own authorization.');
      }
      headers.set('x-kody-credential-client', envelope);
      return await send(input, { ...init, headers, redirect: 'manual' });
    },
  });
}
async function __kodyMintJwt(input, call, send) {
  if (input?.tokenFormat !== 'client') {
    const result = await call(input);
    if (result?.jwt) console.warn("Sealed JWT strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
    return result;
  }
  const {placement, ...args} = input;
  const signed = await call(args);
  if (typeof signed?.fetch === 'function') return signed;
  if (signed.warning) console.warn(signed.warning);
  return __kodyMintedClient(signed.jwt_handle, send, placement);
}
async function __kodyLocalGrant(input, call, send) {
  if (input?.tokenFormat === 'client') {
    const grant = await call(input);
    return __kodyMintedClient(grant.access_token, send);
  }
  const grant = await call(input);
  if (typeof grant?.access_token === 'string' && grant.access_token.startsWith('{{integration-token:kody-sealed.')) {
    console.warn("Sealed token strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
  }
  return grant;
}
`;

// src/credential-client-runtime-source.ts
var credentialClientRuntimeSource = `function __kodyCreateCredentialRuntime(__kodyCredentialCall, __kodyCredentialFetch, __kodyCredentialOptions) {
  
function __kodyMintedClient(handle, send, placement = {kind: 'bearer'}) {
  if (handle?.kind !== 'sealed-token' || typeof handle.token !== 'string' ||
      !handle.token.startsWith('kody-sealed.')) {
    throw new Error('The token issuer did not return a sealed credential.');
  }
  const envelope = JSON.stringify({ handle, placement });
  return Object.freeze({
    __proto__: null,
    async fetch(input, init) {
      const headers = new Headers(init?.headers ?? input?.headers);
      if (headers.has('authorization') || headers.has('x-kody-credential-client')) {
        throw new Error('A minted credential client supplies its own authorization.');
      }
      headers.set('x-kody-credential-client', envelope);
      return await send(input, { ...init, headers, redirect: 'manual' });
    },
  });
}
async function __kodyMintJwt(input, call, send) {
  if (input?.tokenFormat !== 'client') {
    const result = await call(input);
    if (result?.jwt) console.warn("Sealed JWT strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
    return result;
  }
  const {placement, ...args} = input;
  const signed = await call(args);
  if (typeof signed?.fetch === 'function') return signed;
  if (signed.warning) console.warn(signed.warning);
  return __kodyMintedClient(signed.jwt_handle, send, placement);
}
async function __kodyLocalGrant(input, call, send) {
  if (input?.tokenFormat === 'client') {
    const grant = await call(input);
    return __kodyMintedClient(grant.access_token, send);
  }
  const grant = await call(input);
  if (typeof grant?.access_token === 'string' && grant.access_token.startsWith('{{integration-token:kody-sealed.')) {
    console.warn("Sealed token strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
  }
  return grant;
}

  const protectClient = __kodyCredentialOptions?.protectClients
    ? __kodyIgnoreInheritedCredentialThen
    : (client) => client;
  const handleHeader = "x-kody-credential-client";
  const codePattern = /^\\[([a-z_]+)\\] /;
  const createUrlPattern = /Create one at (https?:\\/\\/\\S+)/;
  const redirectStatuses = new Set([301, 302, 303, 307, 308]);
  const maxRedirects = 20;
  const toError = (body) => {
    const error = new Error(String(body?.message ?? 'The credential could not be used.'));
    error.name = 'CredentialError';
    error.code = typeof body?.code === 'string' ? body.code : 'credential_error';
    error.retryWith = Array.isArray(body?.retryWith) ? body.retryWith : [];
    if (Array.isArray(body?.options)) error.options = body.options;
    if (Array.isArray(body?.possibleMatches)) error.possibleMatches = body.possibleMatches;
    if (typeof body?.createUrl === 'string') error.createUrl = body.createUrl;
    return error;
  };
  const fromThrown = (error) => {
    const message = String(error?.message ?? error ?? '');
    const match = codePattern.exec(message);
    if (!match) return error;
    const createUrl = createUrlPattern.exec(message)?.[1];
    return toError({
      code: match[1],
      message: message.slice(match[0].length),
      ...(createUrl ? { createUrl } : {}),
    });
  };
  const invoke = async (name, args) => {
    let result;
    try {
      result = await __kodyCredentialCall(name, args);
    } catch (error) {
      throw fromThrown(error);
    }
    if (result && result.ok === false) throw toError(result.error);
    return result?.value;
  };
  const hostAllowed = (hosts, host) => {
    const target = String(host ?? '').toLowerCase();
    return hosts.some((entry) => {
      const normalized = String(entry).trim().toLowerCase();
      if (!normalized.startsWith('*.')) return normalized === target;
      const suffix = normalized.slice(1);
      if (!target.endsWith(suffix)) return false;
      const label = target.slice(0, -suffix.length);
      return label.length > 0 && !label.includes('.');
    });
  };
  const firstExactHost = (hosts) =>
    hosts.find((host) => !String(host).startsWith('*.')) ?? null;
  const urlHostname = (raw) => {
    try {
      return new URL(String(raw)).hostname;
    } catch {
      return null;
    }
  };
  const resolveUrl = (input, hosts) => {
    const raw = input instanceof Request ? input.url : String(input);
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
    const host = firstExactHost(hosts);
    if (!host) {
      throw toError({
        code: 'invalid_request',
        message: 'This credential has no exact host to resolve a relative URL against; pass an absolute https:// URL on one of its hosts.',
      });
    }
    return new URL(raw, 'https://' + host).toString();
  };
  const isReplayableBody = (body) =>
    body == null ||
    typeof body === 'string' ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    (typeof Blob !== 'undefined' && body instanceof Blob) ||
    (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) ||
    (typeof FormData !== 'undefined' && body instanceof FormData);
  const discard = async (body) => {
    try {
      await body?.cancel();
    } catch {
      // Already consumed, cancelled, or locked: nothing left to release.
    }
  };
  const send = async (target, init, handle) => {
    const headers = new Headers(
      init.headers ?? (target instanceof Request ? target.headers : undefined),
    );
    if (handle) headers.set(handleHeader, handle);
    else headers.delete(handleHeader);
    const next = { ...init, headers, redirect: 'manual' };
    if (next.body != null && typeof next.body.getReader === 'function') next.duplex = 'half';
    try {
      // A package-bound runtime passes its package's fetch, so the gateway
      // hop carries the package (its declared needs and mappings).
      return await (__kodyCredentialFetch
        ? __kodyCredentialFetch(target, next)
        : globalThis.fetch(target, next));
    } catch (error) {
      // Transport errors (KodyGatewayError, AbortError) keep their shape.
      if (typeof error?.mayHaveReachedOrigin === 'boolean') throw error;
      throw fromThrown(error);
    }
  };
  // An init body goes out as the caller's own value, so in-memory bytes
  // stream without a copy and a refresh replay resends them. A ReadableStream
  // body is sent once and never buffered: its 401 goes back to the caller
  // after the refresh. A Request input keeps a clone for replay, released on
  // every path that does not resend it.
  const createFetch = (opened) => async (input, init) => {
    const redirectMode =
      init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    const url = resolveUrl(input, opened.hosts);
    let target = url;
    let targetInit = { ...(init ?? {}) };
    if (input instanceof Request) {
      target = new Request(url, new Request(input, init));
      targetInit = {};
    }
    let carriesCredential = true;
    for (let hop = 0; ; hop += 1) {
      const request = target instanceof Request ? target : null;
      const replay = request?.body ? request.clone() : request;
      const resendable = request ? true : isReplayableBody(targetInit.body);
      const release = async () => {
        if (replay && replay !== request) await discard(replay.body);
      };
      let response = null;
      try {
        response = await send(target, targetInit, carriesCredential ? opened.handle : null);
        if (opened.kind === 'oauth' && carriesCredential && response.status === 401) {
          const refreshed = await invoke("credentialClientRefresh", { handle: opened.handle });
          if (refreshed?.refreshed && resendable) {
            await discard(response.body);
            response = null;
            const retry = replay?.body ? replay.clone() : (replay ?? target);
            response = await send(retry, targetInit, opened.handle);
          }
        }
      } catch (error) {
        await discard(response?.body);
        await release();
        throw error;
      }
      if (!redirectStatuses.has(response.status) || redirectMode === 'manual') {
        await release();
        return response;
      }
      if (redirectMode === 'error') {
        await discard(response.body);
        await release();
        throw new TypeError('The response redirected and redirect is "error".');
      }
      // A url credential owns its whole URL, so its redirects come back as
      // they are: following one would need the secret URL as the base.
      if (opened.kind === 'url') {
        await release();
        return response;
      }
      const location = response.headers.get('location');
      if (!location) {
        await release();
        return response;
      }
      if (hop >= maxRedirects) {
        await discard(response.body);
        await release();
        throw new TypeError('Too many redirects.');
      }
      const method = request ? request.method : String(targetInit.method ?? 'GET').toUpperCase();
      const rewritesToGet =
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === 'POST');
      // A stream body was already sent, so a redirect that keeps the body
      // comes back to the caller instead.
      if (!rewritesToGet && !resendable) return response;
      await discard(response.body);
      const next = new URL(location, response.url || (request ? request.url : String(target)));
      // The credential follows only to its own hosts over https.
      carriesCredential =
        next.protocol === 'https:' &&
        hostAllowed(opened.hosts, next.hostname);
      const headers = new Headers(request ? replay.headers : targetInit.headers);
      if (!carriesCredential) headers.delete('authorization');
      if (rewritesToGet) {
        headers.delete('content-type');
        headers.delete('content-length');
      }
      if (request) {
        target = new Request(next, {
          method: rewritesToGet ? 'GET' : replay.method,
          headers,
          body: rewritesToGet ? null : replay.body,
          ...(rewritesToGet || !replay.body ? {} : { duplex: 'half' }),
        });
      } else {
        target = next.toString();
        const { body, ...rest } = targetInit;
        targetInit = {
          ...rest,
          method: rewritesToGet ? 'GET' : method,
          headers,
          ...(rewritesToGet || body == null ? {} : { body }),
        };
      }
    }
  };
  const toClient = (opened) => {
    const client = { name: opened.name, scope: opened.scope, kind: opened.kind, hosts: [...opened.hosts] };
    if (opened.hint) __kodyDefineCredentialValue(client, 'hint', opened.hint, true);
    if (opened.kind === 'mcp') {
      __kodyDefineCredentialValue(client, 'callTool', async (tool, args, options) =>
        await invoke("credentialClientCallTool", { handle: opened.handle, tool, args: args ?? {}, resume: options?.resume, responses: options?.responses }), true);
    } else {
      // Keys (secret kind) keep fetch and also expose HMAC sign() so webhook
      // CRC / signature helpers work without re-kinding the Key as signing.
      // JWT sign() still requires kind signing (enforced on the host).
      if (opened.kind === 'signing' || opened.kind === 'secret') {
        // http-signature signs the request it describes, so its host is the
        // url's host; it resolves to the headers to add to that request.
        __kodyDefineCredentialValue(client, 'sign', async (operation) => {
          const { host, ...rest } = operation ?? {};
          const httpSignature = rest.type === 'http-signature';
          if (rest.type === 'hmac' && rest.payload?.body instanceof ArrayBuffer) {
            let binary = '';
            for (const byte of new Uint8Array(rest.payload.body)) binary += String.fromCharCode(byte);
            rest.payload = { ...rest.payload, body: { base64: btoa(binary) } };
          }
          const result = await invoke("credentialClientSign", {
            handle: opened.handle,
            host: host ?? (httpSignature ? urlHostname(rest.url) : firstExactHost(opened.hosts)),
            operation: rest,
          });
          if (rest.type === 'jwt' && rest.tokenFormat === 'client') {
            return __kodyMintedClient(result?.jwt_handle, __kodyCredentialFetch ?? globalThis.fetch, rest.placement);
          }
          return httpSignature ? result?.headers : result?.signature;
        }, true);
      }
      if (opened.kind !== 'signing') {
        __kodyDefineCredentialValue(client, 'fetch', createFetch(opened), true);
      }
    }
    return protectClient(__kodyFreezeCredentialClient(client));
  };
  // A run-scoped host reuses the client it opened for the same arguments:
  // the handle is bound to this run and package, and origin checks it on
  // every use. Failed opens are not kept.
  const openedClients = __kodyCredentialOptions?.reuseClients ? new Map() : null;
  const openClient = (args) => {
    const key = JSON.stringify(args ?? {});
    const existing = openedClients?.get(key);
    if (existing) return existing;
    const pending = invoke("credentialClientOpen", args);
    if (!openedClients) return pending;
    openedClients.set(key, pending);
    pending.catch(() => openedClients.delete(key));
    return pending;
  };
  const open = async (args) => toClient(await openClient(args));
  const credential = async (key) => await open({ key });
  __kodyDefineCredentialValue(credential, 'named', async (name, options) =>
    await open({ name, scope: options?.scope ?? null }), true);
  __kodyDefineCredentialValue(credential, 'visitor', async (need) =>
    await open({ visitorNeed: need }), true);
  const credentials = async (key) => {
    const opened = await invoke("credentialClientOpenAll", { key });
    const clients = __kodyArrayFromCredentialClients(Array.isArray(opened) ? opened : [], toClient);
    return protectClient(clients);
  };
  return { credential: __kodyFreezeCredentialClient(credential), credentials };
}
const __kodyFreezeCredentialClient = Object.freeze;
const __kodyDefineCredentialProperty = Object.defineProperty;
const __kodyArrayFromCredentialClients = Array.from;
const __kodyCredentialProxy = Proxy;
const __kodyCredentialReflectGet = Reflect.get;
const __kodyDefineCredentialValue = (target, key, value, enumerable = false) =>
  __kodyDefineCredentialProperty(target, key, { __proto__: null, value, enumerable });
const __kodyIgnoreInheritedCredentialThen = (client) =>
  new __kodyCredentialProxy(client, {
    __proto__: null,
    get: (target, key, receiver) =>
      key === 'then' ? undefined : __kodyCredentialReflectGet(target, key, receiver),
  });`;

// ../shared/src/package-realtime-runtime-source.ts
var packageRealtimeContextError = "Realtime requires a verified package app context. Run this code in a Kody app, package export, job, or subscription.";
function createPackageRealtimeRuntimeSource(call) {
  return `Object.freeze({
		broadcast: async (input = {}) => (${call})({
			operation: 'broadcast', data: input.data, topic: input.topic, facet: input.facet,
		}),
		emit: async (sessionId, data) => (${call})({ operation: 'emit', sessionId, data }),
		listSessions: async (input = {}) => (${call})({
			operation: 'listSessions', topic: input.topic, facet: input.facet,
		}),
		disconnect: async (sessionId, input = {}) => (${call})({
			operation: 'disconnect', sessionId, code: input.code, reason: input.reason,
		}),
	})`;
}
var unavailablePackageRealtimeRuntimeSource = createPackageRealtimeRuntimeSource(
  `() => { throw new Error(${JSON.stringify(packageRealtimeContextError)}); }`
);

// ../shared/src/runtime-call-error.ts
var runtimeCallErrorFromWireSource = `
const __kodyRuntimeErrorFromWire = ((ErrorCtor, defineProperty) => (wire) => {
	const error = new ErrorCtor(typeof wire === 'string' ? wire : wire.message);
	if (typeof wire.name === 'string') {
		defineProperty(error, 'name', { value: wire.name, writable: true, configurable: true, enumerable: true });
	}
	if (typeof wire.code === 'string') {
		defineProperty(error, 'code', { value: wire.code, writable: true, configurable: true, enumerable: true });
	}
	return error;
})(Error, Object.defineProperty);`;

// src/tls-errors.ts
import { isIP } from "node:net";
import * as tls from "node:tls";
var certProblems = {
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: {
    why: "its issuer is not trusted on this machine",
    trust: true
  },
  UNABLE_TO_GET_ISSUER_CERT: {
    why: "its issuer certificate could not be found",
    trust: true
  },
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: {
    why: "its signature could not be verified against a trusted CA",
    trust: true
  },
  SELF_SIGNED_CERT_IN_CHAIN: {
    why: "the chain ends in a self-signed CA this machine does not trust",
    trust: true
  },
  DEPTH_ZERO_SELF_SIGNED_CERT: {
    why: "it is self-signed",
    trust: true
  },
  CERT_UNTRUSTED: { why: "it is not trusted", trust: true },
  CERT_HAS_EXPIRED: { why: "it has expired", trust: false },
  CERT_NOT_YET_VALID: { why: "it is not valid yet", trust: false },
  CERT_REVOKED: { why: "it was revoked", trust: false },
  CERT_SIGNATURE_FAILURE: { why: "its signature is invalid", trust: false },
  ERR_TLS_CERT_ALTNAME_INVALID: {
    why: "it is not issued for this host name",
    trust: false
  },
  HOSTNAME_MISMATCH: {
    why: "it is not issued for this host name",
    trust: false
  }
};
function isCertErrorCode(code) {
  return typeof code === "string" && code in certProblems;
}
function certErrorCode(error) {
  let current = error;
  for (let depth = 0; current && depth < 5; depth++) {
    const code = current.code;
    if (isCertErrorCode(code)) return code;
    current = current.cause;
  }
  return null;
}
function certErrorMessage(code, host) {
  const problem = certProblems[code] ?? {
    why: "it could not be verified",
    trust: true
  };
  const fix = problem.trust ? "If a corporate proxy or custom CA intercepts TLS on this machine, trust it: `kody daemon env set NODE_OPTIONS=--use-system-ca` (or NODE_EXTRA_CA_CERTS=<path to the CA file>), then `kody daemon restart`. For `kody execute`, set the same variable in your shell." : `The certificate ${host} serves has to be fixed on that server (or the proxy in between).`;
  return `HTTPS request to ${host} failed: its TLS certificate could not be verified (${code}: ${problem.why}). ${fix}`;
}
function probeTls(input) {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: input.host,
      port: input.port,
      ...input.ca ? { ca: input.ca } : {},
      ...isIP(input.host) ? {} : { servername: input.host },
      rejectUnauthorized: false
    });
    const done = (code, trusted = false) => {
      const address = socket.remoteAddress ?? null;
      socket.destroy();
      resolve({ code, trusted, address });
    };
    socket.setTimeout(input.timeoutMs ?? 5e3, () => done(null));
    socket.once("error", () => done(null));
    socket.once("secureConnect", () => {
      if (socket.authorized) return done(null, true);
      const error = socket.authorizationError;
      const code = typeof error === "string" ? error : error?.code ?? null;
      if (code && code !== "ERR_TLS_CERT_ALTNAME_INVALID") return done(code);
      const identity = tls.checkServerIdentity(
        input.host,
        socket.getPeerCertificate()
      );
      done(identity?.code ?? code, !identity && !code);
    });
  });
}
async function tlsFailureMessage(input) {
  const node = await probeTls({
    host: input.host,
    port: input.port,
    ca: input.trusted?.node
  });
  const none = { message: null, address: node.address };
  if (isCertErrorCode(node.code)) {
    return { ...none, message: certErrorMessage(node.code, input.host) };
  }
  if (!node.trusted) return none;
  const workerdCas = input.trusted?.workerd ?? workerdTrustedCertificates();
  if (!workerdCas) return none;
  const { code } = await probeTls({
    host: input.host,
    port: input.port,
    ca: workerdCas
  });
  if (!isCertErrorCode(code) || !certProblems[code]?.trust) return none;
  return {
    ...none,
    message: `HTTPS request to ${input.host} failed: its TLS certificate is not trusted by this machine's system CA certificates (${code}: ${certProblems[code].why}). Kody runs code in workerd, which uses the system certificate store, so the runner's system CA certificates may be missing (for example, no ca-certificates package in a slim Docker image).`
  };
}
function workerdTrustedCertificates() {
  const get = tls.getCACertificates;
  if (typeof get !== "function") return null;
  try {
    return [.../* @__PURE__ */ new Set([...get("system"), ...extraTrustedCertificates()])];
  } catch {
    return null;
  }
}
function extraTrustedCertificates(env = process.env, execArgv = process.execArgv) {
  const get = tls.getCACertificates;
  if (typeof get !== "function") return [];
  const useSystem = execArgv.includes("--use-system-ca") || /(^|\s)--use-system-ca(\s|$)/.test(env.NODE_OPTIONS ?? "");
  const certs = [];
  try {
    if (useSystem) certs.push(...get("system"));
    if (env.NODE_EXTRA_CA_CERTS) certs.push(...get("extra"));
  } catch {
    return [];
  }
  return [...new Set(certs)];
}

// src/local-runtime-source.ts
var localExecuteCompatibilityDate = "2026-04-16";
var copyRateLimitSource = `
function __kodyCopyRateLimit(target, source) {
	for (const key of ['retry_after_seconds', 'scope', 'limit', 'window_seconds']) {
		if (source?.[key] !== undefined) target[key] = source[key];
	}
	return target;
}
`;
var localRuntimeCallSource = `
async function __kodyCallLocalBridge(bridge, secret, path, args) {
	const response = await bridge.fetch('http://kody-bridge/call', {
		method: 'POST',
		headers: { 'content-type': 'application/json', [__kodyRunSecretHeader]: secret },
		body: JSON.stringify({ path, args }),
	});
	const data = await response.json();
	if (data.error) throw __kodyCopyRateLimit(__kodyRuntimeErrorFromWire(data.error), data.error);
	return data.result;
}
${runtimeCallErrorFromWireSource}
${copyRateLimitSource}`;
var localRuntimeResultErrorSource = `
function __kodyLocalResultError(error) {
	const message = error instanceof Error ? error.message : String(error);
	return error instanceof Error && typeof error.code === 'string' && error.code
		? __kodyCopyRateLimit({ code: error.code, message }, error)
		: message;
}
`;
var localExecuteCompatibilityFlags = [
  "nodejs_compat",
  "disallow_importable_env"
];
var localWorkerModuleNames = {
  entry: "__kody_local_entry.js",
  user: "main.js",
  runtime: "kody:runtime",
  /**
   * Flat alias for `kody:runtime`. Path-like package module names
   * (`kody:@scope/pkg/export`) path-join bare `kody:runtime` into
   * `kody:@scope/pkg/kody:runtime`; local deps rewrite imports to this
   * registered name, then prefix `/` on the import reference so workerd
   * does not still join it onto the importer. Registered names must not
   * start with `/` — workerd rejects those.
   */
  runtimeFlatAlias: ".__kody_runtime__.js"
};
var runSecretHeader = "x-kody-run-secret";
var runSecretEnvVar = "KODY_RUN_SECRET";
var kodyRuntimeStorageSymbolDescription = "kody.runtimeStorage";
function createRuntimeFlatAliasSource() {
  const runtime = JSON.stringify(localWorkerModuleNames.runtime);
  return `export * from ${runtime};
export { default } from ${runtime};
`;
}
function localGatewayFetchStreamRuntimeSource(options) {
  return `
let __kodyBridge = null;

export function __kodyInstallLocalBridge(bridge) {
	// The entry installs the bridge before it imports run code; a later call
	// (run code trying to swap the bridge) is refused.
	if (__kodyBridge !== null) {
		throw new Error('The local runtime bridge is already installed.');
	}
	// Object form: { call, gatewayFetch }. Legacy function form still works for /call.
	__kodyBridge =
		typeof bridge === 'function' ? { call: bridge, gatewayFetch: null } : bridge;
}

function __kodyCall(path, args) {
	if (__kodyBridge === null || typeof __kodyBridge.call !== 'function') {
		throw new Error(${JSON.stringify(options.callUnavailableMessage)});
	}
	return __kodyBridge.call(path, args);
}

const __kodyGatewayNullBodyStatuses = new Set([101, 103, 204, 205, 304]);
const __kodySecretResolutionHeader = 'x-kody-secret-resolution';
const __kodyGatewayErrorHeader = 'x-kody-gateway-error';

// Thrown when Kody or the bridge fails the hop. HTTP statuses from the origin
// come back as Responses instead. mayHaveReachedOrigin is false only when
// no request byte can have reached the origin.
function __kodyGatewayError(code, message, mayHaveReachedOrigin, status, cause) {
	const error = new Error(message, cause === undefined ? undefined : { cause });
	error.name = 'KodyGatewayError';
	error.code = code;
	error.mayHaveReachedOrigin = mayHaveReachedOrigin;
	if (typeof status === 'number') error.status = status;
	return error;
}

function __kodyMarkAbort(error, mayHaveReachedOrigin) {
	const abort =
		error?.name === 'AbortError'
			? error
			: new DOMException('The operation was aborted.', 'AbortError');
	try {
		abort.mayHaveReachedOrigin = mayHaveReachedOrigin;
	} catch {
		// A frozen reason keeps its own shape.
	}
	return abort;
}

${copyRateLimitSource}
async function __kodyGatewayErrorFromResponse(response, code) {
	let message = 'gatewayFetchStream failed.';
	let mayHaveReachedOrigin = response.status >= 500;
	let rateLimit;
	try {
		const parsed = JSON.parse(await response.text());
		const err = parsed?.error;
		rateLimit = err;
		if (typeof err === 'string') message = err;
		else if (typeof err?.message === 'string') message = err.message;
		if (typeof err?.code === 'string' && !code) code = err.code;
		if (typeof err?.mayHaveReachedOrigin === 'boolean') {
			mayHaveReachedOrigin = err.mayHaveReachedOrigin;
		}
	} catch {
		// Not JSON: keep the status-based answer.
	}
	const error = __kodyGatewayError(code || 'gateway_failed', message, mayHaveReachedOrigin, response.status);
	return response.status === 429 ? __kodyCopyRateLimit(error, rateLimit) : error;
}

/**
 * Streaming CapabilityProxy hop (POST /v1/capability-proxy/gateway-fetch via the
 * loopback bridge). Returns a real Response \u2014 not the JSON gatewayFetch envelope.
 * See kody-hq/kody docs/contributing/contracts/cli-streaming-gateway-fetch.md.
 */
async function gatewayFetchStream(input) {
	if (__kodyBridge === null || typeof __kodyBridge.gatewayFetch !== 'function') {
		throw __kodyGatewayError(
			'stream_host_missing',
			'Local execute needs kody.gatewayFetchStream on the host runtime to stream a secret-aware fetch body. Upgrade @kodycodes/cli.',
			false,
		);
	}
	const record = input != null && typeof input === 'object' && !Array.isArray(input) ? input : null;
	if (!record) {
		throw new Error('gatewayFetchStream requires a single object argument: { request, packageId? }.');
	}
	const requestValue = record.request;
	if (requestValue == null || typeof requestValue !== 'object' || Array.isArray(requestValue)) {
		throw new Error('gatewayFetchStream requires request: { url, method?, headers?, body? }.');
	}
	const url = typeof requestValue.url === 'string' ? requestValue.url.trim() : '';
	if (!url) {
		throw new Error('gatewayFetchStream request.url must be a non-empty absolute URL.');
	}
	const method =
		typeof requestValue.method === 'string' && requestValue.method.trim()
			? requestValue.method.trim()
			: 'GET';
	const packageId =
		typeof record.packageId === 'string' && record.packageId.trim()
			? record.packageId.trim()
			: undefined;
	const rawHeaders =
		requestValue.headers != null &&
		typeof requestValue.headers === 'object' &&
		!Array.isArray(requestValue.headers)
			? { ...requestValue.headers }
			: {};
	const outboundHeaders = {};
	let contentType = null;
	let secretResolution = null;
	for (const [key, value] of Object.entries(rawHeaders)) {
		if (typeof value !== 'string') continue;
		const lower = key.toLowerCase();
		if (lower === 'content-type') {
			contentType = value;
			continue;
		}
		if (lower === __kodySecretResolutionHeader) {
			secretResolution = value;
			continue;
		}
		outboundHeaders[key] = value;
	}
	const headers = {
		'X-Kody-Gateway-Url': url,
		'X-Kody-Gateway-Method': method,
	};
	if (packageId) headers['X-Kody-Gateway-Package-Id'] = packageId;
	if (Object.keys(outboundHeaders).length > 0) {
		headers['X-Kody-Gateway-Headers'] = JSON.stringify(outboundHeaders);
	}
	if (contentType) headers['Content-Type'] = contentType;
	if (secretResolution) headers[__kodySecretResolutionHeader] = secretResolution;
	const body = Object.hasOwn(requestValue, 'body') ? requestValue.body : null;
	const init = {
		method: 'POST',
		headers,
	};
	const upper = method.toUpperCase();
	if (body != null && upper !== 'GET' && upper !== 'HEAD') {
		init.body = body;
		init.duplex = 'half';
	}
	if (requestValue.signal != null) init.signal = requestValue.signal;
	// The bridge answers with the origin's response. The gateway already
	// followed or held its redirects, so workerd must never follow a
	// Location from it (that would leave the hop with the hop's headers).
	init.redirect = 'manual';
	const signal = requestValue.signal ?? null;
	if (signal?.aborted) throw __kodyMarkAbort(signal.reason, false);
	let response;
	try {
		response = await __kodyBridge.gatewayFetch(init);
	} catch (error) {
		if (signal?.aborted || error?.name === 'AbortError') {
			throw __kodyMarkAbort(signal?.reason ?? error, true);
		}
		throw __kodyGatewayError(
			'gateway_failed',
			'The local Kody bridge failed during gatewayFetchStream (' +
				String(error?.name ?? 'Error') +
				'). The cause holds the bridge error.',
			true,
			undefined,
			error,
		);
	}
	const contentTypeHeader = response.headers.get('content-type') ?? '';
	const gatewayErrorCode = response.headers.get(__kodyGatewayErrorHeader);
	if (gatewayErrorCode) {
		throw await __kodyGatewayErrorFromResponse(response, gatewayErrorCode);
	}
	if (response.status === 413 && !contentTypeHeader.includes('application/json')) {
		await response.body?.cancel();
		throw __kodyGatewayError(
			'payload_too_large',
			'Request body exceeds the Worker upload limit of 104857600 bytes (100 MiB).',
			false,
			413,
		);
	}
	if (__kodyGatewayNullBodyStatuses.has(response.status)) {
		return new Response(null, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}
	return response;
}

function __kodyNamespace(path) {
	const label = '[KodyRuntime:' + path.join('.') + ']';
	return new Proxy(function () {}, {
		get(_target, property) {
			if (typeof property === 'symbol' || property === 'then' || property === 'toJSON') {
				return undefined;
			}
			if (property === 'toString' || property === 'inspect') return () => label;
			if (
				path.length === 1 &&
				path[0] === 'kody' &&
				property === 'gatewayFetchStream'
			) {
				return gatewayFetchStream;
			}
			return __kodyNamespace([...path, property]);
		},
		apply(_target, _thisArg, args) {
			if (path.length === 2 && path[0] === 'kody' && path[1] === 'secretJwtSign') {
				if (args[1]?.rawHandle === true) return __kodyCall(path, [args[0]]);
				return __kodyMintJwt(args[0], payload => __kodyCall(path, [payload]), fetch);
			}
			return __kodyCall(path, args);
		},
	});
}
`.trimStart();
}
function createLocalRuntimeModuleSource() {
  return `
import { AsyncLocalStorage } from 'node:async_hooks';

${localGatewayFetchStreamRuntimeSource({
    callUnavailableMessage: "kody:runtime is only available while a local execute run is in progress."
  })}

export const kody = __kodyNamespace(['kody']);

export const workflows = {
	create: async (input) => await __kodyCall(['workflows', 'create'], [input ?? {}]),
};

// Always null: there is no author-facing packages.invoke. Use a static
// kody:@scope/package/export import when the name is known, or import(specifier)
// when the name is data. In local runs, static kody:@ imports are resolved into
// the workerd module list via POST /v1/local-execute/package-graph (see
// local-package-graph.ts / kody-hq/kody#2808) \u2014 never a whole-module
// CapabilityProxy \u2192 kody.execute hop.
export const packages = null;

export function packageStorage() {
	throw new Error(
		'packageStorage() requires package provenance. Local package state is only reachable from package exports. ' +
			'Run kody execute --target mock --invoke <export> (or import the export).',
	);
}

export function readOnlyPackageStorage() {
	throw new Error(
		'readOnlyPackageStorage() requires package provenance. Local package state is only reachable from package exports. ' +
			'Run kody execute --target mock --invoke <export> (or import the export).',
	);
}

function __kodyPackageSecretsUnavailable() {
	throw new Error(
		'packageSecrets is not available in this execution context. It is bound for stamped saved-package modules and saved-package runtime contexts.',
	);
}

export const packageSecrets = {
	get: async () => __kodyPackageSecretsUnavailable(),
	has: async () => __kodyPackageSecretsUnavailable(),
};
export const packageContext = Object.freeze({});
export const email = null;
export const events = {
	dispatch: async () => {
		throw new Error(
			'events.dispatch requires package code: this code is not part of a saved package, so it has no package identity to emit as. Emit from a saved package that declares the topic in package.json#kody.emits (its jobs, exports, subscription handlers, or app), or call one of its exports that emits.',
		);
	},
};

const __kodyNullBodyStatuses = new Set([204, 205, 304]);

function __kodyBytesToBase64(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 1) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function __kodyBase64ToBytes(value) {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

async function __kodyBodyToBytes(body) {
	if (typeof body === 'string') {
		return new TextEncoder().encode(body);
	}
	if (body instanceof Uint8Array) return body;
	if (body instanceof ArrayBuffer) return new Uint8Array(body);
	if (ArrayBuffer.isView(body)) {
		return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
	}
	if (typeof Blob !== 'undefined' && body instanceof Blob) {
		return new Uint8Array(await body.arrayBuffer());
	}
	if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
		return new TextEncoder().encode(body.toString());
	}
	if (body && typeof body.getReader === 'function') {
		return new Uint8Array(await new Response(body).arrayBuffer());
	}
	if (typeof FormData !== 'undefined' && body instanceof FormData) {
		throw new Error(
			'Local execute createAuthenticatedFetch does not support FormData bodies yet; use Uint8Array, Blob, or string.',
		);
	}
	throw new Error(
		'Local execute createAuthenticatedFetch could not serialize the request body.',
	);
}

export async function createAuthenticatedFetch(providerName) {
	const name = String(providerName ?? '').trim();
	if (!name) {
		throw new Error('Integration name is required.');
	}
	return async (input, init) => {
		let url;
		let method = 'GET';
		let headers = {};
		let bodyBytes = null;
		if (typeof input === 'string' || input instanceof URL) {
			url = String(input);
			method = String(init?.method ?? 'GET');
			headers = Object.fromEntries(new Headers(init?.headers).entries());
			if (init?.body != null) {
				bodyBytes = await __kodyBodyToBytes(init.body);
			}
		} else {
			const merged = new Request(input, init);
			url = merged.url;
			method = merged.method;
			headers = Object.fromEntries(merged.headers.entries());
			if (method !== 'GET' && method !== 'HEAD') {
				bodyBytes = new Uint8Array(await merged.arrayBuffer());
			}
		}
		const result = await __kodyCall(['kody', 'authenticatedFetch'], [{
			providerName: name,
			request: {
				url,
				method,
				headers,
				...(bodyBytes != null
					? { bodyBase64: __kodyBytesToBase64(bodyBytes) }
					: {}),
			},
		}]);
		const bytes = __kodyBase64ToBytes(result.bodyBase64 ?? '');
		return new Response(
			__kodyNullBodyStatuses.has(result.status) ? null : bytes,
			{
				status: result.status,
				statusText: result.statusText,
				headers: result.headers,
			},
		);
	};
}

export const secretHeaders = {
	basic(input) {
		const usernameSecret = String(input?.usernameSecret ?? '').trim();
		const passwordSecret = String(input?.passwordSecret ?? '').trim();
		if (!usernameSecret || !passwordSecret) {
			throw new Error(
				'secretHeaders.basic requires usernameSecret and passwordSecret.',
			);
		}
		const scope =
			typeof input?.scope === 'string' && input.scope.trim()
				? input.scope.trim()
				: null;
		return scope
			? \`{{secret-basic:username=\${usernameSecret},password=\${passwordSecret}|scope=\${scope}}}\`
			: \`{{secret-basic:username=\${usernameSecret},password=\${passwordSecret}}}\`;
	},
};

${mintedClientSource}
export async function oauthClientCredentials(input) {
	return __kodyLocalGrant(input, args => __kodyCall(['kody', 'oauthClientCredentials'], [args ?? {}]), fetch);
}

// Scoped credential clients (ADR 0068): open/sign/callTool/refresh through
// CapabilityProxy \`kody.credentialClient*\`. Fetches carry only an opaque
// handle; origin's gateway places the credential. Secret values never enter
// local workerd \u2014 same security as hosted and the package-graph shim.
${credentialClientRuntimeSource}
const __kodyCredentialRuntime = __kodyCreateCredentialRuntime(
	(name, args) => __kodyCall(['kody', name], [args ?? {}]),
	undefined,
	{ reuseClients: true },
);
export const credential = __kodyCredentialRuntime.credential;
export const credentials = __kodyCredentialRuntime.credentials;

const __kodyRuntimeStorageSymbol = Symbol.for(${JSON.stringify(kodyRuntimeStorageSymbolDescription)});
const __globalAny = globalThis;
const __kodyRuntimeStorage =
	__globalAny[__kodyRuntimeStorageSymbol] ??
	(__globalAny[__kodyRuntimeStorageSymbol] = new AsyncLocalStorage());

export function hasScope(request, scope) {
	if (typeof scope !== 'string') return false;
	try {
		const raw = request?.headers?.get('X-Kody-Visitor');
		if (!raw) return false;
		const visitor = JSON.parse(raw);
		return (
			typeof visitor?.userId === 'string' &&
			visitor.userId.length > 0 &&
			Array.isArray(visitor.scopes) &&
			visitor.scopes.includes(scope)
		);
	} catch {
		return false;
	}
}
export function hasVisitorCredential(request, key) {
	return typeof key === 'string' && hasScope(request, \`need:\${key}\`);
}

const __kodyRuntimeDefault = Object.freeze({
	kody,
	hasScope,
	hasVisitorCredential,
	packageStorage,
	readOnlyPackageStorage,
	createAuthenticatedFetch,
	secretHeaders,
	oauthClientCredentials,
	credential,
	credentials,
	packageContext,
	packageSecrets,
	email,
	workflows,
	packages,
	events,
	realtime: ${unavailablePackageRealtimeRuntimeSource},
});
export default __kodyRuntimeDefault;
export const KodyRuntime = Object.freeze({ defaultValue: __kodyRuntimeDefault });

// Hosted runs put package-bound factories on the run store, and every
// inlined copy of the virtual runtime (and any module reading the shared
// store) resolves packageStorage, packageSecrets, and credential through
// them. The origin package-graph shim holds the signed bindings, so the store
// delegates to it: the wire still carries a binding, never a bare package id.
function __kodyLocalRuntimeStore(packageRuntime) {
	const storage = packageRuntime?.__kodyCreatePackageBoundStorage;
	const secrets = packageRuntime?.__kodyCreatePackageBoundSecrets;
	const credentialRuntime =
		packageRuntime?.__kodyCreatePackageBoundCredentialRuntime;
	if (
		typeof storage !== 'function' &&
		typeof secrets !== 'function' &&
		typeof credentialRuntime !== 'function'
	) {
		return __kodyRuntimeDefault;
	}
	return Object.freeze({
		...__kodyRuntimeDefault,
		...(typeof storage === 'function'
			? {
					__kodyPackageStorage: (packageId, options) =>
						storage(packageId, options)(),
				}
			: {}),
		...(typeof secrets === 'function'
			? { __kodyPackageSecrets: (packageId) => secrets(packageId) }
			: {}),
		...(typeof credentialRuntime === 'function'
			? {
					__kodyCredentialRuntimeFor: (packageId) =>
						credentialRuntime(packageId),
				}
			: {}),
	});
}

/** Enter the shared runtime ALS before evaluating user / package modules. */
export function __kodyRunInLocalRuntime(callback, packageRuntime) {
	return __kodyRuntimeStorage.run(
		__kodyLocalRuntimeStore(packageRuntime),
		callback,
	);
}
`.trimStart();
}
function createLocalEntrySource(input = {}) {
  const packageRuntimeImport = input.packageRuntimeModule ? `import * as __kodyPackageRuntime from ${JSON.stringify(input.packageRuntimeModule)};` : "const __kodyPackageRuntime = null;";
  const hostFsImport = input.hostFsModule ? `import { __kodyInstallHostFsBridge } from ${JSON.stringify(input.hostFsModule)};` : "";
  const hostFsInstall = input.hostFsModule ? "__kodyInstallHostFsBridge({ fetcher: env.KODY_BRIDGE, secret });" : "";
  const sideEffectImports = [...new Set(input.sideEffectModules ?? [])].filter((name) => typeof name === "string" && name.trim().length > 0).map((name) => `import ${JSON.stringify(name)};`).join("\n");
  const sideEffectBlock = sideEffectImports ? `${sideEffectImports}
` : "";
  return `
${sideEffectBlock}import {
	__kodyInstallLocalBridge,
	__kodyRunInLocalRuntime,
} from ${JSON.stringify(localWorkerModuleNames.runtime)};
${packageRuntimeImport}

${hostFsImport}
const __kodyRunSecretHeader = ${JSON.stringify(runSecretHeader)};
${localRuntimeCallSource}
${localRuntimeResultErrorSource}
let __kodyClaimed = false;

const __kodyNativeFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
	const response = await __kodyNativeFetch(...args);
	if (response.headers.get(${JSON.stringify(egressBlockedHeader)}) === '1') {
		throw new TypeError(await response.text());
	}
	return response;
};

function __kodyFormatLogArgs(args) {
	return args.map(String).join(' ');
}

export default {
	async fetch(request, env) {
		const secret = env.${runSecretEnvVar};
		if (__kodyClaimed || !secret || request.headers.get(__kodyRunSecretHeader) !== secret) {
			return new Response('Forbidden: missing run secret, or this one-shot run was already claimed. Only the kody process that started this workerd may call it.', { status: 403 });
		}
		__kodyClaimed = true;
		${hostFsInstall}
		const { params } = await request.json();
		__kodyInstallLocalBridge({
			call: (path, args) => __kodyCallLocalBridge(env.KODY_BRIDGE, secret, path, args),
			gatewayFetch: async (init) => {
				const headers = new Headers(init?.headers);
				headers.set(__kodyRunSecretHeader, secret);
				return await env.KODY_BRIDGE.fetch('http://kody-bridge/gateway-fetch', {
					...init,
					method: 'POST',
					headers,
				});
			},
		});
		const logs = [];
		const nativeConsole = globalThis.console;
		globalThis.console = {
			...nativeConsole,
			log: (...a) => { logs.push(__kodyFormatLogArgs(a)); },
			info: (...a) => { logs.push('[info] ' + __kodyFormatLogArgs(a)); },
			debug: (...a) => { logs.push('[debug] ' + __kodyFormatLogArgs(a)); },
			warn: (...a) => { logs.push('[warn] ' + __kodyFormatLogArgs(a)); },
			error: (...a) => { logs.push('[error] ' + __kodyFormatLogArgs(a)); },
		};
		try {
			// Evaluate user + stamped package modules inside the runtime ALS so
			// inlined optional exports capture callable helpers (cloud parity).
			const result = await __kodyRunInLocalRuntime(async () => {
				const module = await import(${JSON.stringify(`./${localWorkerModuleNames.user}`)});
				if (typeof module?.default !== 'function') {
					throw new Error('Kody execute modules must default export a function.');
				}
				return await module.default(params);
			}, __kodyPackageRuntime);
			return new Response(JSON.stringify({ result, logs }), {
				headers: { 'content-type': 'application/json' },
			});
		} catch (error) {
			return Response.json({ error: __kodyLocalResultError(error), logs });
		} finally {
			globalThis.console = nativeConsole;
		}
	},
};
`.trimStart();
}
function createWorkerdConfig(input) {
  const flags = localExecuteCompatibilityFlags.map((flag) => JSON.stringify(flag)).join(", ");
  const networkAllow = input.allowPrivateNetwork ? '["public", "private", "local"]' : '["public"]';
  const packageEntries = (input.packageModules ?? []).map(
    (module) => `    (name = ${JSON.stringify(module.name)}, ${module.wasm ? "wasm" : "esModule"} = embed ${JSON.stringify(module.file)}),`
  ).join("\n");
  const packageBlock = packageEntries ? `
${packageEntries}` : "";
  const certificates = input.trustedCertificates ?? extraTrustedCertificates();
  const trustedCertificates = certificates.length ? `, trustedCertificates = [${certificates.map((pem) => JSON.stringify(pem)).join(", ")}]` : "";
  const tlsOptions = `tlsOptions = (trustBrowserCas = true${trustedCertificates})`;
  const lanService = input.egress?.policy.lan?.length ? `
    (name = ${JSON.stringify(lanNetworkServiceName)}, network = (allow = ["public", "private", "local"], ${tlsOptions})),` : "";
  const egressService = input.egress ? `
    (name = "egress-gate", worker = (modules = [(name = ${JSON.stringify(egressGateModuleName)}, esModule = embed ${JSON.stringify(input.egress.gateFile)})], compatibilityDate = ${JSON.stringify(localExecuteCompatibilityDate)}, globalOutbound = "internet", bindings = [(name = "KODY_EGRESS_POLICY", json = ${JSON.stringify(JSON.stringify(input.egress.policy))}), (name = "KODY_BRIDGE", service = "kody-bridge"),${input.egress.policy.lan?.length ? ` (name = "KODY_LAN", service = ${JSON.stringify(lanNetworkServiceName)}),` : ""} (name = "KODY_RUN_SECRET", fromEnvironment = ${JSON.stringify(runSecretEnvVar)}), (name = "KODY_BRIDGE_SECRET_HEADER", text = ${JSON.stringify(runSecretHeader)})])),` : "";
  const runtimeFlatAliasFile = localWorkerModuleNames.runtimeFlatAlias;
  const runtimeFlatAlias = `    (name = ${JSON.stringify(localWorkerModuleNames.runtimeFlatAlias)}, esModule = embed ${JSON.stringify(runtimeFlatAliasFile)}),`;
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .kodyWorker),
    (name = "kody-bridge", external = (address = "127.0.0.1:${input.bridgePort}", http = ())),
    (name = "internet", network = (allow = ${networkAllow}, ${tlsOptions})),${lanService}${egressService}
  ],
  sockets = [ (name = "http", address = "127.0.0.1:0", http = (), service = "main") ],
);

const kodyWorker :Workerd.Worker = (
  modules = [
    (name = ${JSON.stringify(localWorkerModuleNames.entry)}, esModule = embed ${JSON.stringify(input.files.entry)}),
    (name = ${JSON.stringify(localWorkerModuleNames.user)}, esModule = embed ${JSON.stringify(input.files.user)}),
    (name = ${JSON.stringify(localWorkerModuleNames.runtime)}, esModule = embed ${JSON.stringify(input.files.runtime)}),
${runtimeFlatAlias}${packageBlock}
  ],
  compatibilityDate = ${JSON.stringify(localExecuteCompatibilityDate)},
  compatibilityFlags = [${flags}],
  globalOutbound = ${JSON.stringify(input.egress ? "egress-gate" : "internet")},
  bindings = [
    (name = "KODY_BRIDGE", service = "kody-bridge"),
    (name = ${JSON.stringify(runSecretEnvVar)}, fromEnvironment = ${JSON.stringify(runSecretEnvVar)}),
  ],
);
`;
}

// src/local-package-graph-wasm.ts
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
var localPackageWasmPath = "v1/local-execute/package-wasm";
var packageWasmGrantHeader = "kody-package-wasm-grant";
function sha256Hex2(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
async function loadPackageGraphWasm(input) {
  const cacheDir = join(input.cacheDir ?? userCacheDir(), "wasm");
  const loaded = /* @__PURE__ */ new Map();
  const load = async (ref) => {
    if (ref.base64 !== void 0) {
      return checked(ref, new Uint8Array(Buffer.from(ref.base64, "base64")));
    }
    const cachePath = join(cacheDir, `${ref.sha256}.wasm`);
    const cached = await readFile(cachePath).catch(() => null);
    if (cached && sha256Hex2(cached) === ref.sha256)
      return new Uint8Array(cached);
    if (!ref.grant) {
      throw new Error(
        `Kody package-graph module ${JSON.stringify(ref.name)} has neither WebAssembly bytes nor a grant to fetch them.`
      );
    }
    const url = capabilityProxyUrl(
      input.apiUrl,
      `${localPackageWasmPath}/${ref.sha256}`
    );
    const response = await (input.fetchFn ?? fetch)(url, {
      signal: input.signal,
      redirect: "error",
      headers: { ...cliApiHeaders(), [packageWasmGrantHeader]: ref.grant }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw Object.assign(
        new Error(
          `Could not download WebAssembly module ${ref.sha256} (${response.status}): ${text}`
        ),
        { rateLimit: readRateLimit(response, parseJson(text)) }
      );
    }
    const bytes = checked(ref, new Uint8Array(await response.arrayBuffer()));
    await mkdir(cacheDir, { recursive: true, mode: 448 });
    const temporary = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, bytes, { mode: 384 });
    await rename(temporary, cachePath);
    return bytes;
  };
  return await Promise.all(
    input.refs.map(async (ref) => {
      let pending = loaded.get(ref.sha256);
      if (!pending) {
        pending = load(ref);
        loaded.set(ref.sha256, pending);
      }
      return { name: ref.name, wasm: await pending };
    })
  );
}
function checked(ref, bytes) {
  if (bytes.byteLength !== ref.byteSize || sha256Hex2(bytes) !== ref.sha256) {
    throw new Error(
      `WebAssembly module ${ref.sha256} for ${JSON.stringify(ref.name)} failed its integrity check.`
    );
  }
  return bytes;
}

// src/local-package-graph.ts
var esModuleLexerReady = init();
var packageGraphClientCapabilitiesHeader = "x-kody-client-capabilities";
var packageGraphClientCapabilities = "esm-modules, wasm-modules";
var localPackageGraphPath = "v1/local-execute/package-graph";
var localPackageGraphPlatformIssueUrl = "https://github.com/kody-hq/kody/issues/2808";
var packageGraphInlineCodePreferImportsChars = 4e5;
function synthesizePackageGraphEntry(imports) {
  const unique = [...new Set(imports)].sort(
    (left, right) => left.localeCompare(right)
  );
  if (unique.length === 0) {
    return "export default async function main() {}\n";
  }
  const lines = unique.map((specifier) => `import ${JSON.stringify(specifier)}`);
  return `${lines.join("\n")}
export default async function main() {}
`;
}
function bundledWasmPackageModules(importerName, wasmModules) {
  const slash = importerName.lastIndexOf("/");
  const dir = slash === -1 ? "" : importerName.slice(0, slash + 1);
  return wasmModules.map((module) => ({
    name: `${dir}${bundledWasmModulePath(module.sha256)}`,
    wasm: module.bytes
  }));
}
var packageRuntimeModulePrefix = ".__kody_virtual__/package-runtime";
function decodePathKey(value) {
  const bytes = value.match(/[0-9a-f]{2}/gi);
  if (!bytes || bytes.join("") !== value) return null;
  try {
    return new TextDecoder().decode(
      new Uint8Array(bytes.map((byte) => Number.parseInt(byte, 16)))
    );
  } catch {
    return null;
  }
}
function encodePathKey(value) {
  return Array.from(
    new TextEncoder().encode(value),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");
}
function parsePackageRuntimeModulePathPackageId(modulePath) {
  const normalized = modulePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const prefix = `${packageRuntimeModulePrefix}/`;
  const isPackageRuntimePath = normalized.startsWith(prefix) || normalized.includes(`/${prefix}`);
  if (!isPackageRuntimePath) return null;
  const fileName = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (!fileName.endsWith(".js")) return null;
  return decodePathKey(fileName.slice(0, -".js".length));
}
function packageRuntimeFacadeImportSpecifier(packageId) {
  return `/${packageRuntimeModulePrefix}/${encodePathKey(packageId)}.js`;
}
function resolvePackageRuntimeFacadeImportSpecifier(graph, packageId) {
  let best = null;
  for (const module of graph.modules) {
    if (parsePackageRuntimeModulePathPackageId(module.name) !== packageId) {
      continue;
    }
    const specifier = module.name.startsWith("/") ? module.name : `/${module.name}`;
    if (best === null || specifier.length < best.length) {
      best = specifier;
    }
  }
  return best;
}
async function rewriteLocalModulesToPackageFacades(graph) {
  const packageIdsByImport = graph.packageIdsByImport ?? {};
  if (Object.keys(packageIdsByImport).length === 0) {
    return graph;
  }
  const flatAlias = localWorkerModuleNames.runtimeFlatAlias;
  const flatAliasAbsolute = `/${flatAlias}`;
  const modules = [];
  for (const module of graph.modules) {
    if (!module.name.startsWith("kody:@") || module.wasm !== void 0) {
      modules.push(module);
      continue;
    }
    const packageId = packageIdsByImport[module.name];
    if (!packageId) {
      modules.push(module);
      continue;
    }
    const facadeSpecifier = resolvePackageRuntimeFacadeImportSpecifier(
      graph,
      packageId
    );
    if (!facadeSpecifier) {
      modules.push(module);
      continue;
    }
    const rewritten = await rewriteRuntimeAliasImports(
      module.esModule,
      flatAlias,
      flatAliasAbsolute,
      facadeSpecifier
    );
    modules.push(
      rewritten === module.esModule ? module : { name: module.name, esModule: rewritten }
    );
  }
  return { ...graph, modules };
}
async function rewriteRuntimeAliasImports(esModule, flatAlias, flatAliasAbsolute, facadeSpecifier) {
  await esModuleLexerReady;
  const edits = parseModuleImports(esModule).filter((im) => typeof im.specifier === "string").map((im) => {
    const specifier = im.specifier;
    if (specifier !== flatAlias && specifier !== flatAliasAbsolute) {
      return null;
    }
    return { start: im.start, end: im.end, facadeSpecifier };
  }).filter(
    (edit) => edit !== null
  ).sort((a, b) => b.start - a.start);
  if (edits.length === 0) return esModule;
  let out = esModule;
  for (const edit of edits) {
    const raw = esModule.slice(edit.start, edit.end);
    const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0] : null;
    const replacement = quote ? `${quote}${edit.facadeSpecifier}${quote}` : edit.facadeSpecifier;
    out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`;
  }
  return out;
}
function isTypeOnlyImport(im) {
  if (im.type === "dynamic") return im.probablyTypeOnly === true;
  return im.typeOnly === true;
}
function parseModuleImports(code) {
  try {
    return parse(code)[0];
  } catch {
    return [];
  }
}
async function listSavedPackageImports(code) {
  await esModuleLexerReady;
  const imports = parseModuleImports(code);
  const found = /* @__PURE__ */ new Set();
  for (const im of imports) {
    if (isTypeOnlyImport(im)) continue;
    const specifier = im.specifier;
    if (typeof specifier === "string" && specifier.startsWith("kody:@")) {
      found.add(specifier);
    }
  }
  return [...found];
}
async function hasSavedPackageImports(code) {
  return (await listSavedPackageImports(code)).length > 0;
}
async function hasLiteralDynamicSavedPackageImports(code) {
  await esModuleLexerReady;
  return parseModuleImports(code).some((im) => {
    if (im.type !== "dynamic" || im.probablyTypeOnly) return false;
    return typeof im.specifier === "string" && im.specifier.startsWith("kody:@");
  });
}
function flatAliasForBareKodyBuiltin(specifier) {
  if (!specifier.startsWith("kody:") || specifier.startsWith("kody:@"))
    return null;
  if (specifier === localWorkerModuleNames.runtime) {
    return localWorkerModuleNames.runtimeFlatAlias;
  }
  const name = specifier.slice("kody:".length);
  if (!name || /[/\\]/.test(name)) return null;
  return `.__kody_builtin__${name}.js`;
}
function needsWorkerdAbsoluteImportPrefix(specifier) {
  if (specifier.startsWith("/")) return false;
  if (specifier.startsWith("kody:@")) return true;
  if (specifier === localWorkerModuleNames.runtimeFlatAlias) return true;
  if (specifier.startsWith(".__kody_builtin__") && specifier.endsWith(".js")) {
    return true;
  }
  return false;
}
async function absolutizeWorkerdPackageImports(esModule) {
  await esModuleLexerReady;
  const edits = parseModuleImports(esModule).filter((im) => typeof im.specifier === "string").map((im) => {
    const specifier = im.specifier;
    if (!needsWorkerdAbsoluteImportPrefix(specifier)) return null;
    return { start: im.start, end: im.end, absolute: `/${specifier}` };
  }).filter(
    (edit) => edit !== null
  ).sort((a, b) => b.start - a.start);
  let out = esModule;
  for (const edit of edits) {
    const raw = esModule.slice(edit.start, edit.end);
    const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0] : null;
    const replacement = quote ? `${quote}${edit.absolute}${quote}` : edit.absolute;
    out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`;
  }
  return out;
}
async function rewriteBareKodyBuiltinImports(esModule) {
  await esModuleLexerReady;
  const edits = parseModuleImports(esModule).filter((im) => typeof im.specifier === "string").map((im) => {
    const specifier = im.specifier;
    const alias = flatAliasForBareKodyBuiltin(specifier);
    if (!alias) return null;
    return { start: im.start, end: im.end, alias };
  }).filter(
    (edit) => edit !== null
  ).sort((a, b) => b.start - a.start);
  let out = esModule;
  for (const edit of edits) {
    const raw = esModule.slice(edit.start, edit.end);
    const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0] : null;
    const replacement = quote ? `${quote}${edit.alias}${quote}` : edit.alias;
    out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`;
  }
  return out;
}
var LocalPackageGraphError = class extends Error {
  status;
  code;
  details;
  rateLimit;
  sent;
  constructor(message, options = {}) {
    super(message);
    this.name = "LocalPackageGraphError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.details = options.details ?? null;
    this.rateLimit = options.rateLimit;
    if (options.sent !== void 0) this.sent = options.sent;
  }
};
var localExecutePackageCheckoutDocsUrl = "https://kody.codes/docs/local-execute#running-from-a-package-checkout";
function packageGraphErrorToolResult(error) {
  return {
    isError: true,
    content: [{ type: "text", text: error.message }],
    structuredContent: {
      error: {
        code: error.code ?? "package_graph_failed",
        message: error.message,
        phase: "package_graph",
        moduleRan: false,
        ...error.status !== null ? { status: error.status } : {},
        ...error.sent !== void 0 ? { sent: error.sent } : {},
        ...error.details,
        ...error.rateLimit
      }
    }
  };
}
var localExecuteGatewayFetchShimModuleName = ".__kody_virtual__/runtime.js";
function backfillLocalExecuteRuntimeShimSharedExports(esModule) {
  if (/\bexport\s+function\s+hasScope\b/.test(esModule) || /\bexport\s+\{[^}]*\bhasScope\b/.test(esModule)) {
    return esModule;
  }
  const sharedHelpers = `
export function hasScope(request, scope) {
	if (typeof scope !== 'string') return false;
	try {
		const raw = request?.headers?.get('X-Kody-Visitor');
		if (!raw) return false;
		const visitor = JSON.parse(raw);
		return (
			typeof visitor?.userId === 'string' &&
			visitor.userId.length > 0 &&
			Array.isArray(visitor.scopes) &&
			visitor.scopes.includes(scope)
		);
	} catch {
		return false;
	}
}
export function hasVisitorCredential(request, key) {
	return typeof key === 'string' && hasScope(request, \`need:\${key}\`);
}
`;
  return `${esModule.trimEnd()}
${sharedHelpers}`;
}
async function writePackageModuleFiles(workDir, graph, writeFile2, joinPath) {
  const written = [];
  const names = /* @__PURE__ */ new Set();
  for (const [index, module] of graph.modules.entries()) {
    if (names.has(module.name)) continue;
    names.add(module.name);
    if (module.wasm !== void 0) {
      const file2 = `pkg-${index}.wasm`;
      await writeFile2(joinPath(workDir, file2), module.wasm);
      written.push({ name: module.name, file: file2, wasm: true });
      continue;
    }
    const file = `pkg-${index}.js`;
    const source = module.name === localExecuteGatewayFetchShimModuleName ? backfillLocalExecuteRuntimeShimSharedExports(module.esModule) : module.esModule;
    await writeFile2(joinPath(workDir, file), source);
    written.push({ name: module.name, file });
  }
  return written;
}
async function resolveLocalPackageGraph(input) {
  const imports = await listSavedPackageImports(input.code);
  if (input.depResolve && imports.length === 0 && !await hasLiteralDynamicSavedPackageImports(input.code)) {
    return {
      modules: [],
      imports: [],
      packageBindings: {},
      packageIdsByImport: {}
    };
  }
  let localModules = [];
  let unresolved = imports;
  const {
    mergePackageGraphs,
    resolveLocalPackageModules,
    tryLoadSelfManifest
  } = await import("./mock-local-deps-GIJQFBH6.js");
  if (imports.length > 0 && input.packageRoot) {
    const selfManifest = await tryLoadSelfManifest(input.packageRoot);
    const local = await resolveLocalPackageModules({
      code: input.code,
      packageRoot: input.packageRoot,
      selfManifest,
      onStatus: input.onStatus
    });
    localModules = local.modules;
    unresolved = local.unresolved;
    if (unresolved.length === 0 && input.depResolve === void 0 && isLikelyMockBearer(input.token)) {
      return {
        modules: localModules,
        imports,
        packageBindings: {},
        packageIdsByImport: {}
      };
    }
  }
  if (unresolved.length > 0 && !input.depResolve && isLikelyMockBearer(input.token)) {
    throw new LocalPackageGraphError(
      `kody:@ dependencies need published package-graph while --target mock keeps storage/credentials local. Map them in .kody/deps.json (or package.json#kody.localDeps), keep them in this package's exports, or log in (\`kody login\` / \`kody auth bootstrap\`) / set KODY_API_TOKEN so the CLI can fetch dependency source from prod. Unresolved: ${unresolved.join(", ")}`,
      { code: "mock_package_deps_need_auth" }
    );
  }
  const client = input.depResolve ? {
    apiUrl: input.depResolve.apiUrl,
    token: input.depResolve.token,
    fetchFn: input.depResolve.fetchFn ?? input.fetchFn,
    ...input.depResolve.org ? { org: input.depResolve.org } : {}
  } : {
    apiUrl: input.apiUrl,
    token: input.token,
    fetchFn: input.fetchFn,
    ...input.org ? { org: input.org } : {}
  };
  if (input.depResolve && unresolved.length > 0) {
    input.onStatus?.(
      `Resolving ${unresolved.length} kody:@ dependenc${unresolved.length === 1 ? "y" : "ies"} from published package-graph (mock keeps storage/credentials local)\u2026`
    );
  }
  const localOnlyFallback = localModules.length > 0 && unresolved.length === 0 && input.depResolve !== void 0 ? {
    modules: localModules,
    imports,
    packageBindings: {},
    packageIdsByImport: {}
  } : null;
  let published;
  try {
    published = await fetchLocalPackageGraph({
      ...client,
      code: input.code,
      conversationId: input.conversationId,
      ...localModules.length > 0 ? { requiredImports: unresolved } : input.cached ? { cached: input.cached } : {}
    });
  } catch (error) {
    if (localOnlyFallback) {
      input.onStatus?.(
        "Package bindings unavailable; continuing with local modules unbound."
      );
      return localOnlyFallback;
    }
    throw error;
  }
  if (localModules.length === 0) return published;
  const withLocalBindings = await probeLocalPackageBindings({
    ...client,
    conversationId: input.conversationId,
    localModules,
    published
  });
  return rewriteLocalModulesToPackageFacades(
    mergePackageGraphs(localModules, withLocalBindings)
  );
}
async function probeLocalPackageBindings(input) {
  const knownIds = input.published.packageIdsByImport ?? {};
  const probeImports = [
    ...new Set(
      input.localModules.map((module) => module.name).filter(
        (name) => name.startsWith("kody:@") && knownIds[name] === void 0
      )
    )
  ];
  if (probeImports.length === 0) return input.published;
  let merged = input.published;
  for (const specifier of probeImports) {
    try {
      const probed = await fetchLocalPackageGraph({
        apiUrl: input.apiUrl,
        token: input.token,
        code: synthesizePackageGraphEntry([specifier]),
        requiredImports: [specifier],
        ...input.org ? { org: input.org } : {},
        ...input.fetchFn ? { fetchFn: input.fetchFn } : {},
        ...input.conversationId !== void 0 ? { conversationId: input.conversationId } : {},
        ...input.signal ? { signal: input.signal } : {}
      });
      merged = mergePackageGraphBindings(merged, probed);
    } catch (error) {
      if (!isPackageGraphResolutionError(error)) throw error;
    }
  }
  return embedMergedBindingsInPrimaryShim(merged);
}
function mergePackageGraphBindings(base, probed) {
  const byName = /* @__PURE__ */ new Map();
  for (const module of base.modules) byName.set(module.name, module);
  for (const module of probed.modules) {
    if (module.name.startsWith("kody:@")) continue;
    if (isLocalExecuteGatewayFetchShimModuleName(module.name)) continue;
    if (isRootPackageRuntimeFacadeModuleName(module.name)) {
      byName.set(module.name, module);
    }
  }
  return {
    modules: [...byName.values()],
    imports: base.imports,
    packageBindings: {
      ...base.packageBindings,
      ...probed.packageBindings
    },
    packageIdsByImport: {
      ...base.packageIdsByImport,
      ...probed.packageIdsByImport
    }
  };
}
function isLocalExecuteGatewayFetchShimModuleName(moduleName) {
  if (moduleName === localExecuteGatewayFetchShimModuleName) return true;
  return moduleName.endsWith(`/${localExecuteGatewayFetchShimModuleName}`) || moduleName.includes(`/${localExecuteGatewayFetchShimModuleName}/`);
}
function isRootPackageRuntimeFacadeModuleName(moduleName) {
  const normalized = moduleName.replace(/\\/g, "/").replace(/^\/+/, "");
  const prefix = `${packageRuntimeModulePrefix}/`;
  if (!normalized.startsWith(prefix) || !normalized.endsWith(".js")) {
    return false;
  }
  const rest = normalized.slice(prefix.length, -".js".length);
  return rest.length > 0 && !rest.includes("/");
}
function embedMergedBindingsInPrimaryShim(graph) {
  const packageBindings = graph.packageBindings ?? {};
  if (Object.keys(packageBindings).length === 0) return graph;
  const modules = graph.modules.map((module) => {
    if (!isLocalExecuteGatewayFetchShimModuleName(module.name) || module.wasm !== void 0) {
      return module;
    }
    const rewritten = rewritePackageBindingsLiteral(
      module.esModule,
      packageBindings
    );
    return rewritten === module.esModule ? module : { name: module.name, esModule: rewritten };
  });
  return { ...graph, modules };
}
var packageBindingsLiteralPattern = /const __kodyPackageBindings = \{[\s\S]*?\n\};/;
function createPackageBindingsLiteral(bindings) {
  const entries = Object.entries(bindings).filter(
    ([packageId, binding]) => packageId && packageId !== "__proto__" && typeof binding === "string" && binding
  ).sort(([left], [right]) => left.localeCompare(right)).map(
    ([packageId, binding]) => `	${JSON.stringify(packageId)}: ${JSON.stringify(binding)},`
  );
  return `{
	__proto__: null,
${entries.join("\n")}${entries.length ? "\n" : ""}}`;
}
function rewritePackageBindingsLiteral(esModule, bindings) {
  if (!packageBindingsLiteralPattern.test(esModule)) return esModule;
  return esModule.replace(
    packageBindingsLiteralPattern,
    `const __kodyPackageBindings = ${createPackageBindingsLiteral(bindings)};`
  );
}
function isPackageGraphResolutionError(error) {
  if (!(error instanceof LocalPackageGraphError)) return false;
  if (error.code === "package_graph_too_large" || error.code === "package_graph_resource_limit") {
    return false;
  }
  return error.code === "package_import_unresolved" || error.code === "package_import_unpublished" || error.code === "incomplete_package_graph" || error.code === "not_found" || error.status === 400 || error.status === 404 || error.status === 422;
}
function isLikelyMockBearer(token) {
  return token === "mock" || token.startsWith("kody_mock_");
}
async function fetchLocalPackageGraph(input) {
  assertTokenSafeApiUrl(input.apiUrl);
  const imports = await listSavedPackageImports(input.code);
  const required = input.requiredImports ?? imports;
  if (await hasLiteralDynamicSavedPackageImports(input.code)) {
    throw new LocalPackageGraphError(
      `Local execute cannot bind literal dynamic import("kody:@\u2026") yet \u2014 use a static import, or wait for runtime package resolution (${localPackageGraphPlatformIssueUrl}).`,
      { code: "unsupported_dynamic_package_import" }
    );
  }
  const url = capabilityProxyUrl(input.apiUrl, localPackageGraphPath);
  if (input.org) url.searchParams.set("org", input.org);
  const fetchFn = input.fetchFn ?? fetch;
  const requestCode = synthesizePackageGraphEntry(required);
  let response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      redirect: "error",
      signal: input.signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${input.token}`,
        ...cliApiHeaders(),
        [packageGraphClientCapabilitiesHeader]: packageGraphClientCapabilities
      },
      body: JSON.stringify({
        code: requestCode,
        imports: required,
        ...input.conversationId !== void 0 ? { conversationId: input.conversationId } : {},
        ...input.cached?.revision ? { knownRevision: input.cached.revision } : {}
      })
    });
  } catch (error) {
    throw new LocalPackageGraphError(
      formatUnreachableApiMessage({ origin: url.origin, error }),
      { sent: requestSentStatus(error) }
    );
  }
  const body = await readJson(response);
  if (response.status === 400 && input.cached?.revision && JSON.stringify(body).includes("knownRevision")) {
    return await fetchLocalPackageGraph({ ...input, cached: void 0 });
  }
  if (!response.ok) {
    throw describePackageGraphFailure(
      response,
      body,
      url,
      required,
      input.token
    );
  }
  const parsed = parsePackageGraphBody(body, required);
  const { wasmRefs } = parsed;
  const cached = input.cached;
  const graph = parsed.unchanged && cached && parsed.graph.revision === cached.revision ? reuseCachedPackageGraph(cached, parsed.graph) : parsed.graph;
  if (wasmRefs.length > 0) {
    try {
      graph.modules.push(
        ...await loadPackageGraphWasm({
          refs: wasmRefs,
          apiUrl: input.apiUrl,
          fetchFn,
          ...input.signal ? { signal: input.signal } : {}
        })
      );
    } catch (error) {
      const rateLimit = rateLimitOf(error);
      throw new LocalPackageGraphError(
        error instanceof Error ? error.message : String(error),
        rateLimit ? { status: 429, code: "rate_limited", rateLimit } : { code: "invalid_package_graph" }
      );
    }
  }
  const missing = required.filter(
    (specifier) => !graph.modules.some((module) => module.name === specifier)
  );
  if (missing.length > 0) {
    throw new LocalPackageGraphError(
      `Your module never ran: Kody's package-graph response omitted modules for ${missing.join(", ")}, so local execute stopped before starting the module. This is a package resolution problem, not an auth problem \u2014 your credentials were accepted. Workarounds: inside a package checkout, import your own package's files with relative imports instead of \`kody:@\u2026\`; to test the published exports, run the entry from outside the checkout. See ${localExecutePackageCheckoutDocsUrl} and ${localPackageGraphPlatformIssueUrl}.`,
      { code: "incomplete_package_graph", details: { missing } }
    );
  }
  return graph;
}
function reuseCachedPackageGraph(cached, fresh) {
  const freshNames = new Set(fresh.modules.map((module) => module.name));
  return {
    ...fresh,
    modules: [
      ...cached.modules.filter((module) => !freshNames.has(module.name)),
      ...fresh.modules
    ],
    reused: true
  };
}
function parsePackageGraphBody(body, imports) {
  if (!isRecord(body) || !Array.isArray(body.modules)) {
    throw new LocalPackageGraphError(
      `Kody package-graph response was missing a modules array. ${localPackageGraphPlatformIssueUrl}`,
      { code: "invalid_package_graph" }
    );
  }
  const modules = [];
  const wasmRefs = [];
  for (const entry of body.modules) {
    if (!isRecord(entry) || typeof entry.name !== "string" || !entry.name.trim()) {
      throw new LocalPackageGraphError(
        `Kody package-graph response included a module without a name. ${localPackageGraphPlatformIssueUrl}`,
        { code: "invalid_package_graph" }
      );
    }
    if (entry.wasm !== void 0) {
      const wasm = entry.wasm;
      if (!isRecord(wasm) || typeof wasm.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(wasm.sha256) || typeof wasm.byteSize !== "number" || wasm.base64 !== void 0 && typeof wasm.base64 !== "string" || wasm.grant !== void 0 && typeof wasm.grant !== "string") {
        throw new LocalPackageGraphError(
          `Kody package-graph module ${JSON.stringify(entry.name)} has a malformed wasm entry. ${localPackageGraphPlatformIssueUrl}`,
          { code: "invalid_package_graph" }
        );
      }
      wasmRefs.push({
        name: entry.name,
        sha256: wasm.sha256,
        byteSize: wasm.byteSize,
        ...typeof wasm.base64 === "string" ? { base64: wasm.base64 } : {},
        ...typeof wasm.grant === "string" ? { grant: wasm.grant } : {}
      });
      continue;
    }
    const esModule = typeof entry.esModule === "string" ? entry.esModule : typeof entry.source === "string" ? entry.source : typeof entry.js === "string" ? entry.js : null;
    if (esModule === null) {
      throw new LocalPackageGraphError(
        `Kody package-graph module ${JSON.stringify(entry.name)} was missing esModule source. ${localPackageGraphPlatformIssueUrl}`,
        { code: "invalid_package_graph" }
      );
    }
    modules.push({ name: entry.name, esModule });
  }
  const reportedImports = Array.isArray(body.imports) ? body.imports.filter((value) => typeof value === "string") : imports;
  const packageBindings = parseStringRecord(body.packageBindings);
  const packageIdsByImport = parseStringRecord(body.packageIdsByImport);
  return {
    graph: {
      modules,
      imports: reportedImports,
      packageBindings,
      packageIdsByImport,
      ...typeof body.revision === "string" ? { revision: body.revision } : {}
    },
    wasmRefs,
    unchanged: body.unchanged === true
  };
}
function parseStringRecord(value) {
  if (!isRecord(value)) return {};
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!key || key === "__proto__") continue;
    if (typeof entry === "string" && entry) out[key] = entry;
  }
  return out;
}
function describePackageGraphFailure(response, body, url, imports, token) {
  const { status } = response;
  const failure = readErrorBody(body);
  const code = failure?.code ?? null;
  const detail = failure?.message ? ` Server said: ${failure.message}` : "";
  const importList = imports.join(", ");
  if (status === 429) {
    return new LocalPackageGraphError(
      appendEdgeRateLimitHeaders(
        failure?.message || `Kody package-graph request failed with HTTP ${status} (${url.pathname}).`,
        response.headers
      ),
      { status, code, rateLimit: readRateLimit(response, body) }
    );
  }
  if (status === 404) {
    return new LocalPackageGraphError(
      `Local execute cannot resolve saved package imports (${importList}): Kody has no package-graph endpoint at ${url.pathname} yet. The CLI will not silently fall back to cloud kody.execute. Platform work: ${localPackageGraphPlatformIssueUrl}.${detail}`,
      { status, code: code ?? "not_found" }
    );
  }
  if (code === "execution_context_lease_invalid") {
    return new LocalPackageGraphError(
      failure?.message ?? `Execution context hop lease was rejected with HTTP ${status} (${url.pathname}).`,
      { status, code }
    );
  }
  if (status === 401) {
    const message = isScopedApiToken(token) ? rejectedApiTokenMessage(detail) : `${rejectedOauthBearerMessage()}${detail}`;
    return new LocalPackageGraphError(message, { status, code });
  }
  if (code === "feature_disabled") {
    return new LocalPackageGraphError(`${featureDisabledMessage()}${detail}`, {
      status,
      code
    });
  }
  const profileDenial = profileDenialMessage({
    code,
    body,
    serverMessage: failure?.message
  });
  if (profileDenial) {
    return new LocalPackageGraphError(profileDenial, { status, code });
  }
  if (code === "insufficient_scope") {
    return new LocalPackageGraphError(
      `${insufficientScopeMessage({
        ...readInsufficientScopeDetails(body),
        currentLifetime: currentStoredTokenLifetimeAlias(url.origin),
        localExecute: true
      })}${detail}`,
      { status, code }
    );
  }
  if (status === 403) {
    return new LocalPackageGraphError(
      capabilityProxyForbiddenMessage({
        code,
        serverMessage: failure?.message
      }),
      { status, code }
    );
  }
  if (code === "package_import_unresolved" || code === "not_found" || status === 400 || status === 422) {
    return new LocalPackageGraphError(
      failure?.message ?? `Could not resolve saved package import(s) for local bundling (${importList}).${detail}`,
      { status, code, details: failure?.details ?? null }
    );
  }
  return new LocalPackageGraphError(
    failure?.message ?? `Kody package-graph request failed with HTTP ${status} (${url.pathname}).${detail}`,
    { status, code }
  );
}
async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
function readErrorBody(body) {
  if (!isRecord(body) || body.error == null) return null;
  const { error } = body;
  if (typeof error === "string") return { code: null, message: error };
  if (isRecord(error)) {
    const code = typeof error.code === "string" ? error.code : null;
    const message = typeof error.message === "string" ? error.message : code ?? JSON.stringify(error);
    return {
      code,
      message: preferActionableInvalidParametersMessage(error, message),
      ...isRecord(error.details) ? { details: error.details } : {}
    };
  }
  return { code: null, message: String(error) };
}
function preferActionableInvalidParametersMessage(error, message) {
  if (message !== "Invalid parameters.") return message;
  const details = error.details;
  const issues = isRecord(details) && Array.isArray(details.issues) ? details.issues : null;
  if (issues === null || issues.length === 0) return message;
  const issueMessages = issues.filter(isRecord).map(
    (issue) => typeof issue.message === "string" ? issue.message.trim() : ""
  ).filter((text) => text.length > 0);
  if (issueMessages.length === 0) return message;
  const sizeIssue = issueMessages.find(
    (text) => /UTF-8 bytes|the maximum is|too large|maxLength|maximum/i.test(text)
  );
  return sizeIssue ?? issueMessages.join("; ");
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export {
  mintedClientSource,
  credentialClientRuntimeSource,
  certErrorCode,
  certErrorMessage,
  tlsFailureMessage,
  localRuntimeCallSource,
  localRuntimeResultErrorSource,
  localWorkerModuleNames,
  runSecretHeader,
  runSecretEnvVar,
  kodyRuntimeStorageSymbolDescription,
  createRuntimeFlatAliasSource,
  localGatewayFetchStreamRuntimeSource,
  createLocalRuntimeModuleSource,
  createLocalEntrySource,
  createWorkerdConfig,
  createWasmModulesBundlePlugin,
  clientWasmAssetName,
  createWasmUrlBundlePlugin,
  parse,
  init,
  packageGraphClientCapabilitiesHeader,
  packageGraphClientCapabilities,
  localPackageGraphPath,
  localPackageGraphPlatformIssueUrl,
  packageGraphInlineCodePreferImportsChars,
  synthesizePackageGraphEntry,
  bundledWasmPackageModules,
  packageRuntimeModulePrefix,
  encodePathKey,
  packageRuntimeFacadeImportSpecifier,
  resolvePackageRuntimeFacadeImportSpecifier,
  rewriteLocalModulesToPackageFacades,
  listSavedPackageImports,
  hasSavedPackageImports,
  hasLiteralDynamicSavedPackageImports,
  needsWorkerdAbsoluteImportPrefix,
  absolutizeWorkerdPackageImports,
  rewriteBareKodyBuiltinImports,
  LocalPackageGraphError,
  packageGraphErrorToolResult,
  localExecuteGatewayFetchShimModuleName,
  writePackageModuleFiles,
  resolveLocalPackageGraph,
  mergePackageGraphBindings,
  embedMergedBindingsInPrimaryShim,
  createPackageBindingsLiteral,
  fetchLocalPackageGraph
};
