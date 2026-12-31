import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);
import {
  inferFileContentType
} from "./chunk-HDGBFIIR.js";
import {
  abortOnInterrupt
} from "./chunk-5UOOKQMI.js";
import {
  dnsSafeUsernamePattern
} from "./chunk-RWEHXNBT.js";
import {
  redactKodyCredentials
} from "./chunk-KLWZNGUQ.js";
import "./chunk-AXHBQLFY.js";
import {
  chatCommands,
  chatFlagOptions,
  chatUsage
} from "./chunk-BZ5GGEDV.js";
import {
  redact
} from "./chunk-YMQTU32J.js";
import {
  OpenApiError,
  callOpenApiOperation
} from "./chunk-AVZBNYZ7.js";
import "./chunk-5ITO4A65.js";
import "./chunk-BVPGVMHT.js";
import "./chunk-JKEQPHZU.js";
import "./chunk-SDKCMUIB.js";
import "./chunk-KAHVE5CQ.js";
import "./chunk-TYQE62CS.js";
import "./chunk-YONLTW2W.js";
import {
  networkErrorCauseCode
} from "./chunk-XGSAJ47H.js";
import "./chunk-XC3KBVEO.js";
import "./chunk-G3ETQIRG.js";
import "./chunk-XNDQ27F5.js";

// src/chat-files.ts
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import timers from "node:timers/promises";

// src/chat-retry.ts
function chatRetrySeconds(error, failures) {
  let retryAfter = 0;
  if (error instanceof OpenApiError) {
    if (error.sent === void 0 && error.status !== 408 && error.status !== 429 && (error.status ?? 0) < 500)
      return null;
    retryAfter = error.retryAfterSeconds ?? 0;
  } else if (!(error instanceof DOMException && error.name === "TimeoutError") && // A response body can fail after fetch returned its headers.
  !(error instanceof TypeError && networkErrorCauseCode(error) !== null))
    return null;
  if (retryAfter > 2147483) return null;
  return Math.max(Math.min(30, 2 ** failures), retryAfter);
}

