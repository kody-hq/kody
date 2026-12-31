#!/usr/bin/env node
import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  resolveCommand,
  runCli
} from "./chunk-LFJZHNCM.js";
import "./chunk-J2PN4FNK.js";
import "./chunk-BZ5GGEDV.js";
import "./chunk-VFN2A2JR.js";
import "./chunk-C4P4ZZEZ.js";
import "./chunk-4IXWCA3X.js";
import "./chunk-C5IMDLY7.js";
import "./chunk-QTGZCGZ2.js";
import "./chunk-PR56LK3J.js";
import "./chunk-F6ERMPRQ.js";
import "./chunk-ASXBMH4Z.js";
import "./chunk-QN7XUILZ.js";
import "./chunk-YMQTU32J.js";
import "./chunk-MMKCVH7T.js";
import "./chunk-BEF6OCG7.js";
import "./chunk-ET7TFWXH.js";
import "./chunk-AQ2ZTVLN.js";
import "./chunk-IA54KTZS.js";
import "./chunk-AVZBNYZ7.js";
import "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import "./chunk-XGSAJ47H.js";
import "./chunk-SACM57UX.js";
import "./chunk-DMQND47D.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/bin.ts
var code = await runCli();
if (code === 130 && process.stdout.writableLength > 0 && resolveCommand(process.argv.slice(2)).command === "chat")
  process.exit(code);
process.exitCode = code;
