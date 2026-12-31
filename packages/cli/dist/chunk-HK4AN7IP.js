import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  redactKodyCredentials
} from "./chunk-KLWZNGUQ.js";
import {
  ecpBuildLogLineLimit,
  ecpBuildLogMaxChars,
  ecpBuildLogMaxLines
} from "./chunk-JKEQPHZU.js";

// src/execution-context/build-output.ts
import { stripVTControlCharacters } from "node:util";
function uploadedMessage({ done, total, unit }) {
  const name = unit ?? "chunk";
  return total ? "Uploaded " + done + " of " + total + " " + name + (total === 1 ? "." : "s.") : "Reusing all uploaded " + name + "s.";
}
function contextBuildOutput(runId, source, send) {
  const password = source.clone.token.split("?expires=")[0] ?? "";
  return builderTranscript(
    [
      source.clone.token,
      password,
      source.upload.ticket,
      Buffer.from("x:" + password).toString("base64")
    ],
    (offset, lines, upload) => send(runId, offset, lines, upload)
  );
}
function builderTranscript(credentials, send) {
  const secrets = [
    ...new Set(
      credentials.filter(Boolean).flatMap((value) => [
        value,
        encodeURIComponent(value),
        Buffer.from(value).toString("base64")
      ])
    )
  ];
  const lines = [];
  let lastUpload;
  let offset = 0;
  let chars = 0;
  let timer;
  let closed = false;
  let limited = false;
  const steps = 20;
  const reserved = 2 * (steps + 1);
  const lastStep = { asset: -1, chunk: -1 };
  const tail = [];
  const tailLimit = 24;
  const tailChars = 16 * 1024;
  let tailSize = 0;
  const flush = () => {
    clearTimeout(timer);
    timer = void 0;
    if (offset === lines.length) return;
    if (lastUpload && lastUpload.at >= offset) {
      const { at, progress } = lastUpload;
      if (offset < at) send(offset, lines.slice(offset, at));
      send(at, [lines[at]], progress);
      offset = at + 1;
    }
    if (offset < lines.length) send(offset, lines.slice(offset));
    offset = lines.length;
  };
  const limit = "[warn] Builder output limit reached. Some console lines were omitted.";
  return {
    line(value, upload) {
      if (closed) return;
      let text = stripVTControlCharacters(value);
      for (const secret of secrets) text = text.replaceAll(secret, "[redacted]");
      text = redactKodyCredentials(text);
      if (text.length > ecpBuildLogLineLimit)
        text = "[warn] Oversized builder log entry omitted.";
      if (!limited && (lines.length >= ecpBuildLogMaxLines - reserved - tailLimit - 2 || chars + text.length + limit.length + reserved * 80 + tailChars + 80 > ecpBuildLogMaxChars)) {
        limited = true;
        lines.push(limit);
        flush();
      }
      if (limited && !upload) {
        tail.push(text);
        tailSize += text.length;
        while (tail.length > tailLimit || tailSize > tailChars)
          tailSize -= tail.shift().length;
        return;
      }
      if (upload) {
        if (limited) {
          const step = upload.total ? Math.floor(steps * upload.done / upload.total) : steps;
          const unit = upload.unit ?? "chunk";
          if (step <= lastStep[unit]) return;
          lastStep[unit] = step;
          text = uploadedMessage(upload);
          tail.length = 0;
          tailSize = 0;
        }
        lastUpload = { at: lines.length, progress: upload };
      }
      lines.push(text);
      chars += text.length;
      if (upload) return flush();
      timer ??= setTimeout(flush, 200);
    },
    finish(failed = false) {
      if (closed) return;
      closed = true;
      if (failed && tail.length)
        lines.push("[error] Builder failed. Final output follows.", ...tail);
      tail.length = 0;
      flush();
    },
    replay() {
      offset = 0;
      flush();
    }
  };
}

export {
  uploadedMessage,
  contextBuildOutput,
  builderTranscript
};
