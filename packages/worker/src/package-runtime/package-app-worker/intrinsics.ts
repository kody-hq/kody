// Intrinsics the trusted paths call, captured when the entry module loads,
// before any package code has run in this isolate (GHSA-5fv3).
export const reflectApplyCaptured = Reflect.apply;
export const MapCaptured = Map;
export const mapSetCaptured = Map.prototype.set;
export const objectFreezeCaptured = Object.freeze;
export const RequestCaptured = Request;
export const stringTrimCaptured = String.prototype.trim;
export const stringStartsWithCaptured = String.prototype.startsWith;
export const jsonParseCaptured = JSON.parse;
export const ProxyCaptured = Proxy;
export const arrayIncludesCaptured = Array.prototype.includes;
