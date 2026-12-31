#!/usr/bin/env node
import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  refreshInstalledSkills
} from "./chunk-KF6W3RN7.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/skill-refresh.ts
function readOrigin(argv) {
  const index = argv.indexOf("--origin");
  if (index < 0) return void 0;
  const value = argv[index + 1];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : void 0;
}
await refreshInstalledSkills({
  origin: readOrigin(process.argv.slice(2))
}).catch(() => {
});
