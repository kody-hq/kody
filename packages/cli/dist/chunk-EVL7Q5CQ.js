import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  buildPackageAppRootOrigin,
  buildPackageAppSubdomainOrigin,
  isDnsSafeUsername
} from "./chunk-RWEHXNBT.js";
import {
  appLogMarker,
  packageAppCookieNameDroppedLabel
} from "./chunk-WM4K5HYT.js";
import {
  formatBundleDiagnostic
} from "./chunk-2LOZGNNH.js";
import {
  init,
  parse
} from "./chunk-FE45LYH5.js";

// src/fetch-body-secret-resolution.ts
var fetchBodySecretResolutionWarningLead = 'WARNING: Kody could not verify that x-kody-secret-resolution opts this fetch out of body resolution. By default, the gateway fills {{secret:name}} anywhere in the body, so text this package did not write can fail with Secret "name" was not found, or a saved secret can be sent to a host the credential allows. Set x-kody-secret-resolution: headers-only where the check can read it, such as after the last spread in a headers object literal (headers still resolve). This does not block publish.';
var secretResolutionHeaderName = "x-kody-secret-resolution";
var maxWarningSites = 8;
function findFetchBodiesMissingSecretResolution(source) {
  const scan = scanModule(source);
  const hits = [];
  for (const call of scan.calls) {
    if (callSendsUnresolvedDynamicBody(call, scan)) {
      hits.push({ line: lineAt(source, call.index) });
    }
  }
  return hits;
}
function formatFetchBodySecretResolutionWarning(hits) {
  if (hits.length === 0) return null;
  const ordered = [...hits].sort((left, right) => {
    const byPath = left.path.localeCompare(right.path);
    return byPath === 0 ? left.line - right.line : byPath;
  });
  const shown = ordered.slice(0, maxWarningSites);
  const extra = ordered.length - shown.length;
  return [
    fetchBodySecretResolutionWarningLead,
    ...shown.map((hit) => `- ${hit.path}:${hit.line}`),
    ...extra > 0 ? [`- ${extra} more`] : []
  ].join("\n");
}
var declarationKeywords = /* @__PURE__ */ new Set([
  "const",
  "let",
  "var",
  "function",
  "class"
]);
function emptyModuleScan() {
  return {
    calls: [],
    constObjects: [],
    declarationCounts: /* @__PURE__ */ new Map(),
    identifierCounts: /* @__PURE__ */ new Map(),
    hasUnknownReferences: false,
    openBraces: []
  };
}
function scanModule(source) {
  const scan = emptyModuleScan();
  scanCode(source, 0, "eof", scan);
  return scan;
}
function scanCode(source, start, stop, scan) {
  let index = start;
  let lastWord = "";
  let exportedConst = false;
  let braceDepth = 0;
  let ternaryDepth = 0;
  const openParens = [];
  while (index < source.length) {
    const char = source[index];
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }
    if (char === "/" && regexCanStartAt(source, index)) {
      index = skipRegex(source, index);
      lastWord = "";
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      lastWord = "";
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index, scan);
      lastWord = "";
      continue;
    }
    if (isIdentStart(char)) {
      const wordStart = index;
      index += 1;
      while (index < source.length && isIdentPart(source[index])) index += 1;
      const word = source.slice(wordStart, index);
      if (declarationKeywords.has(lastWord)) {
        recordDeclaration(source, index, word, lastWord, exportedConst, scan);
      }
      const openParen = skipWhitespaceAndComments(source, index);
      const propertyName = lastWord === "." || (lastWord === "{" || lastWord === ",") && source[openParen] === ":";
      if (!propertyName) {
        scan.identifierCounts.set(
          word,
          (scan.identifierCounts.get(word) ?? 0) + 1
        );
        if (word === "eval") scan.hasUnknownReferences = true;
      }
      if (word === "const") exportedConst = lastWord === "export";
      if (source.startsWith("=>", openParen)) countBinding(scan, word);
      const isFetch = word === "fetch" && lastWord !== "function" && lastWord !== "async";
      const isRequest = word === "Request" && lastWord === "new";
      if ((isFetch || isRequest) && source[openParen] === "(") {
        const call = readCallArguments(source, openParen);
        if (call) scan.calls.push({ index: wordStart, args: call.args });
      }
      lastWord = word;
      continue;
    }
    if ((char === "{" || char === "[") && declarationKeywords.has(lastWord)) {
      countPatternBindings(source, index, scan);
    }
    if (char === "(") openParens.push(index);
    if (char === ")") {
      const open = openParens.pop();
      const next = skipWhitespaceAndComments(source, index + 1);
      const follows = source[next];
      const opensBody = follows === "{" || source.startsWith("=>", next) || follows === ":" && ternaryDepth === 0;
      if (open != null && opensBody) {
        countNames(source.slice(open, index), scan);
      }
    }
    if (char === "?" && !"?.:".includes(source[index + 1] ?? "")) {
      if (source[index - 1] !== "?") ternaryDepth += 1;
    }
    if (char === ":" && ternaryDepth > 0) ternaryDepth -= 1;
    if (char === "{") {
      braceDepth += 1;
      scan.openBraces.push(index);
      lastWord = char;
      index += 1;
      continue;
    }
    if (char === "}") {
      if (stop === "brace" && braceDepth === 0) return index + 1;
      braceDepth -= 1;
      closeBrace(scan, index);
      lastWord = char;
      index += 1;
      continue;
    }
    if (char === "\\") scan.hasUnknownReferences = true;
    if (source.startsWith("...", index)) {
      lastWord = "...";
      index += 3;
      continue;
    }
    lastWord = char;
    index += 1;
  }
  return index;
}
function countBinding(scan, name) {
  scan.declarationCounts.set(name, (scan.declarationCounts.get(name) ?? 0) + 1);
}
function countNames(text, scan) {
  for (const name of text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []) {
    countBinding(scan, name);
  }
}
function countPatternBindings(source, open, scan) {
  const close = source[open] === "{" ? "}" : "]";
  const group = readBalanced(source, open, source[open], close);
  if (group != null) countNames(group.text, scan);
}
function recordDeclaration(source, afterName, name, keyword, exported, scan) {
  countBinding(scan, name);
  if (keyword !== "const") return;
  const initializer = readConstObjectInitializer(source, afterName);
  if (initializer == null) return;
  scan.constObjects.push({
    name,
    ...initializer,
    exported,
    scopeStart: scan.openBraces.at(-1) ?? -1,
    scopeEnd: source.length
  });
}
function closeBrace(scan, index) {
  const open = scan.openBraces.pop();
  if (open == null) return;
  for (const binding of scan.constObjects) {
    if (binding.scopeStart === open) binding.scopeEnd = index;
  }
}
function readConstObjectInitializer(source, afterName) {
  let index = skipWhitespaceAndComments(source, afterName);
  if (source[index] === ":") {
    const assign = findTypeAnnotationEnd(source, index + 1);
    if (assign == null) return null;
    index = assign;
  }
  if (source[index] !== "=" || source[index + 1] === "=") return null;
  index = skipWhitespaceAndComments(source, index + 1);
  if (source[index] !== "{") return null;
  const object = readBalanced(source, index, "{", "}");
  if (object == null) return null;
  const next = skipWhitespaceAndComments(source, object.end);
  const text = object.text;
  if (/^(?:as|satisfies)[^A-Za-z0-9_$]/.test(source.slice(next, next + 10))) {
    const typeAt = skipWhitespaceAndComments(source, next + 2);
    const completeInitializer = source.startsWith("as", next) && /^const\b/.test(source.slice(typeAt, typeAt + 6)) && endsConstInitializer(source, typeAt + 5);
    return { text, completeInitializer };
  }
  return endsConstInitializer(source, object.end) ? { text, completeInitializer: true } : null;
}
function endsConstInitializer(source, end) {
  const next = skipWhitespaceAndComments(source, end);
  if (next === source.length) return true;
  const char = source[next];
  if (char === ";" || char === "," || char === "}") return true;
  return source.slice(end, next).includes("\n") && !/[.[(?+\-*/%&|^<>=!`]/.test(char) && !/^(?:as|satisfies|in|instanceof)\b/.test(source.slice(next, next + 11));
}
function findTypeAnnotationEnd(source, start) {
  let depth = 0;
  let index = start;
  while (index < source.length) {
    const char = source[index];
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      continue;
    }
    if ((char === "\n" || char === ";") && depth === 0) return null;
    if (char === "=" && source[index + 1] === ">") {
      index += 2;
      continue;
    }
    if (char === "=" && depth === 0) return index;
    if (char === "<" || char === "(" || char === "{" || char === "[") {
      depth += 1;
    } else if (char === ">" || char === ")" || char === "}" || char === "]") {
      depth -= 1;
    }
    index += 1;
  }
  return null;
}
function resolveObjectLiteral(expression, scan, at) {
  const text = expression.trim();
  if (text.startsWith("{")) return text;
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(text)) return null;
  if (scan.declarationCounts.get(text) !== 1) return null;
  const binding = scan.constObjects.find((entry) => entry.name === text);
  if (binding == null) return null;
  if (at < binding.scopeStart || at > binding.scopeEnd) return null;
  return binding.text;
}
function isInlineOrSingleReadConst(expression, scan) {
  const text = expression.trim();
  if (text.startsWith("{")) return true;
  if (scan.hasUnknownReferences || scan.identifierCounts.get(text) !== 2) {
    return false;
  }
  return scan.constObjects.some(
    (binding) => binding.name === text && binding.completeInitializer && !binding.exported
  );
}
function callSendsUnresolvedDynamicBody(call, scan) {
  const initArg = call.args[1];
  if (initArg == null) return false;
  const init2 = resolveObjectLiteral(initArg, scan, call.index);
  if (init2 == null) return false;
  const properties = readObjectProperties(init2);
  if (properties == null) return false;
  const body = lastProperty(properties, "body");
  if (body == null || body.spread || body.method) return false;
  if (isStaticExpression(body.value)) return false;
  const headers = lastProperty(properties, "headers");
  if (headers == null) return true;
  if (headers.spread || headers.method) return true;
  const headersObject = resolveObjectLiteral(headers.value, scan, call.index);
  if (headersObject == null) return true;
  return headersLeaveBodyResolutionOn(
    headersObject,
    () => isInlineOrSingleReadConst(initArg, scan) && isInlineOrSingleReadConst(headers.value, scan) && isWholeObjectLiteral(init2) && lastProperty(properties, "headers", { stopAtUnknown: true }) === headers
  );
}
function isWholeObjectLiteral(source) {
  const object = readBalanced(source, 0, "{", "}");
  return object != null && skipWhitespaceAndComments(source, object.end) === source.length;
}
function headersLeaveBodyResolutionOn(headersObject, headersAreNotOverridden) {
  const properties = readObjectProperties(headersObject);
  if (properties == null) return true;
  const hasSpread = properties.some((property) => property.spread);
  const resolution = lastProperty(properties, secretResolutionHeaderName, {
    caseInsensitive: true,
    stopAtUnknown: hasSpread
  });
  if (resolution == null || resolution.method) return true;
  if (hasSpread) {
    const value = resolution.value.trim();
    const literal = /^('[^'\\]*'|"[^"\\]*"|`[^`\\]*`)/.exec(value)?.[0];
    if (literal == null || skipWhitespaceAndComments(value, literal.length) !== value.length) {
      return true;
    }
    const mode = staticStringValue(literal)?.trim().toLowerCase();
    return !mode || mode === "on" || !isWholeObjectLiteral(headersObject) || !headersAreNotOverridden();
  }
  return staticStringValue(resolution.value)?.trim().toLowerCase() === "on";
}
function lastProperty(properties, key, options) {
  const needle = options?.caseInsensitive ? key.toLowerCase() : key;
  for (let index = properties.length - 1; index >= 0; index -= 1) {
    const property = properties[index];
    const name = property.key;
    if (options?.stopAtUnknown && (name == null || property.escapedKey)) {
      return void 0;
    }
    if (name == null) continue;
    const match = options?.caseInsensitive ? name.toLowerCase() : name;
    if (match === needle) return property;
  }
  return void 0;
}
function readObjectProperties(source) {
  const text = source.trim();
  if (!text.startsWith("{")) return null;
  const properties = [];
  let index = 1;
  while (index < text.length) {
    index = skipWhitespaceAndComments(text, index);
    if (index >= text.length) return null;
    if (text[index] === "}") return properties;
    if (text[index] === ",") {
      index += 1;
      continue;
    }
    if (text.startsWith("...", index)) {
      const spread = readExpression(text, index + 3);
      if (spread == null) return null;
      properties.push({
        key: null,
        value: spread.text,
        spread: true,
        method: false
      });
      index = spread.end;
      continue;
    }
    const key = readPropertyKey(text, index);
    if (key == null) return null;
    index = skipWhitespaceAndComments(text, key.end);
    if (text[index] === "(" || text.startsWith("async ", key.start)) {
      const method = skipMethod(text, index);
      if (method == null) return null;
      properties.push({
        key: key.name,
        value: "",
        spread: false,
        method: true,
        escapedKey: key.raw.includes("\\")
      });
      index = method;
      continue;
    }
    if (text[index] !== ":") {
      properties.push({
        key: key.name,
        value: key.raw,
        spread: false,
        method: false,
        escapedKey: key.raw.includes("\\")
      });
      continue;
    }
    const value = readExpression(text, index + 1);
    if (value == null) return null;
    properties.push({
      key: key.name,
      value: value.text,
      spread: false,
      method: false,
      escapedKey: key.raw.includes("\\")
    });
    index = value.end;
  }
  return null;
}
function readPropertyKey(source, start) {
  const index = skipWhitespaceAndComments(source, start);
  const char = source[index];
  if (char === "'" || char === '"') {
    const end = skipQuotedString(source, index);
    const raw = source.slice(index, end);
    return { name: staticStringValue(raw), raw, start: index, end };
  }
  if (char === "[") {
    const computed = readBalanced(source, index, "[", "]");
    if (computed == null) return null;
    return { name: null, raw: computed.text, start: index, end: computed.end };
  }
  if (char != null && isIdentStart(char)) {
    let end = index + 1;
    while (end < source.length && isIdentPart(source[end])) end += 1;
    const raw = source.slice(index, end);
    return { name: raw, raw, start: index, end };
  }
  return null;
}
function readExpression(source, start) {
  const index = skipWhitespaceAndComments(source, start);
  const balanced = readUntilSeparator(source, index);
  if (balanced == null) return null;
  return { text: source.slice(index, balanced), end: balanced };
}
function readUntilSeparator(source, start) {
  let index = start;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }
    if (char === "/" && regexCanStartAt(source, index)) {
      index = skipRegex(source, index);
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index, emptyModuleScan());
      continue;
    }
    if (char === "(") paren += 1;
    else if (char === ")") {
      if (paren === 0) return index;
      paren -= 1;
    } else if (char === "{") brace += 1;
    else if (char === "}") {
      if (brace === 0 && paren === 0 && bracket === 0) return index;
      brace -= 1;
    } else if (char === "[") bracket += 1;
    else if (char === "]") {
      if (bracket === 0) return index;
      bracket -= 1;
    } else if (char === "," && paren === 0 && brace === 0 && bracket === 0) {
      return index;
    }
    index += 1;
  }
  return null;
}
function skipMethod(source, openParen) {
  const params = readBalanced(source, openParen, "(", ")");
  if (params == null) return null;
  const bodyAt = skipWhitespaceAndComments(source, params.end);
  if (source[bodyAt] !== "{") return null;
  const body = readBalanced(source, bodyAt, "{", "}");
  return body?.end ?? null;
}
function readCallArguments(source, openParen) {
  const args = [];
  let index = openParen + 1;
  let argStart = index;
  let paren = 1;
  let brace = 0;
  let bracket = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }
    if (char === "/" && regexCanStartAt(source, index)) {
      index = skipRegex(source, index);
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index, emptyModuleScan());
      continue;
    }
    if (char === "(") paren += 1;
    else if (char === ")") {
      paren -= 1;
      if (paren === 0) {
        args.push(source.slice(argStart, index));
        return { args };
      }
    } else if (char === "{") brace += 1;
    else if (char === "}") brace -= 1;
    else if (char === "[") bracket += 1;
    else if (char === "]") bracket -= 1;
    else if (char === "," && paren === 1 && brace === 0 && bracket === 0) {
      args.push(source.slice(argStart, index));
      argStart = index + 1;
    }
    index += 1;
  }
  return null;
}
function readBalanced(source, openIndex, open, close) {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const char = source[index];
    if (char === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }
    if (char === "/" && regexCanStartAt(source, index)) {
      index = skipRegex(source, index);
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index, emptyModuleScan());
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) {
        return { text: source.slice(openIndex, index + 1), end: index + 1 };
      }
    }
    index += 1;
  }
  return null;
}
function isStaticExpression(expression) {
  const text = expression.trim();
  if (isLiteral(text)) return true;
  const stringify = matchCallee(text, "JSON.stringify");
  if (stringify != null) {
    const data = stringify.args[0];
    return data != null && stringify.args.slice(1).every((arg) => isLiteral(arg.trim())) && isStaticData(data);
  }
  const params = matchNewCallee(text, "URLSearchParams");
  if (params != null) {
    if (params.args.length === 0) return true;
    const data = params.args[0];
    return data != null && params.args.length === 1 && isStaticData(data);
  }
  return false;
}
function isStaticData(expression) {
  const text = expression.trim();
  if (isLiteral(text)) return true;
  if (text.startsWith("{")) {
    const closed = readBalanced(text, 0, "{", "}");
    if (closed == null || closed.end !== text.length) return false;
    const properties = readObjectProperties(text);
    if (properties == null) return false;
    return properties.every(
      (property) => !property.spread && !property.method && property.key != null && isStaticData(property.value)
    );
  }
  if (text.startsWith("[")) {
    const closed = readBalanced(text, 0, "[", "]");
    if (closed == null || closed.end !== text.length) return false;
    const elements = readArrayElements(text);
    if (elements == null) return false;
    return elements.every((element) => isStaticData(element));
  }
  return false;
}
function readArrayElements(source) {
  const text = source.trim();
  if (!text.startsWith("[")) return null;
  const elements = [];
  let index = 1;
  while (index < text.length) {
    index = skipWhitespaceAndComments(text, index);
    if (text[index] === "]") return elements;
    if (text[index] === ",") {
      index += 1;
      continue;
    }
    if (text.startsWith("...", index)) return null;
    const value = readExpression(text, index);
    if (value == null) return null;
    elements.push(value.text);
    index = value.end;
  }
  return null;
}
function isLiteral(expression) {
  const text = expression.trim();
  if (/^(?:null|undefined|true|false|-?\d+(?:\.\d+)?)$/.test(text)) return true;
  if (isPlainTemplate(text)) return true;
  return staticStringValue(text) != null && (text.startsWith("'") || text.startsWith('"'));
}
function staticStringValue(expression) {
  const text = expression.trim();
  if (isPlainTemplate(text)) return text.slice(1, -1);
  if (text.startsWith("'") && text.endsWith("'") || text.startsWith('"') && text.endsWith('"')) {
    if (text.length < 2) return null;
    const body = text.slice(1, -1);
    if (body.includes(text[0]) || body.includes("\n")) return null;
    return body.replace(/\\(.)/g, "$1");
  }
  return null;
}
function isPlainTemplate(expression) {
  const text = expression.trim();
  return text.startsWith("`") && text.endsWith("`") && !text.slice(1, -1).includes("${");
}
function matchCallee(expression, callee) {
  const text = expression.trim();
  if (!text.startsWith(callee)) return null;
  const open = skipWhitespaceAndComments(text, callee.length);
  if (text[open] !== "(") return null;
  const call = readCallArguments(text, open);
  if (call == null) return null;
  const end = skipWhitespaceAndComments(text, endOfCall(text, open));
  if (end !== text.length) return null;
  return call;
}
function matchNewCallee(expression, name) {
  const text = expression.trim();
  if (!text.startsWith("new")) return null;
  const nameAt = skipWhitespaceAndComments(text, "new".length);
  if (!text.startsWith(name, nameAt)) return null;
  return matchCallee(text.slice(nameAt), name);
}
function endOfCall(source, openParen) {
  const args = readCallArguments(source, openParen);
  if (args == null) return openParen;
  let index = openParen;
  let paren = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "/" && regexCanStartAt(source, index)) {
      index = skipRegex(source, index);
      continue;
    }
    if (char === "'" || char === '"') {
      index = skipQuotedString(source, index);
      continue;
    }
    if (char === "`") {
      index = skipTemplate(source, index, emptyModuleScan());
      continue;
    }
    if (char === "(") paren += 1;
    else if (char === ")") {
      paren -= 1;
      if (paren === 0) return index + 1;
    }
    index += 1;
  }
  return source.length;
}
function skipTemplate(source, start, scan) {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") return index + 1;
    if (char === "$" && source[index + 1] === "{") {
      index = scanCode(source, index + 2, "brace", scan);
      continue;
    }
    index += 1;
  }
  return index;
}
var regexPrefixKeywords = /* @__PURE__ */ new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await"
]);
function regexCanStartAt(source, index) {
  let cursor = index - 1;
  while (cursor >= 0) {
    if (isWhitespace(source[cursor])) {
      cursor -= 1;
    } else if (source[cursor] === "/" && source[cursor - 1] === "*") {
      const previousEnd = source.lastIndexOf("*/", cursor - 2);
      const commentStart = source.indexOf(
        "/*",
        previousEnd === -1 ? 0 : previousEnd + 2
      );
      if (commentStart === -1 || commentStart >= cursor - 1) break;
      cursor = commentStart - 1;
    } else {
      break;
    }
  }
  if (cursor < 0) return true;
  const char = source[cursor];
  if (isIdentPart(char)) {
    let wordStart = cursor;
    while (wordStart > 0 && isIdentPart(source[wordStart - 1])) wordStart -= 1;
    return regexPrefixKeywords.has(source.slice(wordStart, cursor + 1));
  }
  return !")]}<'\"`".includes(char);
}
function skipRegex(source, start) {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source[index];
    if (char === "\n") return start + 1;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
    } else if (char === "[") {
      inClass = true;
    } else if (char === "/") {
      index += 1;
      while (index < source.length && isIdentPart(source[index])) index += 1;
      return index;
    }
    index += 1;
  }
  return start + 1;
}
function skipQuotedString(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    if (char === "\n") return index;
    index += 1;
  }
  return index;
}
function skipLineComment(source, start) {
  const newline = source.indexOf("\n", start);
  return newline === -1 ? source.length : newline + 1;
}
function skipBlockComment(source, start) {
  const end = source.indexOf("*/", start + 2);
  return end === -1 ? source.length : end + 2;
}
function skipWhitespaceAndComments(source, start) {
  let index = start;
  while (index < source.length) {
    const char = source[index];
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index = skipLineComment(source, index);
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index = skipBlockComment(source, index);
      continue;
    }
    break;
  }
  return index;
}
function lineAt(source, index) {
  let line = 1;
  for (let cursor = 0; cursor < index && cursor < source.length; cursor += 1) {
    if (source[cursor] === "\n") line += 1;
  }
  return line;
}
function isWhitespace(char) {
  return char === " " || char === "	" || char === "\n" || char === "\r";
}
function isIdentStart(char) {
  return /[A-Za-z_$]/.test(char);
}
function isIdentPart(char) {
  return /[A-Za-z0-9_$]/.test(char);
}

