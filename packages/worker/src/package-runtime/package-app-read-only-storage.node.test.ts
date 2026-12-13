import { ownerIdFromStored } from "@kody-internal/shared/owner-person-ids.ts";
import { expect, test } from "vitest";
import { PackageAppRuntimeBridge } from "./package-app.ts";

const readOnlyMessage =
  "This package storage handle is read-only, so writes are not allowed.";

function createBridge(readOnlyPackageStorageIds: Array<string>) {
  const bridge = new PackageAppRuntimeBridge(
    {
      props: {
        baseUrl: "https://example.com",
        userId: ownerIdFromStored("org-acme"),
        orgSlug: "acme",
        visitor: null,
        email: "",
        displayName: "package:pkg-readonly-app",
        packageId: "pkg-readonly-app",
        kodyId: "readonly-app",
        sourceId: "source-1",
        publishedCommit: "commit-1",
        packageStorageGrantIds: ["pkg-readonly-app"],
        readOnlyPackageStorageIds,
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
  const calls: Array<string> = [];
  const runner = {
    getValue: async () => {
      calls.push("get");
      return { key: "k", value: "v" };
    },
    listValues: async () => {
      calls.push("list");
      return { entries: [] };
    },
    deleteValue: async () => {
      calls.push("delete");
      return { deleted: true };
    },
    clearStorage: async () => {
      calls.push("clear");
      return { ok: true };
    },
  };
  // Stand-ins for the private storage-runner hops, as own properties.
  Object.assign(bridge, {
    getStorageRunner: () => runner,
    setValueWithEntitlement: async () => {
      calls.push("set");
      return { ok: true };
    },
    sqlQueryWithEntitlement: async (input: { writable: boolean }) => {
      calls.push(`sql:${input.writable ? "writable" : "read"}`);
      return { rows: [] };
    },
  });
  return { bridge, calls };
}

test("an app whose grant is read-only rejects every write from any handle and keeps reads", async () => {
  const { bridge, calls } = createBridge(["pkg-readonly-app"]);
  const packageId = "pkg-readonly-app";
  await expect(
    bridge.packageStorageGet({ packageId, key: "k" }),
  ).resolves.toBeTruthy();
  await bridge.packageStorageList({ packageId });
  await bridge.packageStorageSql({
    packageId,
    query: "select * from items",
    writable: true,
  });
  for (const write of [
    () => bridge.packageStorageSet({ packageId, key: "k", value: 1 }),
    () => bridge.packageStorageDelete({ packageId, key: "k" }),
    () => bridge.packageStorageClear({ packageId }),
    () =>
      bridge.packageStorageSqlBatch({
        packageId,
        statements: [{ query: "select 1" }],
      }),
    () =>
      bridge.packageStorageSql({
        packageId,
        query: "insert into items (name) values ('x')",
        writable: true,
      }),
    () =>
      bridge.packageStorageSql({
        packageId,
        query: "update items set name = 1",
        writable: true,
      }),
    () =>
      bridge.packageStorageSql({
        packageId,
        query: "create table if not exists items (name text)",
        writable: true,
      }),
  ]) {
    await expect(write()).rejects.toThrow(readOnlyMessage);
  }
  expect(calls).toEqual(["get", "list", "sql:read"]);
});

test("an app with a read and write grant can still write through packageStorage()", async () => {
  const { bridge, calls } = createBridge([]);
  const packageId = "pkg-readonly-app";
  await bridge.packageStorageSet({ packageId, key: "k", value: 1 });
  await bridge.packageStorageDelete({ packageId, key: "k" });
  await bridge.packageStorageClear({ packageId });
  await bridge.packageStorageSql({
    packageId,
    query: "insert into items (name) values ('x')",
    writable: true,
  });
  expect(calls).toEqual(["set", "delete", "clear", "sql:writable"]);
});

test("a readOnlyPackageStorage() call is read-only even when the app grant can write", async () => {
  const { bridge, calls } = createBridge([]);
  const packageId = "pkg-readonly-app";
  await bridge.packageStorageSql({
    packageId,
    query: "select 1",
    writable: false,
    readOnly: true,
  });
  await expect(
    bridge.packageStorageSql({
      packageId,
      query: "delete from items",
      writable: false,
      readOnly: true,
    }),
  ).rejects.toThrow(readOnlyMessage);
  await expect(
    bridge.packageStorageSet({ packageId, key: "k", value: 1, readOnly: true }),
  ).rejects.toThrow(readOnlyMessage);
  await expect(
    bridge.packageStorageSqlBatch({
      packageId,
      statements: [{ query: "select 1" }],
      readOnly: true,
    }),
  ).rejects.toThrow(readOnlyMessage);
  expect(calls).toEqual(["sql:read"]);
});
