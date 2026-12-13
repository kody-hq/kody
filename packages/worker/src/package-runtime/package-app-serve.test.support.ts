import { ownerIdFromStored } from "@kody-internal/shared/owner-person-ids.ts";

export type FixtureOptions = {
  kodyId?: string;
  app?: Record<string, unknown>;
};

export function createFixture(options: FixtureOptions = {}) {
  const kodyId = options.kodyId ?? "perf-app";
  const app = options.app ?? { entry: "./src/app.ts" };
  const sourceId = `source-${kodyId}`;
  const savedPackage = {
    id: `pkg-${kodyId}`,
    userId: ownerIdFromStored("user-1"),
    name: `@demo-user/${kodyId}`,
    kodyId,
    description: "Minimal hello-world app",
    tags: [],
    searchText: null,
    sourceId,
    hasApp: true,
    hidden: true,
    isPrivate: true,
    isInternetVisible: false,
    createdAt: "2026-08-12T00:00:00.000Z",
    updatedAt: "2026-08-12T00:00:00.000Z",
  };
  const source = {
    id: sourceId,
    user_id: ownerIdFromStored("user-1"),
    entity_kind: "package" as const,
    entity_id: savedPackage.id,
    repo_id: `repo-${kodyId}`,
    published_commit: "commit-1",
    indexed_commit: "commit-1",
    manifest_path: "package.json",
    source_root: "/",
    last_external_check_at: null,
    external_check_until: null,
    created_at: "2026-08-12T00:00:00.000Z",
    updated_at: "2026-08-12T00:00:00.000Z",
  };
  const manifestContent = JSON.stringify({
    name: `@demo-user/${kodyId}`,
    private: true,
    exports: { ".": "./src/index.ts" },
    kody: {
      id: kodyId,
      description: "Minimal hello-world app",
      app,
    },
  });
  return { savedPackage, source, manifestContent };
}
