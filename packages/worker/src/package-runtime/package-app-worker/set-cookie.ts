import { isPackageAppOwnCookieName } from "@kody-internal/shared/package-app-cookie-name.ts";
import { config } from "./config.ts";

/**
 * Author Set-Cookie scrubbing inside the package-app Dynamic Worker, so
 * strips and drops land in Activity run logs through the console capture.
 * Mirrors `createPackageAppSetCookieScrubHostSource`, which `kody dev` embeds.
 */
const cookieApexes = config.packageAppApexHostnames;
const cookiePrefix = config.packageAppCookiePrefix;

function normalizeSetCookieDomain(raw: unknown) {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\./, "")
    .replace(/\.+$/, "");
}

function shouldStripSetCookieDomain(
  cookieDomain: string,
  responseHostname: string,
) {
  const domain = normalizeSetCookieDomain(cookieDomain);
  const host = String(responseHostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  if (!domain || !host) return false;
  for (const apex of cookieApexes) {
    if (!apex) continue;
    if (domain === apex) return true;
    if (domain.endsWith("." + apex) && domain !== host) return true;
    if (
      apex.endsWith("." + domain) &&
      (host === apex || host.endsWith("." + apex))
    ) {
      return true;
    }
  }
  return false;
}

function rewriteSetCookie(header: string, responseHostname: string) {
  const parts = String(header ?? "").split(";");
  const kept: Array<string> = [];
  let strippedDomain: string | null = null;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    const trimmed = part.trim();
    const match = index === 0 ? null : /^domain\s*=\s*(.*)$/i.exec(trimmed);
    if (!match) {
      kept.push(part);
      continue;
    }
    const rawDomain = String(match[1] ?? "")
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (shouldStripSetCookieDomain(rawDomain, responseHostname)) {
      strippedDomain = normalizeSetCookieDomain(rawDomain);
      continue;
    }
    kept.push(part);
  }
  if (!strippedDomain) return { header, strippedDomain: null };
  return {
    header: kept
      .map((part, index) => (index === 0 ? part.trim() : part))
      .join(";")
      .replace(/;\s*;/g, ";")
      .replace(/;\s*$/, "")
      .trim(),
    strippedDomain,
  };
}

type ScrubResult = {
  response: Response;
  stripped: Array<{ cookieName: string; domain: string }>;
  dropped: Array<string>;
};

export function scrubPackageAppSetCookies(
  response: Response,
  responseHostname: string,
): ScrubResult {
  if (!response) return { response, stripped: [], dropped: [] };
  if (response.status === 101 && !response.webSocket) {
    return { response, stripped: [], dropped: [] };
  }
  if (!cookieApexes.length && !cookiePrefix) {
    return { response, stripped: [], dropped: [] };
  }
  const getSetCookie = response.headers?.getSetCookie;
  const setCookies =
    typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : [];
  if (!setCookies.length) return { response, stripped: [], dropped: [] };
  const stripped: ScrubResult["stripped"] = [];
  const rewritten: Array<string> = [];
  const dropped: Array<string> = [];
  let changed = false;
  for (const cookie of setCookies) {
    const pair = String(cookie).split(";", 1)[0] ?? "";
    const cookieName = (pair.split("=", 1)[0] ?? "").trim() || "(unknown)";
    if (!isPackageAppOwnCookieName(cookieName, cookiePrefix)) {
      changed = true;
      dropped.push(cookieName);
      continue;
    }
    const result = rewriteSetCookie(cookie, responseHostname);
    rewritten.push(result.header);
    if (result.strippedDomain) {
      changed = true;
      stripped.push({ cookieName, domain: result.strippedDomain });
    }
  }
  if (!changed) return { response, stripped: [], dropped: [] };
  const headers = new Headers(response.headers);
  headers.delete("Set-Cookie");
  for (const cookie of rewritten) {
    if (!cookie) continue;
    headers.append("Set-Cookie", cookie);
  }
  const nullBody =
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304;
  const init: ResponseInit & { webSocket?: WebSocket } = {
    status: response.webSocket ? 200 : response.status,
    statusText: response.statusText,
    headers,
  };
  if (response.webSocket) init.webSocket = response.webSocket;
  const rebuilt = new Response(
    nullBody || response.webSocket ? null : response.body,
    init,
  );
  if (response.webSocket && rebuilt.webSocket !== response.webSocket) {
    Object.defineProperty(rebuilt, "webSocket", {
      value: response.webSocket,
      configurable: true,
    });
  }
  return {
    stripped,
    dropped,
    response: rebuilt,
  };
}
