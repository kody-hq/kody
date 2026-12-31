import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  ticketFetch
} from "./chunk-S65IDIQT.js";
import {
  builderTranscript
} from "./chunk-HK4AN7IP.js";

// src/local-build-output.ts
function localBuildOutput(fetchFn, ticket) {
  let pending = Promise.resolve();
  let limit = Infinity;
  let stopped = false;
  let cursor = 0;
  const close = new AbortController();
  function queue(offset, lines, upload, failed = false) {
    pending = pending.then(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (stopped && !failed || close.signal.aborted || Date.now() >= limit)
          return;
        try {
          await ticketFetch(fetchFn, ticket, "/log", {
            method: "POST",
            signal: AbortSignal.any([close.signal, AbortSignal.timeout(1500)]),
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              offset,
              lines,
              ...upload ? { upload } : {},
              ...failed ? { failed } : {}
            })
          });
          return;
        } catch {
          if (attempt) stopped = true;
        }
      }
    });
  }
  const output = builderTranscript([ticket.ticket], (offset, lines, upload) => {
    cursor = offset + lines.length;
    let batch = [];
    let bytes = 0;
    for (const line of lines) {
      const size = Buffer.byteLength(JSON.stringify(line)) + 1;
      if (batch.length >= 32 || bytes + size > 128 * 1024) {
        queue(offset, batch);
        offset += batch.length;
        batch = [];
        bytes = 0;
      }
      batch.push(line);
      bytes += size;
    }
    if (batch.length) queue(offset, batch, upload);
  });
  return {
    line: output.line,
    async finish(failed = false) {
      output.finish(failed);
      if (failed) queue(cursor, [], void 0, true);
      limit = Date.now() + 2e3;
      const timeout = setTimeout(() => close.abort(), 2e3);
      try {
        await pending;
      } finally {
        clearTimeout(timeout);
      }
    }
  };
}

export {
  localBuildOutput
};
