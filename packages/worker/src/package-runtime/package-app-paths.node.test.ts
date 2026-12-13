import { expect, test } from "vitest";
import {
  parsePackageAppCustomHostnamePath,
  parsePackageAppPath,
  parsePackageAppSubdomainPath,
} from "./package-app-serve.ts";

test("subdomain paths parse the short /{name} form and the legacy /packages/{name} mount", () => {
  expect(
    parsePackageAppSubdomainPath({ pathname: "/demo", username: "alice" }),
  ).toEqual({
    username: "alice",
    kodyId: "demo",
    restPath: "/",
    mount: "user-subdomain",
  });
  expect(
    parsePackageAppSubdomainPath({
      pathname: "/demo/report/1",
      username: "alice",
    }),
  ).toMatchObject({ kodyId: "demo", restPath: "/report/1" });
  expect(
    parsePackageAppSubdomainPath({
      pathname: "/packages/demo/report",
      username: "alice",
    }),
  ).toEqual({
    username: "alice",
    kodyId: "demo",
    restPath: "/report",
    mount: "user-subdomain",
  });
});

test("package app paths forward a trailing slash so apps never redirect to themselves", () => {
  expect(
    parsePackageAppSubdomainPath({
      pathname: "/newsletter/admin/",
      username: "kody",
    }),
  ).toMatchObject({ kodyId: "newsletter", restPath: "/admin/" });
  expect(
    parsePackageAppSubdomainPath({
      pathname: "/newsletter/admin",
      username: "kody",
    }),
  ).toMatchObject({ kodyId: "newsletter", restPath: "/admin" });
  expect(
    parsePackageAppSubdomainPath({ pathname: "/newsletter/", username: "kody" })
      ?.restPath,
  ).toBe("/");
  expect(
    parsePackageAppPath("/@kody/packages/newsletter/admin/")?.restPath,
  ).toBe("/admin/");
  expect(
    parsePackageAppCustomHostnamePath({
      pathname: "/admin/",
      username: "kody",
      kodyId: "newsletter",
    }).restPath,
  ).toBe("/admin/");
});

test("subdomain paths never parse reserved first segments or a bare /packages", () => {
  for (const pathname of [
    "/",
    "/packages",
    "/packages/",
    "/-",
    "/-/health",
    "/-/auth/login",
    "/%2D/health",
    "/.well-known/security.txt",
    "/_kody/auth/login",
    "/@alice/webhooks/demo",
    "/robots.txt",
    "/favicon.ico",
    "/sitemap.xml",
    "/.git/config",
    "/.svn/wc.db",
    "/.hg/requires",
    "/%E0%A4%A",
  ]) {
    expect(
      parsePackageAppSubdomainPath({ pathname, username: "alice" }),
    ).toBeNull();
  }
});

test("custom hostnames mount the bound app at the host root", () => {
  expect(
    parsePackageAppCustomHostnamePath({
      pathname: "/",
      username: "pkg-owner",
      kodyId: "demo",
    }),
  ).toEqual({
    username: "pkg-owner",
    kodyId: "demo",
    restPath: "/",
    mount: "custom-hostname",
  });
  expect(
    parsePackageAppCustomHostnamePath({
      pathname: "",
      username: "pkg-owner",
      kodyId: "demo",
    }).restPath,
  ).toBe("/");
  expect(
    parsePackageAppCustomHostnamePath({
      pathname: "/report/today",
      username: "pkg-owner",
      kodyId: "demo",
    }).restPath,
  ).toBe("/report/today");
});