// src/fetch-body-package-scan.ts
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { transform } from "esbuild";
var esModuleLexerReady = init();
var sourceExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx"
];
var maxModules = 200;
async function findPackageFetchBodyWarnings(input) {
  await esModuleLexerReady;
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  const queue = [input.entryPath];
  while (queue.length > 0 && seen.size < maxModules) {
    const resolved = await resolveSourceFile(queue.pop());
    if (resolved == null || seen.has(resolved)) continue;
    const rel = relative(input.packageRoot, resolved).split("\\").join("/");
    if (rel.startsWith("..") || rel.split("/").includes("node_modules") || isTestModule(rel)) {
      continue;
    }
    seen.add(resolved);
    let source;
    try {
      source = await readFile(resolved, "utf8");
    } catch {
      continue;
    }
    for (const hit of findFetchBodiesMissingSecretResolution(source)) {
      hits.push({ path: rel, line: hit.line });
    }
    let imports;
    try {
      imports = parse(await lexableModuleSource(resolved, source))[0];
    } catch {
      continue;
    }
    for (const im of imports) {
      if (im.type === "dynamic" || im.typeOnly === true) continue;
      const specifier = im.specifier;
      if (typeof specifier !== "string" || !specifier.startsWith(".")) continue;
      queue.push(resolve(dirname(resolved), specifier));
    }
  }
  return hits;
}
function moduleLoaderForPath(path) {
  switch (extname(path).toLowerCase()) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "ts";
    case ".tsx":
      return "tsx";
    case ".jsx":
      return "jsx";
    default:
      return "js";
  }
}
async function lexableModuleSource(path, source) {
  const loader = moduleLoaderForPath(path);
  if (loader === "js") return source;
  const result = await transform(source, { loader, format: "esm" });
  return result.code;
}
function isTestModule(path) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}
async function resolveSourceFile(absPath) {
  const candidates = [absPath];
  if (extname(absPath) === "") {
    for (const ext of sourceExtensions) {
      candidates.push(`${absPath}${ext}`);
      candidates.push(join(absPath, `index${ext}`));
    }
  }
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
    }
  }
  return null;
}