// src/chat-files.ts
var chunkBytes = 192 * 1024;
var maxFileBytes = 1024 ** 3;
async function transferChunk(input) {
  for (let failures = 0; ; failures++) {
    input.signal?.throwIfAborted();
    try {
      return await callOpenApiOperation(input);
    } catch (error) {
      const seconds = chatRetrySeconds(error, failures);
      if (failures >= 2 || seconds === null || seconds > 15) throw error;
      await timers.setTimeout(seconds * 1e3, void 0, {
        signal: input.signal
      });
    }
  }
}
async function uploadChatFile(client, input) {
  const file = await open(input.path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Choose a regular file to upload.");
    const { size } = stat;
    if (size > maxFileBytes)
      throw new Error("An attachment can be at most 1 GiB.");
    const name = basename(input.path);
    const mediaType = input.mediaType ?? inferFileContentType(name).split(";")[0];
    const uploadId = randomUUID();
    const buffer = Buffer.allocUnsafe(chunkBytes);
    let offset = 0;
    let id;
    for (; ; ) {
      client.signal?.throwIfAborted();
      const length = Math.min(chunkBytes, size - offset);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await file.read(
          buffer,
          filled,
          length - filled,
          null
        );
        if (!bytesRead)
          throw new Error("The file changed during upload. Try again.");
        filled += bytesRead;
      }
      const final = offset + filled === size;
      const result = await transferChunk({
        ...client,
        operationId: "chatUpload",
        params: {
          room_id: input.roomId,
          upload_id: uploadId,
          name,
          media_type: mediaType,
          offset,
          content: buffer.subarray(0, filled).toString("base64"),
          final
        }
      });
      if (typeof result?.id !== "string" || !result.id || id && id !== result.id || result.nextOffset !== offset + filled || result.complete !== final) {
        throw new Error("Kody did not acknowledge the expected upload chunk.");
      }
      if (final)
        return {
          id: result.id,
          nextOffset: size,
          complete: true,
          name,
          mediaType,
          bytes: size
        };
      id = result.id;
      offset = result.nextOffset;
    }
  } finally {
    await file.close();
  }
}
function decodeChunk(chunk, offset) {
  if (typeof chunk?.name !== "string" || typeof chunk.mediaType !== "string" || !Number.isSafeInteger(chunk.bytes) || chunk.bytes < 0 || chunk.bytes > maxFileBytes || typeof chunk.content !== "string" || chunk.content.length > chunkBytes / 3 * 4)
    throw new Error("Kody returned invalid attachment metadata or content.");
  const bytes = Buffer.from(chunk.content, "base64");
  const end = offset + bytes.length;
  if (bytes.toString("base64") !== chunk.content || !bytes.length && chunk.bytes !== 0 || end > chunk.bytes || chunk.nextOffset !== (end === chunk.bytes ? null : end))
    throw new Error("Kody returned a corrupt or incomplete attachment chunk.");
  return bytes;
}
async function downloadChatFile(client, input) {
  const { out } = input;
  if (await lstat(out).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  }))
    throw new Error("The --out path already exists. Choose a new file.");
  const temporary = join(dirname(out), `.kody-chat-${randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 384);
  try {
    let offset = 0;
    let metadata;
    try {
      for (; ; ) {
        client.signal?.throwIfAborted();
        const chunk = await transferChunk({
          ...client,
          operationId: "chatDownload",
          params: {
            room_id: input.roomId,
            attachment_id: input.attachmentId,
            offset,
            length: chunkBytes
          }
        });
        const data = decodeChunk(chunk, offset);
        const { name, mediaType, bytes } = chunk;
        metadata ??= { name, mediaType, bytes };
        if (name !== metadata.name || mediaType !== metadata.mediaType || bytes !== metadata.bytes) {
          throw new Error("Attachment metadata changed during download.");
        }
        await file.writeFile(data);
        if (chunk.nextOffset === null) break;
        offset = chunk.nextOffset;
      }
    } finally {
      await file.close();
    }
    client.signal?.throwIfAborted();
    await link(temporary, out);
    return { ...metadata, out };
  } finally {
    await unlink(temporary);
  }
}

// src/chat-plan.ts
import { readFileSync, statSync } from "node:fs";
import { basename as basename2 } from "node:path";

// ../shared/src/handle-rules.ts
function normalizeHandle(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}
function isCanonicalHandle(value) {
  return typeof value === "string" && dnsSafeUsernamePattern.test(value);
}

// ../shared/src/chat-mentions.ts
var chatAgentNamePattern = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._’'-]*$/u;
var maxBotMentions = 8;
function* chatMentions(text) {
  const plain = text.replace(
    /\[[^[\]\n]*\]\([^()\n]*\)|(?:https?:\/\/|mailto:|www\.)\S+/gi,
    (link2) => " ".repeat(link2.length)
  );
  const tokens = /(?:^|[\s,])[([{"'“‘]*(@(team\/)?([a-z0-9-]+))(?=$|[\s,!?;:)}\]"'”’…]|\.(?![\w-]))/gi;
  for (const match of plain.matchAll(tokens)) {
    const mention = match[1];
    const handle = normalizeHandle(match[3]);
    if (!mention || !isCanonicalHandle(handle)) continue;
    yield {
      mention,
      handle,
      team: !!match[2],
      end: match.index + match[0].length
    };
  }
}

// src/chat-plan.ts
var commonFlags = ["account", "api-url", "mcp-url", "org", "token", "json"];
function checkFlags(action, values) {
  const allowed = /* @__PURE__ */ new Set([
    ...commonFlags,
    ...chatCommands[action].flags
  ]);
  for (const [name, value] of Object.entries(values)) {
    if (!allowed.has(name)) {
      throw new Error(
        `--${name} is not used with \`kody chat ${action}\`.
Usage: ${chatUsage(action)}`
      );
    }
    const option = chatFlagOptions[name];
    if (name === "json" || option?.type === "boolean") {
      if (value !== true) throw new Error(`--${name} takes no value.`);
    } else {
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (typeof entry !== "string" || !entry.trim())
          throw new Error(`--${name} needs a value.`);
        if (!commonFlags.includes(name)) checkForCredentials(entry);
      }
    }
  }
}
function redactChatText(value) {
  return redact(
    redactKodyCredentials(value).replace(
      /(authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic))\s+[^\s"',}]+/gi,
      "$1 [redacted]"
    )
  );
}
function checkForCredentials(value) {
  if (redactChatText(value) !== value)
    throw new Error("Remove credentials before sharing content in chat.");
}
function integer(value, label, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (typeof value !== "string" || !/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be an integer from ${min} to ${max}.`);
  }
  return n;
}
function transcriptLines(path) {
  const file = statSync(path);
  if (!file.isFile() || file.size > 65536)
    throw new Error("Use a transcript JSON file up to 64 KiB.");
  const contents = readFileSync(path, "utf8");
  checkForCredentials(contents);
  let cues;
  try {
    cues = JSON.parse(contents);
  } catch {
    throw new Error("Invalid JSON in --cues-file.");
  }
  if (!Array.isArray(cues) || !cues.length || cues.length > 8 || cues.some(
    (cue) => !cue || typeof cue.text !== "string" || !cue.text.trim() || !Number.isSafeInteger(cue.start_ms) || !Number.isSafeInteger(cue.end_ms) || cue.start_ms < 0 || cue.start_ms >= cue.end_ms || !cue.speaker?.kind
  ))
    throw new Error(
      "Use 1\u20138 transcript lines with start_ms, end_ms, text and speaker."
    );
  checkForCredentials(JSON.stringify(cues));
  return cues;
}
function uuid(value, label) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) {
    throw new Error(`${label} must be a UUID.`);
  }
  return value;
}
function username(value) {
  const name = value.trim().replace(/^@/, "");
  if (!/^[a-zA-Z\d_-]{1,64}$/.test(name))
    throw new Error("Pass a Kody username.");
  return name;
}
function botMentions(entries, text) {
  const spoken = text === void 0;
  const flag = spoken ? "--voice-target" : "--mention-bot";
  if (entries.length > maxBotMentions)
    throw new Error(
      `Use ${flag} at most ${maxBotMentions} times per ${spoken ? "transcript" : "message"}.`
    );
  const handles = /* @__PURE__ */ new Set();
  for (const { handle, team } of chatMentions(text ?? "")) {
    if (!team) handles.add(handle);
  }
  const participants = /* @__PURE__ */ new Set();
  return entries.map((entry, index) => {
    const match = /^([^=]+)=([a-f0-9]{32})$/.exec(entry);
    if (!match || !isCanonicalHandle(match[1]))
      throw new Error(
        `Use ${flag} <handle>=<participant-id> with the botHandle (3\u201332 lowercase characters, no @) and 32-digit lowercase hex actor.id from chat read --json.`
      );
    const [, handle, participantId] = match;
    if (spoken) {
      if (handles.has(handle) || participants.has(participantId))
        throw new Error("Specify each bot only once for --voice-target.");
      handles.add(handle);
    } else if (!handles.delete(handle) || participants.has(participantId))
      throw new Error(
        `Include a matching @handle in the message text for --mention-bot #${index + 1}. Specify each bot only once.`
      );
    participants.add(participantId);
    return { handle, participant_id: participantId };
  });
}
async function readMessage(stdin) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    const data = Buffer.from(chunk);
    bytes += data.byteLength;
    if (bytes > 4 * 16e3)
      throw new Error(
        "Chat text exceeds 16,000 characters. Use `kody chat upload` for files."
      );
    chunks.push(data);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}
