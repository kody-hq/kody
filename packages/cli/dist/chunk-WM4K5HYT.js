import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// ../shared/src/package-app-cookie-name.ts
var packageAppCookieNameDroppedLabel = "package-app-set-cookie-name-dropped";
var packageAppOwnCookieNameSource = `function __kodyIsPackageAppOwnCookieName(name, prefix) {
	return name.startsWith(prefix) ||
		name.startsWith('__Host-' + prefix) ||
		name.startsWith('__Secure-' + prefix);
}`;

// ../shared/src/kody-dev-error.ts
var kodyDevErrorHeader = "x-kody-dev-error";

// src/dev/dev-protocol.ts
var appLogMarker = "kody-dev-log";
var devRequestIdHeader = "x-kody-dev-request";

export {
  packageAppCookieNameDroppedLabel,
  packageAppOwnCookieNameSource,
  kodyDevErrorHeader,
  appLogMarker,
  devRequestIdHeader
};