// src/dev/dev-app-origin.ts
function localUsernameFor(manifest) {
  const scope = /^@([a-z0-9][a-z0-9-]*)\//i.exec(manifest.name)?.[1];
  return (scope ?? "dev").toLowerCase();
}
function devPackageAppOrigin(input) {
  const packageAppOrigin = `http://localhost:${input.port}`;
  if (!input.appBasePath) {
    return buildPackageAppRootOrigin({
      packageAppOrigin,
      username: input.username,
      kodyId: input.kodyId
    });
  }
  if (!isDnsSafeUsername(input.username)) return null;
  return buildPackageAppSubdomainOrigin({
    packageAppOrigin,
    username: input.username
  });
}

// src/dev/dev-events.ts
var logLevels = /* @__PURE__ */ new Set([
  "log",
  "info",
  "warn",
  "error",
  "debug"
]);
var ansiEscape = /\u001b\[[0-9;]*m/g;
var wranglerErrorLine = /^(?:\u2718\s+)?\[ERROR\]\s+(.+)$/;
var wranglerCookieDroppedLine = new RegExp(
  `^(?:\u25B2\\s+)?\\[WARNING\\]\\s+${packageAppCookieNameDroppedLabel}\\s+(\\{.*\\})$`
);
function parseLocalKodyCookieDropped(line) {
  const json = wranglerCookieDroppedLine.exec(line.trim())?.[1];
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    const cookies = Array.isArray(parsed.dropped) ? parsed.dropped.filter(
      (name) => typeof name === "string"
    ) : [];
    if (cookies.length === 0) return null;
    return {
      type: "cookie_dropped",
      cookies,
      request: null,
      path: typeof parsed.pathname === "string" ? parsed.pathname : null
    };
  } catch {
    return null;
  }
}
function isTransientLocalCapabilityProxyDisconnect(message) {
  const header = message.split("\n", 1)[0] ?? "";
  return header.startsWith("Error inside ProxyWorker") && header.includes("/v1/capability-proxy/call") && header.includes("Network connection lost");
}
function createLocalKodyLogParser(onEvent, options = {}) {
  const idleMs = options.idleMs ?? 50;
  let block = null;
  let timer = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!block) return;
    const lines = block;
    block = null;
    while (lines.length > 1 && !lines.at(-1)?.trim()) lines.pop();
    const indent = Math.min(
      ...lines.slice(1).filter((line) => line.trim()).map((line) => /^\s*/.exec(line)?.[0].length ?? 0)
    );
    const message = [
      lines[0],
      ...lines.slice(1).map((line) => line.trim() ? line.slice(indent) : "").filter((line, index) => index > 0 || line)
    ].join("\n");
    if (isTransientLocalCapabilityProxyDisconnect(message)) return;
    onEvent({
      type: "log",
      source: "workerd",
      level: "error",
      message,
      request: null
    });
  };
  return {
    push(raw) {
      const line = raw.replace(ansiEscape, "").trimEnd();
      if (block && (!line || /^\s/.test(line))) {
        block.push(line);
      } else {
        flush();
        const cookieDropped = parseLocalKodyCookieDropped(line);
        if (cookieDropped) onEvent(cookieDropped);
        const message = wranglerErrorLine.exec(line.trim())?.[1]?.trim();
        if (message) block = [message];
      }
      if (!block) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, idleMs);
      timer.unref?.();
    },
    flush
  };
}
function devEventServerError(event) {
  switch (event.type) {
    case "runtime_error":
      return event.request ? `${event.message} (${event.request.method} ${event.request.path})` : event.message;
    case "build_error":
      return event.file ? `Build error in ${event.file}${event.line !== null ? `:${event.line}` : ""}: ${event.message}` : `Build error: ${event.message}`;
    case "log":
      return event.level === "error" ? event.message : null;
    case "cookie_dropped": {
      const where = event.request?.path ?? event.path;
      return `${cookieDroppedMessage(event.cookies)}${where ? ` (${where})` : ""}`;
    }
    default:
      return null;
  }
}
function cookieDroppedMessage(cookies) {
  const names = cookies.map((name) => JSON.stringify(name)).join(", ");
  const [first = "name"] = cookies;
  return `Dropped Set-Cookie ${names}: the Kody app host only keeps cookies whose names start with packageContext.cookiePrefix, so ${cookies.length === 1 ? "this cookie never reaches" : "these cookies never reach"} the browser. Name it \`\${packageContext.cookiePrefix}${first}\` (the __Host- and __Secure- forms work too). https://kody.codes/docs/package-apps#cookies-and-bringing-your-own-login`;
}
function parseWorkerdStdoutLine(line) {
  if (line.startsWith(appLogMarker)) {
    try {
      const parsed = JSON.parse(line.slice(appLogMarker.length));
      if (parsed.kind === "cookie_dropped" && Array.isArray(parsed.cookies)) {
        return {
          type: "cookie_dropped",
          cookies: parsed.cookies.filter(
            (name) => typeof name === "string"
          ),
          request: readRequestTag(parsed.request),
          path: null
        };
      }
      const level = typeof parsed.level === "string" && logLevels.has(parsed.level) ? parsed.level : "log";
      return {
        type: "log",
        source: "app",
        level,
        message: typeof parsed.message === "string" ? parsed.message : String(parsed.message),
        request: readRequestTag(parsed.request)
      };
    } catch {
    }
  }
  return {
    type: "log",
    source: "app",
    level: "log",
    message: line,
    request: null
  };
}
function readRequestTag(value) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  if (typeof record.id !== "string") return null;
  return {
    id: record.id,
    method: typeof record.method === "string" ? record.method : "GET",
    path: typeof record.path === "string" ? record.path : "/"
  };
}
function runtimeErrorFix(message) {
  const dynamicRequire = /Dynamic require of "([^"]+)" is not supported/.exec(
    message
  );
  if (dynamicRequire) {
    return `A CommonJS dependency calls require("${dynamicRequire[1]}"), which an ESM Worker cannot run (hosted apps fail the same way). It likely resolved to its Node build: import the package\u2019s Workers/edge entry (an exports subpath or condition like \`edge\`, \`worker\`, or \`workerd\`) or an ESM build instead.`;
  }
  return void 0;
}
function formatRequestTag(request) {
  return request ? `[${request.method} ${request.path} #${request.id}]` : "[app]";
}
function formatDevEvent(event) {
  switch (event.type) {
    case "rebuild_start":
      return {
        stream: "stderr",
        text: event.files.length > 0 ? `Rebuilding (${event.files.join(", ")})\u2026` : "Building\u2026"
      };
    case "rebuild_ok":
      return {
        stream: "stderr",
        text: event.restarted ? `Ready in ${event.ms}ms (build ${event.buildId})` : `No bundle changes (${event.ms}ms)`
      };
    case "build_error":
      return {
        stream: "stderr",
        text: `Build failed${event.diagnostics.length > 0 ? `:
${event.diagnostics.map(formatBundleDiagnostic).join("\n")}` : `: ${event.message}`}
The last good build is paused until this is fixed; requests get the error page.`
      };
    case "runtime_error":
      return {
        stream: "stderr",
        text: `${formatRequestTag(event.request)} Uncaught ${event.stack || event.message}${event.fix ? `
fix: ${event.fix}` : ""}`
      };
    case "cookie_dropped": {
      const tag = event.request ? formatRequestTag(event.request) : event.path ? `[${event.path}]` : "[app]";
      return {
        stream: "stderr",
        text: `${tag} warn: ${cookieDroppedMessage(event.cookies)}`
      };
    }
    case "log": {
      const tag = event.source === "app" ? formatRequestTag(event.request) : `[${event.source}]`;
      const level = event.level === "log" || event.level === "info" ? "" : `${event.level}: `;
      const stream = event.level === "error" || event.level === "warn" ? "stderr" : "stdout";
      return { stream, text: `${tag} ${level}${event.message}` };
    }
    default: {
      const exhaustive = event;
      throw new Error(`Unhandled dev event: ${JSON.stringify(exhaustive)}`);
    }
  }
}

export {
  formatFetchBodySecretResolutionWarning,
  findPackageFetchBodyWarnings,
  lexableModuleSource,
  localUsernameFor,
  devPackageAppOrigin,
  createLocalKodyLogParser,
  devEventServerError,
  parseWorkerdStdoutLine,
  runtimeErrorFix,
  formatDevEvent
};
