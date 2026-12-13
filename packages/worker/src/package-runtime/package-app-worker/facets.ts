import { type PackageContext } from "./bridge.ts";

export function buildFacetName(rawFacetName: unknown) {
  return typeof rawFacetName === "string" && rawFacetName.trim().length > 0
    ? rawFacetName.trim()
    : "main";
}

function fnv1a32(input: string) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function buildFacetClassExportName(rawFacetName: unknown) {
  const canonicalName = buildFacetName(rawFacetName);
  const sanitizedFacetName = canonicalName.replace(/[^a-zA-Z0-9_]/g, "_");
  const hashSuffix = fnv1a32(canonicalName).toString(16).padStart(8, "0");
  return canonicalName === "main"
    ? "App"
    : `App_${sanitizedFacetName}_${hashSuffix}`;
}

export function createFacetStorageId(
  packageContext: PackageContext | null,
  facetName: unknown,
) {
  const packageId = packageContext?.packageId ?? "package";
  return `${packageId}:facet:${buildFacetName(facetName)}`;
}
