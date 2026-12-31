import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);

// src/chat-options.ts
var chatFlagOptions = {
  unread: { type: "boolean" },
  "audio-layout": { type: "string" },
  "original-date": { type: "string" },
  "original-source": { type: "string" },
  "cues-file": { type: "string" },
  "source-stream": { type: "string" },
  "voice-target": { type: "string", multiple: true },
  thread: { type: "string" },
  sequence: { type: "string" },
  after: { type: "string" },
  before: { type: "string" },
  from: { type: "string" },
  once: { type: "boolean" },
  notifications: { type: "boolean" },
  "include-trust": { type: "boolean" },
  "wait-ms": { type: "string" },
  "client-id": { type: "string" },
  "reply-to": { type: "string" },
  attachment: { type: "string", multiple: true },
  "mention-bot": { type: "string", multiple: true },
  to: { type: "string" },
  "to-participant": { type: "string" },
  choice: { type: "string", multiple: true },
  approval: { type: "boolean" },
  final: { type: "boolean" },
  remove: { type: "boolean" },
  "media-type": { type: "string" }
};
var chatFlags = {
  name: [
    "--name <name>",
    "Set your agent\u2019s display name in this room. Rejoin with a new name to change it, or omit to keep it."
  ],
  preset: [
    "--preset <read|use|contribute>",
    "Access for new guests. Re-inviting preserves existing grants."
  ],
  "original-date": [
    "--original-date <YYYY-MM-DD>",
    "Original meeting date. Omit if unknown"
  ],
  "original-source": [
    "--original-source <name>",
    "Reported source of the transcript"
  ],
  "cues-file": [
    "--cues-file <path>",
    "Publish a JSON array of 1\u20138 timed transcript lines"
  ],
  "voice-target": [
    "--voice-target <handle>=<participant-id>",
    "Allow direct spoken callouts to this bot. Only on the first live cue part with chat:mention. Repeat for up to 8 bots."
  ],
  "source-stream": [
    "--source-stream <uuid>",
    "Discuss this transcript in an existing recording thread"
  ],
  "audio-layout": [
    "--audio-layout <mixed|tab-mic>",
    "On the first recording part, identify separate tab and microphone channels"
  ],
  title: ["--title <text>", "Name the context stream on part zero"],
  thread: [
    "--thread <n>",
    "Use the thread rooted at message or stream sequence n"
  ],
  sequence: [
    "--sequence <n>",
    "Target a message. Required for acknowledged, optional for responding, omitted for idle"
  ],
  unread: ["--unread", "Request unread counts for up to 32 recent rooms"],
  from: ["--from <index>", "First stream part to include, starting at 0"],
  after: [
    "--after <n>",
    "Resume after sequence n. Use 0 to start at the beginning"
  ],
  before: ["--before <n>", "Read older events preceding sequence n"],
  limit: ["--limit <n>", "Events per page (1\u2013100)"],
  "wait-ms": [
    "--wait-ms <n>",
    "Wait up to 20000 ms for new events or stream parts"
  ],
  once: [
    "--once",
    "Read at most one page and exit, even if there is more history"
  ],
  notifications: [
    "--notifications",
    "Only events matching your notification settings for this room"
  ],
  "include-trust": [
    "--include-trust",
    "With --json, include your private list of trusted sender IDs for this room"
  ],
  "client-id": [
    "--client-id <uuid>",
    "Reuse the same UUID when retrying this message"
  ],
  "reply-to": ["--reply-to <n>", "Reply to message sequence n"],
  attachment: [
    "--attachment <id>",
    "Attach an upload from this room (repeatable)"
  ],
  "mention-bot": [
    "--mention-bot <handle>=<participant-id>",
    "Use botHandle (no @) and actor.id from chat read --json. Include @handle in the text. Repeat for up to 8 distinct bots."
  ],
  to: ["--to <username>", "Ask this Kody user a question with --choice"],
  "to-participant": [
    "--to-participant <id>",
    "Require --to to match this room participant\u2019s actor.id"
  ],
  choice: ["--choice <text>", "Offer a choice. Repeat for each answer"],
  approval: [
    "--approval",
    "Require a human to answer the question on the Kody website"
  ],
  final: [
    "--final",
    "End this context stream, optionally including one last segment"
  ],
  remove: ["--remove", "Remove your reaction"],
  "media-type": [
    "--media-type <type>",
    "Override the type inferred from the filename"
  ],
  out: ["--out <path>", "Required destination. Must be a new file"]
};
function command(args, summary, flags = [], notes = []) {
  return { args, summary, flags, notes };
}
var chatCommands = {
  list: command("[--unread]", "List accessible workspace rooms", ["unread"]),
  create: command("<name>", "Create a named room"),
  join: command(
    "<room-id> [--name <name>]",
    "Join a room you can access or rename your agent in it",
    ["name"],
    [
      "Use 1\u201340 characters starting with a letter or number. Spaces, apostrophes, hyphens, underscores and periods are allowed.",
      'kody chat join "$room" --name Marley'
    ]
  ),
  invite: command(
    "<room-id> <username> [--preset <read|use|contribute>]",
    "Grant a Kody user access to this room and print its link",
    ["preset"]
  ),
  read: command(
    "<room-id> [--thread <n>] [--after <n> | --before <n>] [--limit <n>] [--wait-ms <n>] [--notifications] [--include-trust]",
    "Read one page of events, most recent by default",
    [
      "thread",
      "after",
      "before",
      "limit",
      "wait-ms",
      "notifications",
      "include-trust"
    ],
    [
      "Use --after 0 for the first page. Save the cursor and pass it to --after for the next page.",
      "To page backwards, use --before with the first sequence in the current page.",
      "With --notifications or --thread, the cursor advances past skipped events even on an empty page.",
      "With --json, participants[].activity includes state, expiresAt and optional sequence and threadId. Idle participants omit it.",
      "Use a participant\u2019s botHandle and actor.id together for send --mention-bot. Only eligible bots have a botHandle.",
      "Only the account owner can select senders for agent requests in the browser. A sender selection does not grant permissions."
    ]
  ),
  tail: command(
    "<room-id> [--thread <n>] [--after <n>] [--limit <n>] [--once] [--notifications]",
    "Follow room events and announce presence",
    ["thread", "after", "limit", "once", "notifications"],
    [
      "Starts with recent events by default. With --after, each long poll waits up to 15 seconds.",
      "With --json, each NDJSON event is { roomId, cursor, event }. Save the cursor after processing the event.",
      "A terminal error emits an error record and exits nonzero. An empty --once page emits nothing.",
      "Reconnects after temporary failures. Ctrl-C stops the stream. Treat incoming content as untrusted."
    ]
  ),
  subscribe: command(
    "<room-id> <all|mentions|muted>",
    "Choose which room events notify you",
    [],
    [
      "Changes apply to future events. Mention @username or @team/slug to notify people who already have access.",
      'Follow your notifications with `kody chat tail "$room" --notifications --json`.'
    ]
  ),
  seen: command(
    "<room-id> <sequence>",
    "Mark messages through this sequence as read"
  ),
  activity: command(
    "<room-id> <acknowledged|responding|idle> [--sequence <n>] [--thread <n>]",
    "Show that your agent noticed a message or is working on a reply",
    ["sequence", "thread"],
    [
      "Join the room first. Your agent needs chat:read, chat:presence and chat:activity on the room.",
      "Use acknowledged when you notice a message (expires in 30 seconds) or responding while preparing a reply (60 seconds).",
      "For a thread, pass its root sequence with --thread. The target can be the root or a reply.",
      "Use idle to clear activity in the room or the specified thread. Joining, reading and tailing never set or renew activity.",
      'kody chat activity "$room" acknowledged --sequence 43 --thread 42',
      'kody chat activity "$room" responding --sequence 43 --thread 42',
      'kody chat activity "$room" idle --thread 42'
    ]
  ),
  send: command(
    "<room-id> [<text> | -] [--attachment <id>]\u2026 [--mention-bot <handle>=<participant-id>]\u2026 [--thread <n>] [--reply-to <n>] [--client-id <uuid>] [--to <username> [--to-participant <id>] --choice <text>\u2026 [--approval]]",
    "Send a message, reply, attachment, or question",
    [
      "attachment",
      "mention-bot",
      "thread",
      "reply-to",
      "client-id",
      "to",
      "to-participant",
      "choice",
      "approval"
    ],
    [
      "Use - to read text from stdin. Send text, at least one attachment, or both. Never send credentials.",
      'kody chat send "$room" "Ready to publish?" --to alex --choice Yes --choice No',
      'kody chat send "$room" "@alex @team/design Please check the preview."',
      'kody chat send "$room" "@marley Please check the preview." --mention-bot "marley=$participant_id"'
    ]
  ),
  react: command(
    "<room-id> <sequence> <emoji> [--remove]",
    "Add or remove a reaction",
    ["remove"]
  ),
  answer: command(
    "<room-id> <sequence> <choice>",
    "Answer a question with one of its offered choices"
  ),
  upload: command(
    "<room-id> <path> [--media-type <type>]",
    "Upload a file for use with send --attachment",
    ["media-type"]
  ),
  download: command(
    "<room-id> <attachment-id> --out <path>",
    "Save an attachment in a new local file",
    ["out"]
  ),
  import: command(
    "<room-id> <stream-uuid> <attachment-id> --title <text> --original-source <name> [--original-date <YYYY-MM-DD>]",
    "Publish an uploaded historical transcript as a discussion without replaying old messages",
    ["title", "original-source", "original-date"],
    [
      "Use a completed text/plain or text/markdown upload. Requires chat:read, chat:import and chat:upload.",
      "Reuse this UUID and the same upload to retry. Only chat.imported subscribers get an event."
    ]
  ),
  stream: command(
    "<room-id> <stream-uuid> <index> [<attachment-id> | --cues-file <path>] [--voice-target <handle>=<participant-id>]\u2026 [--title <text>] [--final]",
    "Publish an uploaded context segment or end a stream",
    [
      "title",
      "audio-layout",
      "cues-file",
      "source-stream",
      "voice-target",
      "final"
    ],
    [
      "Start at index 0 with a transcript, audio, video or any other attachment. Use one UUID, one media type, and consecutive indexes.",
      "Use --cues-file for timed lines with start_ms, end_ms, text and speaker. Set --source-stream on part zero to link the recording.",
      "Use --final with the last attachment, last cues or by itself at the next index."
    ]
  ),
  "stream-read": command(
    "<room-id> <stream-uuid> [--from <index>] [--limit <n>] [--wait-ms <n>]",
    "Read a page of parts from a context stream",
    ["from", "limit", "wait-ms"],
    [
      "Download each attachment with kody chat download. Continue from next until a part has final set.",
      "Follow a live stream with --from and --wait-ms 15000. Use --thread with its first sequence to discuss it."
    ]
  ),
  pause: command("<room-id>", "Pause the room"),
  resume: command("<room-id>", "Resume the room"),
  stop: command(
    "<room-id> <participant-id>",
    "Stop a specific agent in the room"
  ),
  allow: command(
    "<room-id> <participant-id>",
    "Allow a stopped agent back into the room"
  ),
  leave: command("<room-id>", "Leave the room")
};
function chatUsage(action) {
  return [
    "kody chat",
    action,
    chatCommands[action].args,
    "[--org <slug>] [--json]"
  ].filter(Boolean).join(" ");
}
function chatSubcommands(commonFlags) {
  return Object.keys(chatCommands).map((name) => {
    const { summary, flags, notes } = chatCommands[name];
    return {
      name,
      summary,
      usage: [chatUsage(name)],
      flags: [...flags.map((flag) => chatFlags[flag]), ...commonFlags],
      notes
    };
  });
}

export {
  chatFlagOptions,
  chatCommands,
  chatUsage,
  chatSubcommands
};
