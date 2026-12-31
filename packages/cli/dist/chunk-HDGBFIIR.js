import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/content-type.ts
var contentTypesByExtension = {
  avif: "image/avif",
  css: "text/css; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  gif: "image/gif",
  htm: "text/html; charset=utf-8",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  ogv: "video/ogg",
  otf: "font/otf",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml; charset=utf-8",
  ttf: "font/ttf",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  wav: "audio/wav",
  webm: "video/webm",
  webmanifest: "application/manifest+json; charset=utf-8",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
  xml: "application/xml; charset=utf-8"
};
function inferFileContentType(path) {
  const name = path.split(/[\\/]/).pop() ?? "";
  const separator = name.lastIndexOf(".");
  const extension = separator <= 0 ? "" : name.slice(separator + 1).toLowerCase();
  return Object.hasOwn(contentTypesByExtension, extension) ? contentTypesByExtension[extension] : "application/octet-stream";
}

export {
  inferFileContentType
};
