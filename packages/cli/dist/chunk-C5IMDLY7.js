import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/invoke-passthrough.ts
var invokeLocalName = "action";
function parseExecuteInvokeSpecifier(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      "Unsupported execute invoke specifier. Use a kody:@scope/package/export (or @scope/package#export) package import, not a URL."
    );
  }
  if (/:\/\//.test(trimmed) && !trimmed.startsWith("kody:@")) {
    throw new Error(
      "Unsupported execute invoke specifier. Use a kody:@scope/package/export (or @scope/package#export) package import, not a URL."
    );
  }
  let value = trimmed;
  const hashIndex = value.indexOf("#");
  if (hashIndex >= 0) {
    const before = value.slice(0, hashIndex).trim();
    const after = value.slice(hashIndex + 1).trim().replace(/^\.\//, "");
    if (!before || value.includes("#", hashIndex + 1)) {
      throw new Error(
        "Unsupported execute invoke specifier. Use a kody:@scope/package/export (or @scope/package#export) package import, not a URL."
      );
    }
    value = after ? `${before}/${after}` : before;
  }
  if (value.startsWith("@")) {
    value = `kody:${value}`;
  }
  if (!value.startsWith("kody:@")) {
    throw new Error(
      "Unsupported execute invoke specifier. Use a kody:@scope/package/export (or @scope/package#export) package import, not a URL."
    );
  }
  return value;
}
function buildExecuteInvokePassthroughSource(specifier) {
  return `import ${invokeLocalName} from ${JSON.stringify(specifier)}

export default async function main(params) {
	return await ${invokeLocalName}(params)
}`;
}
function resolveExecuteInvokeCode(invoke) {
  return buildExecuteInvokePassthroughSource(
    parseExecuteInvokeSpecifier(invoke)
  );
}
function isPublishedPackageInvokeSpecifier(raw) {
  try {
    parseExecuteInvokeSpecifier(raw);
    return true;
  } catch {
    return false;
  }
}

export {
  resolveExecuteInvokeCode,
  isPublishedPackageInvokeSpecifier
};