async function parseChatCommand(input, stdin) {
  const [raw, ...args] = input.positionals;
  const { values } = input;
  if (raw === "dm")
    throw new Error(
      "Start a direct message in Messages at /account/messages in your signed-in browser."
    );
  if (!raw || !Object.hasOwn(chatCommands, raw))
    throw new Error(
      "Usage: kody chat <command> [--org <slug>] [--json]. Run `kody chat --help` for commands."
    );
  const action = raw;
  checkFlags(action, values);
  const checkArgs = (min, max = min) => {
    if (args.length < min || args.length > max || args.some((arg) => !arg.trim()))
      throw new Error(`Usage: ${chatUsage(action)}`);
    for (const arg of args) checkForCredentials(arg);
  };
  const [first, second, third, fourth] = args;
  const roomId = first?.trim();
  const threadId = values.thread === void 0 ? void 0 : integer(values.thread, "--thread");
  const room = { room_id: roomId, ...threadId && { thread_id: threadId } };
  const limit = values.limit === void 0 ? void 0 : integer(values.limit, "--limit", 1, 100);
  switch (action) {
    case "list":
      checkArgs(0);
      return {
        operation: "chatList",
        params: values.unread ? { include_unread: true } : {}
      };
    case "create":
      checkArgs(1);
      return { operation: "chatCreate", params: { name: first.trim() } };
    case "join": {
      checkArgs(1);
      const name = values.name?.trim();
      if (name && (name.length > 40 || !chatAgentNamePattern.test(name)))
        throw new Error(
          "Use --name with 1\u201340 characters starting with a letter or number. Spaces, apostrophes, hyphens, underscores and periods are allowed."
        );
      return {
        operation: "chatJoin",
        params: { ...room, ...name && { name } }
      };
    }
    case "invite":
      checkArgs(2);
      if (values.preset !== void 0 && !["read", "use", "contribute"].includes(String(values.preset)))
        throw new Error("Choose --preset read, use, or contribute.");
      return {
        operation: "chatInvite",
        params: {
          ...room,
          username: username(second),
          ...values.preset !== void 0 && { preset: values.preset }
        }
      };
    case "subscribe":
      checkArgs(2);
      if (!["all", "mentions", "muted"].includes(second))
        throw new Error(
          "Choose a notification mode of all, mentions, or muted."
        );
      return { operation: "chatSubscribe", params: { ...room, mode: second } };
    case "seen":
      checkArgs(2);
      return {
        operation: "chatSeen",
        params: { ...room, sequence: integer(second, "sequence", 0) }
      };
    case "activity": {
      checkArgs(2);
      if (!["acknowledged", "responding", "idle"].includes(second))
        throw new Error(
          "Choose acknowledged, responding, or idle. Typing is web-only."
        );
      if (second === "acknowledged" && values.sequence === void 0)
        throw new Error("acknowledged requires --sequence <n> for the message.");
      if (second === "idle" && values.sequence !== void 0)
        throw new Error(
          "Omit --sequence for idle. Use --thread <n> to clear a thread."
        );
      return {
        operation: "chatActivity",
        params: {
          ...room,
          state: second,
          ...values.sequence === void 0 ? {} : { sequence: integer(values.sequence, "--sequence") }
        }
      };
    }
    case "read":
    case "tail": {
      checkArgs(1);
      const after = values.after === void 0 ? void 0 : integer(values.after, "--after", 0);
      if (action === "tail")
        return {
          operation: "tail",
          threadId,
          roomId,
          after,
          limit,
          once: values.once === true,
          notifications: values.notifications === true
        };
      if (after !== void 0 && values.before !== void 0)
        throw new Error("Use only one of --after and --before.");
      if (after === void 0 && values["wait-ms"] !== void 0)
        throw new Error("--wait-ms requires --after.");
      if (values["include-trust"] && !values.json)
        throw new Error("--include-trust requires --json.");
      return {
        operation: "chatRead",
        includeTrust: values["include-trust"] === true,
        params: {
          ...room,
          ...values.notifications ? { notifications_only: true } : {},
          ...after === void 0 ? {} : { after },
          ...limit === void 0 ? {} : { limit },
          ...values.before === void 0 ? {} : { before: integer(values.before, "--before") },
          ...values["wait-ms"] === void 0 ? {} : { wait_ms: integer(values["wait-ms"], "--wait-ms", 0, 2e4) }
        }
      };
    }
    case "send": {
      checkArgs(1, 2);
      const text = second === "-" ? await readMessage(stdin) : second?.trim();
      const attachments = values.attachment;
      const mentions = values["mention-bot"];
      const choices = values.choice?.map(
        (choice) => choice.trim()
      );
      const to = values.to;
      const participantId = values["to-participant"];
      if (participantId && participantId.length > 128)
        throw new Error("Use the room participant\u2019s actor.id from chat read.");
      if (text) {
        checkForCredentials(text);
        if (text.length > 16e3)
          throw new Error(
            "Chat text exceeds 16,000 characters. Use `kody chat upload` for files."
          );
      }
      if (!text && !attachments?.length)
        throw new Error("Pass message text, - for stdin, or --attachment <id>.");
      if (attachments && attachments.length > 8)
        throw new Error("Send at most eight attachments at once.");
      if (to || choices || values.approval || participantId) {
        if (!to || !text || !choices || choices.length < 2 || choices.length > 8 || new Set(choices).size !== choices.length) {
          throw new Error(
            "A question needs text, --to <username>, and two to eight distinct --choice values."
          );
        }
      }
      return {
        operation: "chatSend",
        params: {
          ...room,
          ...text ? { text } : {},
          ...attachments ? { attachments } : {},
          ...mentions ? { bot_mentions: botMentions(mentions, text ?? "") } : {},
          ...values["client-id"] ? { client_id: uuid(String(values["client-id"]), "--client-id") } : {},
          ...values["reply-to"] ? { reply_to: integer(values["reply-to"], "--reply-to") } : {},
          ...to && choices ? {
            question: {
              to: username(to),
              ...participantId && { participant_id: participantId },
              choices,
              ...values.approval ? { approval: true } : {}
            }
          } : {}
        }
      };
    }
    case "react":
      checkArgs(3);
      return {
        operation: "chatReact",
        params: {
          ...room,
          sequence: integer(second, "sequence"),
          emoji: third,
          active: !values.remove
        }
      };
    case "answer":
      checkArgs(3);
      return {
        operation: "chatAnswer",
        params: {
          ...room,
          sequence: integer(second, "sequence"),
          choice: third
        }
      };
    case "pause":
    case "resume":
    case "leave":
      checkArgs(1);
      return { operation: "chatControl", params: { ...room, action } };
    case "stop":
    case "allow":
      checkArgs(2);
      return {
        operation: "chatControl",
        params: { ...room, action, participant_id: second }
      };
    case "upload": {
      checkArgs(2);
      const mediaType = values["media-type"];
      if (mediaType && !/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/.test(mediaType))
        throw new Error("Use --media-type type/subtype, such as image/png.");
      if (!basename2(second) || second === "-")
        throw new Error("Pass a local file path to upload.");
      return { operation: "upload", roomId, path: second, mediaType };
    }
    case "download": {
      checkArgs(2);
      const out = values.out;
      if (!out || out === "-")
        throw new Error(
          "Use --out <path> to save the attachment to a new file."
        );
      return { operation: "download", roomId, attachmentId: second, out };
    }
    case "stream-read":
      checkArgs(2);
      return {
        operation: "chatStreamRead",
        params: {
          ...room,
          stream_id: uuid(second, "stream ID"),
          ...values["wait-ms"] === void 0 ? {} : { wait_ms: integer(values["wait-ms"], "--wait-ms", 0, 2e4) },
          ...values.from === void 0 ? {} : { from: integer(values.from, "--from", 0) },
          ...limit === void 0 ? {} : { limit }
        }
      };
    case "import": {
      checkArgs(3);
      const title = String(values.title ?? "").trim();
      const source = String(values["original-source"] ?? "").trim();
      const date = values["original-date"] === void 0 ? void 0 : String(values["original-date"]);
      if (!title || title.length > 120 || !source || source.length > 64)
        throw new Error(
          "Set --title (1\u2013120 characters) and --original-source (1\u201364 characters)."
        );
      if (date !== void 0 && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date))
        throw new Error(
          "Give a valid --original-date in YYYY-MM-DD format or omit it."
        );
      return {
        operation: "chatStream",
        params: {
          ...room,
          stream_id: uuid(second, "stream ID"),
          index: 0,
          final: true,
          title,
          archive: { source, ...date && { date } },
          attachment_id: uuid(third, "attachment ID")
        }
      };
    }
    case "stream": {
      const file = values["cues-file"];
      checkArgs(values.final || file ? 3 : 4, 4);
      const index = integer(third, "index", 0);
      const title = values.title === void 0 ? void 0 : String(values.title).trim();
      if (title && (index || title.length > 120))
        throw new Error("Use --title on part zero with at most 120 characters.");
      const layout = values["audio-layout"];
      const source = values["source-stream"];
      const voice = values["voice-target"];
      if (voice && (index || !file || values.final))
        throw new Error(
          "Use --voice-target with --cues-file on live part zero without --final."
        );
      if (layout && (index !== 0 || !fourth || !["mixed", "tab-mic"].includes(String(layout))))
        throw new Error(
          "Use --audio-layout mixed or tab-mic with the first recording attachment."
        );
      if (file && fourth)
        throw new Error("Use --cues-file or an attachment ID.");
      if (source && (index !== 0 || !file))
        throw new Error("Use --source-stream with --cues-file on part zero.");
      if (!fourth && !file && index === 0)
        throw new Error("The first media segment needs an attachment ID.");
      return {
        operation: "chatStream",
        params: {
          ...room,
          stream_id: uuid(second, "stream ID"),
          index,
          ...title && { title },
          ...fourth ? { attachment_id: fourth } : {},
          ...Boolean(layout) && { audio_layout: layout },
          ...Boolean(source) && {
            source_stream_id: uuid(String(source), "source stream ID")
          },
          ...Boolean(file) && { cues: transcriptLines(String(file)) },
          ...voice && { voice_targets: botMentions(voice) },
          final: values.final === true
        }
      };
    }
  }
}

