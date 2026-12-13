import { ownerIdFromStored } from "@kody-internal/shared/owner-person-ids.ts";
import { tracing } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { PackageAppRuntimeBridge } from "./package-app.ts";

const storageSqlSpan = "kody.app.storage_sql";

function createBridge() {
  const bridge = new PackageAppRuntimeBridge(
    {
      props: {
        baseUrl: "https://example.com",
        userId: ownerIdFromStored("org-acme"),
        orgSlug: "acme",
        visitor: null,
        email: "",
        displayName: "package:pkg-traced-app",
        packageId: "pkg-traced-app",
        kodyId: "traced-app",
        sourceId: "source-1",
        publishedCommit: "commit-1",
        packageStorageGrantIds: ["pkg-traced-app"],
        readOnlyPackageStorageIds: [],
        credentialClientBinding: "",
        packageSecretRefKey: "",
        packageBindingToken: "binding-token-for-test",
        gatewayProps: null,
        visitTicket: null,
      },
      waitUntil() {},
    } as never,
    {} as Env,
  );
  const openSpans: Array<string> = [];
  vi.spyOn(tracing, "enterSpan").mockImplementation(((
    name: string,
    callback: (span: unknown) => unknown,
  ) => {
    openSpans.push(name);
    return Promise.resolve(
      callback({ isTraced: false, setAttribute() {}, end() {} }),
    ).finally(() => openSpans.pop());
  }) as never);
  const spansByCall: Record<string, Array<string>> = {};
  Object.assign(bridge, {
    getStorageRunner: () => ({
      sqlQuery: async () => {
        spansByCall.read = [...openSpans];
        return { rows: [] };
      },
    }),
    writeStorageAllowed: async () => {
      spansByCall.write = [...openSpans];
      return { rows: [] };
    },
  });
  return { bridge, spansByCall };
}

test("package storage SQL traces metered writes and reads in the storage_sql span", async () => {
  const { bridge, spansByCall } = createBridge();
  const packageId = "pkg-traced-app";
  await bridge.packageStorageSql({
    packageId,
    query: "insert into items (id) values (?)",
    params: [1],
    writable: true,
  });
  await bridge.packageStorageSql({
    packageId,
    query: "select * from items",
    writable: true,
  });
  expect(spansByCall).toEqual({
    write: [storageSqlSpan],
    read: [storageSqlSpan],
  });
});