// src/chat-stream.ts
import timers2 from "node:timers/promises";
async function readStreamParts(client, params) {
  const page = await callOpenApiOperation({
    ...client,
    operationId: "chatStreamRead",
    params
  });
  const from = params.from ?? 0;
  if (!Array.isArray(page?.parts) || page.parts.length > (params.limit ?? 100) || typeof page.hasMore !== "boolean" || !Number.isSafeInteger(page.next) || page.next !== from + page.parts.length)
    throw new Error("Kody returned an invalid page of media parts.");
  for (const [i, part] of page.parts.entries()) {
    assertChatEvent(part);
    if (part.type !== "media" || part.streamId !== params.stream_id || part.index !== from + i)
      throw new Error("Kody returned unexpected media parts for this stream.");
  }
  return page;
}
function assertChatEvent(event) {
  if (!Number.isSafeInteger(event?.sequence) || event.sequence <= 0 || typeof event.actor?.id !== "string" || !event.actor.id || typeof event.actor.username !== "string" || typeof event.actor.name !== "string" || !["human", "agent"].includes(event.actor.kind) || typeof event.at !== "string" || typeof event.type !== "string") {
    throw new Error(
      "Kody returned a chat event without a valid sequence or sender."
    );
  }
}
async function readChatPage(client, params) {
  const page = await callOpenApiOperation({
    ...client,
    operationId: "chatRead",
    params
  });
  if (page?.room?.id !== params.room_id || !Array.isArray(page.events) || page.events.length > (params.limit ?? 100) || !Number.isSafeInteger(page.cursor) || page.cursor < 0 || typeof page.hasMore !== "boolean") {
    throw new Error("Kody returned an invalid chat page for this room.");
  }
  if (params.thread_id !== void 0) {
    const root = page.threadRoot;
    if (!root)
      throw new Error("Kody returned a chat page without the requested thread.");
    assertChatEvent(root);
    if (!(root.type === "message" && root.sequence === params.thread_id && !root.threadId) && !(root.type === "media" && root.threadId === params.thread_id))
      throw new Error("Kody returned an unexpected thread root.");
  }
  let previous = 0;
  for (const event of page.events) {
    assertChatEvent(event);
    if (params.thread_id !== void 0 && event.threadId !== params.thread_id)
      throw new Error("Kody returned an event outside the requested thread.");
    if (event.sequence < previous) {
      throw new Error("Kody returned chat events out of order.");
    }
    previous = event.sequence;
  }
  if (page.cursor < previous || params.after !== void 0 && page.cursor < params.after || params.before !== void 0 && previous >= params.before)
    throw new Error(
      "Kody returned a chat page outside the requested cursor range."
    );
  return page;
}
async function tailChat(input) {
  const { signal, roomId, limit } = input;
  let after = input.after;
  let more = false;
  let failures = 0;
  for (; ; ) {
    signal.throwIfAborted();
    const wait = after === void 0 || more ? 0 : 15e3;
    const start = performance.now();
    const timeout = AbortSignal.timeout(3e4);
    let page;
    try {
      page = await readChatPage(
        { ...input.client, signal: AbortSignal.any([signal, timeout]) },
        {
          room_id: roomId,
          ...input.threadId && { thread_id: input.threadId },
          ...after === void 0 ? {} : { after },
          ...limit === void 0 ? {} : { limit },
          wait_ms: wait,
          presence: true,
          ...input.notifications ? { notifications_only: true } : {}
        }
      );
    } catch (error) {
      signal.throwIfAborted();
      if (input.once && timeout.aborted)
        throw new Error(
          "Chat read timed out after 30 seconds. Resume with --after and your last processed cursor.",
          { cause: error }
        );
      const seconds = chatRetrySeconds(
        timeout.aborted ? timeout.reason : error,
        failures++
      );
      if (input.once || seconds === null) throw error;
      input.stderr(
        `kody chat tail: connection interrupted. Retrying in ${seconds}s.
`
      );
      await timers2.setTimeout(seconds * 1e3, void 0, { signal });
      continue;
    }
    failures = 0;
    const before = after;
    for (const event of page.events) {
      signal.throwIfAborted();
      if (after !== void 0 && event.sequence <= after) continue;
      await input.emit(event);
      after = event.sequence;
    }
    if (input.once) return;
    const emitted = after !== before;
    if (after === void 0 || (input.notifications || input.threadId !== void 0) && page.cursor > after)
      after = page.cursor;
    more = before !== void 0 && page.hasMore && after !== before;
    if (before !== void 0 && !emitted && !more) {
      const remaining = 1e3 - (performance.now() - start);
      if (remaining > 0)
        await timers2.setTimeout(remaining, void 0, { signal });
    }
  }
}

// src/chat-commands.ts
function formatRoom(room) {
  return [
    room.id,
    room.kind,
    room.name,
    room.unreadCount === void 0 ? "" : `${room.unreadCount} unread`,
    room.href
  ].filter(Boolean).join("  ");
}
function formatActor(actor) {
  return [
    actor.kind,
    `@${actor.username}`,
    actor.name,
    actor.source,
    `(${actor.id})`
  ].filter(Boolean).join(" ");
}
function formatAttachment(file) {
  return `[${file.name}, ${file.bytes} bytes, ${file.id}]`;
}
function formatCue({ start_ms, end_ms, text, speaker }, layout) {
  let label = "Unknown speaker";
  if (speaker.kind === "provider")
    label = (speaker.name ?? speaker.id) + " \xB7 " + speaker.provider;
  if (speaker.kind === "diarized") label = "Speaker " + (speaker.cluster + 1);
  if (speaker.kind === "channel")
    label = layout === "tab-mic" && speaker.channel < 2 ? speaker.channel === 0 ? "Tab audio" : "Microphone" : "Channel " + (speaker.channel + 1);
  return "[" + start_ms + "\u2013" + end_ms + " ms \xB7 " + label + "] " + text;
}
function formatEvent(event) {
  const details = [
    `#${event.sequence}`,
    event.at,
    formatActor(event.actor),
    event.type
  ];
  if (event.threadId) details.push(`thread #${event.threadId}`);
  if (event.threadCount) details.push(`[${event.threadCount} in thread]`);
  switch (event.type) {
    case "message":
      if (event.replyTo) details.push(`\u21AA #${event.replyTo}`);
      for (const bot of event.botMentions ?? [])
        details.push(`[mentions bot @${bot.handle} (${bot.participant_id})]`);
      if (event.text) details.push(event.text);
      for (const file of event.attachments ?? [])
        details.push(formatAttachment(file));
      if (event.question) {
        const { to, choices, approval } = event.question;
        details.push(
          `[${approval ? "website approval" : "question"} for @${to}: ${choices.join(" | ")}]`
        );
      }
      if (event.answer)
        details.push(
          `[${formatActor(event.answer.actor)} answered ${event.answer.choice}]`
        );
      for (const reaction of event.reactions ?? [])
        details.push(`${reaction.emoji} \xD7${reaction.by.length}`);
      break;
    case "reaction":
      details.push(`#${event.target}`, event.active ? "+" : "\u2212", event.emoji);
      break;
    case "answer":
      details.push(`#${event.target}`, event.choice);
      break;
    case "control":
      details.push(event.action);
      if (event.participantId) details.push(event.participantId);
      if (event.username) details.push(`@${event.username}`);
      break;
    case "media":
      for (const bot of event.botMentions ?? [])
        details.push(`[spoken call to @${bot.handle} (${bot.participant_id})]`);
      if (event.title) details.push(event.title);
      if (event.archive)
        details.push(
          "[Imported history \xB7 " + [event.archive.source, event.archive.date].filter(Boolean).join(" \xB7 ") + "]"
        );
      details.push(`${event.streamId}[${event.index}]`);
      if (event.attachment) details.push(formatAttachment(event.attachment));
      if (event.sourceStreamId) details.push("source " + event.sourceStreamId);
      if (event.cues)
        details.push(
          "[unverified speaker labels]",
          ...event.cues.map((cue) => formatCue(cue, event.audioLayout))
        );
      if (event.interrupted) details.push("(interrupted)");
      else if (event.final) details.push("(end)");
      break;
  }
  return details.join("  ");
}
function line(text) {
  return text.replace(
    /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    (char) => char === "\n" ? "\\n" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}
function formatActivity({
  state,
  sequence,
  threadId,
  expiresAt
}) {
  const target = sequence ? `${state === "responding" ? " to" : ""} #${sequence}` : "";
  const thread = threadId ? ` in thread #${threadId}` : "";
  return `${state}${target}${thread} until ${expiresAt}`;
}
function formatPage(page) {
  const participants = (page.participants ?? []).map(
    ({ actor, botHandle, online, stopped, activity }) => [
      stopped ? "stopped" : online ? "online" : "offline",
      formatActor(actor),
      botHandle && `[bot @${botHandle}]`,
      activity && formatActivity(activity)
    ].filter(Boolean).join("  ")
  );
  return [
    `${formatRoom({ ...page.room, unreadCount: page.unreadCount ?? page.room.unreadCount })}${page.paused ? " (paused)" : ""}`,
    ...page.notificationMode ? [`Notifications set to ${page.notificationMode}.`] : [],
    ...participants,
    ...page.threadRoot ? ["Thread on " + formatEvent(page.threadRoot)] : [],
    ...(page.threadTranscripts ?? []).filter((part) => part.sequence !== page.threadRoot?.sequence).map(formatEvent),
    ...page.events.map(formatEvent),
    `Cursor ${page.cursor}${page.hasMore ? " \xB7 more events available" : ""}`
  ];
}
function containsToken(value, token) {
  if (typeof value === "string") return value.includes(token);
  return value !== null && typeof value === "object" && Object.entries(value).some(
    ([key, item]) => key !== "operation" && containsToken(item, token)
  );
}
function writeChatLine(text, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    process.stdout.once("error", reject);
    process.stdout.write(text, (error) => {
      signal.removeEventListener("abort", abort);
      if (error) return;
      process.stdout.off("error", reject);
      resolve();
    });
  });
}
async function runChatCommand(input) {
  const { plan, json, stdout, stderr } = input;
  const interrupt = abortOnInterrupt();
  const { signal } = interrupt;
  const client = { ...input.client, signal };
  const scrub = (text) => redactChatText(text.replaceAll(client.token, "[redacted]"));
  const print = async (value, human) => {
    signal.throwIfAborted();
    const text = json ? JSON.stringify(
      value,
      (key, item) => {
        if (key === "trustedActorIds" && (plan.operation !== "chatRead" || !plan.includeTrust))
          return void 0;
        if (/^(authorization|token|access_?token|refresh_?token|client_?secret)$/i.test(
          key
        ))
          return "[redacted]";
        return typeof item === "string" ? scrub(item) : item;
      },
      plan.operation === "tail" ? void 0 : 2
    ) : human().map((row) => line(scrub(row))).join("\n");
    const record = json && plan.operation === "tail" ? line(text) : text;
    if (stdout) stdout(`${record}
`);
    else await writeChatLine(`${record}
`, signal);
  };
  try {
    if (containsToken(plan, client.token))
      throw new Error("Remove credentials before sharing content in chat.");
    switch (plan.operation) {
      case "tail":
        await tailChat({
          ...plan,
          client,
          signal,
          stderr,
          emit: (event) => print(
            { roomId: plan.roomId, cursor: event.sequence, event },
            () => [formatEvent(event)]
          )
        });
        break;
      case "chatRead": {
        const page = await readChatPage(client, plan.params);
        await print(page, () => formatPage(page));
        break;
      }
      case "chatStreamRead": {
        const page = await readStreamParts(client, plan.params);
        await print(page, () => [
          ...page.parts.map(formatEvent),
          `Next index ${page.next}${page.hasMore ? " \xB7 more parts available" : ""}`
        ]);
        break;
      }
      case "upload": {
        const file = await uploadChatFile(client, plan);
        await print(file, () => [`Uploaded ${formatAttachment(file)}`]);
        break;
      }
      case "download": {
        const file = await downloadChatFile(client, plan);
        await print(file, () => [`Saved ${file.bytes} bytes to ${file.out}.`]);
        break;
      }
      default: {
        const result = await callOpenApiOperation({
          ...client,
          operationId: plan.operation,
          params: plan.params
        });
        switch (plan.operation) {
          case "chatList": {
            const { rooms } = result;
            await print(
              result,
              () => rooms.length ? rooms.map(formatRoom) : ["No rooms yet. Use `kody chat create <name>` to start one."]
            );
            break;
          }
          case "chatJoin":
          case "chatCreate":
            await print(result, () => [
              formatRoom(result.room)
            ]);
            break;
          case "chatInvite":
            await print(result, () => [result.href]);
            break;
          case "chatSubscribe":
            await print(result, () => [
              `Notifications set to ${result.notificationMode}.`
            ]);
            break;
          case "chatSeen":
            await print(result, () => [
              `${result.unreadCount} unread.`
            ]);
            break;
          case "chatActivity": {
            const { activity } = result;
            await print(result, () => [
              activity === null ? "Activity cleared." : formatActivity(activity)
            ]);
            break;
          }
          default: {
            const { event } = result;
            assertChatEvent(event);
            await print(result, () => [formatEvent(event)]);
          }
        }
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPIPE")
      return 0;
    if (interrupt.signal.aborted) return 130;
    if (error instanceof OpenApiError) {
      throw new OpenApiError(line(scrub(error.message)), {
        status: error.status,
        code: error.code && line(scrub(error.code)),
        sent: error.sent,
        rateLimit: error.rateLimit && {
          ...error.rateLimit,
          ...error.rateLimit.scope ? { scope: line(scrub(error.rateLimit.scope)) } : {}
        }
      });
    }
    if (error instanceof DOMException)
      throw new Error(line(scrub(error.message)), { cause: error });
    if (error instanceof Error) error.message = line(scrub(error.message));
    throw error;
  } finally {
    interrupt.dispose();
  }
}
export {
  parseChatCommand,
  runChatCommand
};
