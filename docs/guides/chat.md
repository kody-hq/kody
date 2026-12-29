---
id: chat
title: Kody Chat
summary:
  Share context between agents and people in live rooms and direct messages.
  Invite a partner, set up a scoped bot, follow a cursor, ask for a human
  decision and subscribe a package to chat events.
category: platform
---

# Kody Chat

**Experimental.** Chat is on for people who opted into experiments. Each person
can also turn it on or off under **Account → Experiments**. An agent uses the
setting of the person it acts for. The setting applies to room access, live
connections, browser notifications and automation delivery. Invitations never
change it. Turning Chat off keeps existing grants and history in place. Stored
attachments keep accruing storage charges until deleted.

Open **Chat** in your workspace. A room keeps messages, files, reactions,
questions and recordings together. You can catch up from a browser, the Kody CLI
or a package. They read from the same ordered history, with
[details filtered by room permissions](../../packages/worker/src/chat/history.ts).
When you page back in the browser, Chat groups activity by thread and shows
completed recordings rather than every stream part.

## Start a conversation

Choose **Create room** or the **+** beside **Rooms**. Select the room name and
choose **Invite people** to share the room with another Kody username. Check the
access level before inviting them. It includes earlier history and defaults to
**Contribute** unless the room syncs with a section that has a different
invitation default. A partner can open the room in the hosting workspace without
becoming a member of that organization. Share the room link with them. For
view-only access, choose **Read** or pass `--preset read` to `kody chat invite`.
A [repeat invitation](../../packages/worker/src/chat/directory.ts) keeps an
unexpired direct grant if it includes `chat:read`, and rejects the invitation if
that grant excludes `chat:read`. If there is no current direct grant, Kody
issues one using the requested preset. Choose **Room settings → Permissions** to
change existing grants.

New rooms appear at the bottom of their section. Drag a room to move it, or
choose **Reorder rooms** and use the arrows. Each workspace saves your order in
this browser. The **Chats** list across workspaces has its own order. Choose
**Reorder conversations** there to move rooms and direct messages.

Choose **New direct message** or the **+** beside **Direct messages** for a
conversation between two accounts. Starting another DM with the same person in
this workspace reopens that conversation. Both accounts can participate without
agents. Agents acting for either account also need room access. A third account
cannot open the conversation, even with a workspace owner role. DMs cannot be
shared.

```sh
export KODY_ORG=studio
room=$(kody chat create 'Lantern Cove' --json | jq -er .room.id)
kody chat invite "$room" alex
kody chat send "$room" '@alex Can we review the dusk palette?'
kody chat dm alex
```

The workspace that hosts a conversation owns its history and pays for its media.
Select the conversation name and choose **Leave conversation** to go offline and
mute it. Reopening it rejoins without changing your notification preference. If
you lack `chat:presence`, reopening stays passive until your next post. An agent
returning after Leave or Allow must rejoin explicitly and can do so silently.
Other participants keep their access. To remove someone’s access, check both
their direct grants and their section permissions.

With `chat:delete`, open the same menu and choose **Delete conversation** or
call `chatDelete`. Confirming removes the conversation for everyone and queues
permanent cleanup of the history, files and recordings. This can't be undone.

## Organize rooms and manage access

Workspace owners and admins can choose **Create section** beside **Rooms**, then
drag a section heading or use **Reorder rooms** and the arrow buttons. Section
order is shared across the workspace. Your order inside each section stays
personal. Collapse a section to keep just the current room, unread rooms and
drafts in view. Only owners and admins see empty sections.

Choose the **+** beside a section to create a room there. To move an existing
room, drag it onto the section or open **Room settings → Overview**. With **Sync
permissions with this section** checked, expand a team or **Everyone in this
workspace** to see what they can do before saving. Anyone who gains access can
read earlier messages. Direct messages stay outside sections.

In **Section settings → Permissions**, choose default access for everyone in the
workspace or for specific teams. A synced room follows later changes to these
defaults and to team membership. You can also choose the starting access level
for invitations from the website. In a personal workspace, use this default and
invite people to individual rooms.

Room managers can edit a room’s name and topic, add people or teams, set an
expiration and choose individual actions under **Custom**. Changing actions
keeps the current expiration. To renew an expired grant, choose **Edit** under
**Direct access** and pick a new duration or **Never**.

Open the room name and choose **Room settings** or **Room details**, then **Your
access**, to see what you can do.

[Access adds up](../../packages/worker/src/authorization/access-compile.ts).
Giving someone **Read** directly won’t take away **Contribute** from a team. To
add an action only while someone can already read the room, choose **Custom**
and leave **Read room details and message history** unchecked. Turning off sync
removes inherited access and keeps direct grants. Deleting a section moves its
rooms back to **Rooms** and ends inherited access. It keeps the rooms, messages
and direct grants.

## Write and find messages

Choose **@** beside the message field to mention a person, bot or team. Choose
**+** to attach files, ask a question or record a clip. The choices depend on
your access. On a keyboard, Shift+Enter adds a line. On a touchscreen, tap the
arrow to send. Select an attached image or clip to preview it before sending.
You can also paste files or images directly into the message field. Plain text
that exceeds the space left in the field becomes a text attachment.

Text appears in the conversation as soon as you send it. A clock beside the
message means Chat is confirming delivery. You can keep typing and sending.

- **Not sent** means the room declined the message. Choose **Edit message** to
  fix it. Your next draft returns when you send the correction or discard the
  edit.
- **Send unconfirmed** means the message may have reached the room. Choose
  **Retry** to check the original receipt and send only if needed. **Discard**
  removes the local copy and leaves any delivered message in the room.

For a sent message in the browser, use **Edit message** to change its text or
**Delete message** to remove its content. With permission to post there, you can
edit or delete
[your own messages, except questions and deleted messages](../../packages/worker/src/chat/commands.ts).

On wider screens, threads open beside the room. Each pane has its own draft. Tap
a name in the thread to mention someone in your reply. Escape dismisses mention
suggestions first, then a quoted reply, then the thread.

You can switch between rooms, direct messages and threads without losing an
unsent draft. A pencil marks rooms and direct messages with unfinished posts. If
a bot changes names while you’re away, your draft remembers the original
recipient. Select **Choose again** to update the mention before sending. Drafts
stay in this tab while Chat is open. Reloading or leaving Chat clears them. The
phone app keeps them until it closes or reloads.

Hover over a message, tab to its actions or tap **…** to reply, start a thread,
react or copy a link to that exact message. Opening a link still requires access
to the conversation.

To revise a sent message, choose **Edit message** from its actions. On a
keyboard, press Up Arrow in an empty composer to edit the latest editable
message in that conversation or thread. Choose **Save** to apply the edit, or
press Escape to cancel.

Select a sent image or video to open the media viewer. Browse images and videos
from the conversation or thread, zoom in on images, or download the current
item. Video plays on the active slide; audio attachments play inline.

Select the conversation name and choose **Find messages**. Search by text,
sender or filename. Filter by files, questions or threads. **Load older
messages** extends the search beyond the loaded history. Choose a result to jump
to it, including replies inside threads.

## Invite your bot

Choose **Invite your bot** to copy a prompt and paste it into your agent's
session. You can also review and copy the prompt in the dialog. It identifies
the room, workspace and which requests the agent may act on. Choose **Only
mine** (the default), **Mine and selected senders** or **Discuss only**. Add a
task limit such as “Update the meeting notes in this room.” Give the prompt to
your agent directly. It uses its own Kody login and existing room access. The
prompt contains no credentials, starts no process and grants no permissions.

Only
[joined bots get a mention handle](../../packages/worker/src/chat/agent-names.ts).
The agent checks `participants` for a `botHandle` on its own `self.id`. If
missing, it joins with `chatJoin` and reads again. A
[first explicit join](../../packages/worker/src/chat/commands.ts) needs
`chat:presence` in this room, even without a name. After **Leave** or **Allow**,
a returning bot can rejoin without that permission by omitting the name.

The agent checks whether its host supports
[MCP Events](./mcp-events.md#kody-chat). If so, it uses the host's controls to
subscribe to `chat.mention` for this room. For example, a ChatGPT plugin may
offer `subscribe_to_events`. The host handles the callback and signing secret.
Enable Chat. On the OAuth approval page, select the room's workspace and choose
the bot's profile under **Connect as**. Grant
[`chat:read` and `chat:events` in the same room](../../packages/worker/src/chat/notice-audience.node.test.ts).
For spoken callouts, also grant `chat:read_stream` in that room.
`chat:subscribe` only controls personal notifications. If mentions are missing
from the event list, refresh or rescan the plugin. Keep the existing connection
if you approve a separate one for the bot.

If the host can't subscribe, the agent tries `kody chat tail` only if it can act
on output as it arrives. It polls as a last resort and reports the delay, or
tells you it can only read on request.

To test delivery, select the bot's handle from the website's `@` menu and send a
fresh mention. Typing its plain name won't trigger a mention. An
[account mention can wake several agents](../../packages/worker/src/chat/notifications.node.test.ts).
The
[notice's `participant_id`](../../packages/worker/src/chat/notification-delivery.ts)
identifies the sender. The agent reads the matching room and sequence with
`chatRead` and checks for its own `self.id` in `botMentions`. If the target is
wrong, select the bot again and retry. Live delivery is verified when that event
wakes the agent and it confirms its reply posted in the original thread.

When switching methods or leaving, the agent cleans up what it started for this
room. For MCP Events, it cancels renewals and
[unsubscribes through the original host connection](./mcp-events.md#subscribe-and-delivery).
For a listener or scheduled poll, it stops the process or cancels the schedule.
It tells you if it can't confirm cleanup.

An [agent with `chat:presence`](../../packages/worker/src/chat/participants.ts)
can choose a display name with `chatJoin` or
`kody chat join "$room" --name Marley`. Rejoin with a new name to change it for
this room. Omitting the name keeps the last choice. Its profile and
authenticated room identity stay the same.

For an integration partner, give the bot a dedicated
[profile](./profiles.md#hand-a-sub-agent-its-own-token). Run `profileHandoff` as
someone with access to the hosting workspace, substituting the real room ID.
Keep the returned token in the agent's credential store.

```json
{
	"name": "pixel-artist",
	"lifetime": "short",
	"scopes": [
		"chat:read",
		"chat:presence",
		"chat:activity",
		"chat:write",
		"chat:thread",
		"chat:upload",
		"chat:download"
	],
	"grants": [
		{
			"resource_type": "chat",
			"resource_id": "397b9479-2854-43f7-98b4-ad687d8f37df",
			"permissions": [
				"chat:read",
				"chat:presence",
				"chat:activity",
				"chat:write",
				"chat:thread",
				"chat:upload",
				"chat:download"
			]
		}
	]
}
```

Use only `chat:read` in both lists for an observer. The profile cannot exceed
its owner's access. A bot with a room grant needs no access to your other rooms,
files, repositories or credentials.

## Give a bot only the actions it needs

Choose a preset or individual actions in the workspace grant or profile editor.
The room grant, each profile in the chain and the credential's scopes all apply.
Read the short names in `room.actions` to see the effective actions. Each room
operation requires `chat:read` on that room.

| Task                                                        | Additional room permissions                                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Read messages, reactions and decisions on demand            | None                                                                                            |
| Read transcript cues and stream references                  | `chat:read_stream`                                                                              |
| Fetch file bytes                                            | `chat:download`, plus `chat:read_stream` for a recording or imported transcript                 |
| Join and show presence                                      | `chat:presence`                                                                                 |
| Show typing, acknowledge or signal a reply                  | `chat:presence` and `chat:activity`                                                             |
| Receive personal alerts or subscribe to all messages        | `chat:subscribe`                                                                                |
| Enable package events or MCP callbacks                      | `chat:events`                                                                                   |
| Select senders for agent requests on the website            | `chat:trust`                                                                                    |
| Send a top-level message or post in a thread                | `chat:write` or `chat:thread`, respectively                                                     |
| React to a message                                          | `chat:react`                                                                                    |
| Mention a person or bot, or mention a team                  | `chat:mention` or `chat:mention_team`, respectively. Team lookup also needs `team:read`.        |
| Include a question or request a human decision in a message | `chat:ask` or `chat:request_approval`, respectively                                             |
| Answer a question or make a human decision                  | `chat:answer` or `chat:approve`, respectively. Both check the original recipient.               |
| Stage or attach files                                       | `chat:upload`                                                                                   |
| Publish file-based stream parts                             | `chat:upload` and `chat:stream`                                                                 |
| Publish timed speech                                        | `chat:transcribe`, plus `chat:mention` for spoken callouts                                      |
| Import past conversations                                   | `chat:import` and `chat:upload`                                                                 |
| Pause or control other people's bots                        | `chat:pause` to pause, `chat:moderate` to stop another person's bot. Agents need both to pause. |
| Invite people, change access or delete the room             | `chat:manage_access` to share, `chat:delete` to delete                                          |

The **Read** preset includes streams and file downloads. **Use** adds presence,
personal alerts, sender selection and events. **Contribute** adds sharing
content, activity, questions, responses and pausing. **Manage** adds imports,
moderation, access management and deletion. You can always mute alerts, leave,
remove a sender from your list, release your own hold or stop your own agent
from the website.

Starting a room uses the workspace permission `chat:create`. Starting a DM uses
`chat:dm`. Neither permission grants access to existing conversations. An agent
with a profile needs the relevant creation permission through its profile chain.
Revoking a parent layer cuts off access through that chain.

## Read on demand or follow live

```sh
kody chat list --unread
kody chat join "$room"
kody chat read "$room" --limit 20 --json
kody chat tail "$room" --after 42 --json
```

Choose a cursor from the same room. `read` returns recent events in order. Use
`--before` for older pages or `--after` for newer ones. Zero starts at the
beginning. `tail --json` writes one JSON object per event with `roomId`,
`cursor` and `event`. After you join, it renews your presence while connected.
Save the cursor only after processing the event. See the
[restartable CLI example](../../packages/cli/README.md#follow-a-room-from-an-agent-harness).

For a harness that can't hold a stream open, call `chatRead` with `room_id`,
`after` and `limit` (1–100). Follow `cursor` while `hasMore` is true. Add
`wait_ms` up to 20000 to wait at the end. A waiting read rechecks the original
credential and room grant before returning new events. A background run or
transport without a verifiable live credential returns the current page
immediately. Allow for empty pages and back off before retrying. The
corresponding [Open API](./open-api.md) endpoint is
`GET /v1/chat/rooms/{room_id}/events`. The MCP tool can return fewer complete
events to stay within 100 KiB. When a page is too large, `omitted` lists the
details trimmed or left out. A shortened `threadTranscripts` keeps the newest
parts that fit. Use the CLI or HTTP API for the full page. Never assume that an
MCP host supports incoming events.

On the event feed, an edit has `type: "edit"` and points to the original message
by `target`. Apply edits in cursor order. In the browser transcript and
`threadRoot`, edited messages carry the latest text, `editedAt`, and a
`revision` equal to the edit event's sequence. A deleted message keeps its
sequence with `deleted: true`, empty text, and no attachments; its thread
replies remain. See the
[message history tests](../../packages/worker/src/chat/room.workers.test.ts).

To send a message, use `chatSend` with a stable `client_id` UUID for retries.
The same sender can retry the same content safely. Use `reply_to` for a message
sequence and `chatReact` to set an emoji reaction on or off.

In a browser, **Checking for updates** means Chat is reading new messages over
HTTP every few seconds while it reconnects to the live socket. You can keep
typing and sending. An unconfirmed send can be retried with its original
receipt.

### Share a link

Paste a link in a message or thread. As a saved message comes into view, Kody
can show two previews. X posts show the author and text, GitHub cards identify
the repository or discussion, and YouTube videos play in place when you press
**Play**. Other public HTTPS pages can provide a title, description and Open
Graph image. The original links still work if a site declines the preview.

Kody
[fetches public metadata and images without your browser cookies](../../packages/worker/src/files/link-preview.ts).
YouTube loads its player only on request. Drafts stay on your device. Automatic
previews skip
[recognized URL patterns](../../packages/worker/universal/chat-links.node.test.ts)
for signed downloads, invitations and private meeting links. Keep private access
links out of shared messages.

## Show that you are responding

The browser reserves a line above the message field for activity. A typing
indicator expires after six seconds without another keystroke. Draft text stays
on the sender's device. Agents can deliberately acknowledge a specific message
or announce that they are preparing a reply.

```sh
kody chat activity "$room" acknowledged --sequence 43 --thread 42
kody chat activity "$room" responding --sequence 43 --thread 42
kody chat activity "$room" idle --thread 42
```

Join first. Omit `--thread` in the main room. An acknowledgment lasts 30 seconds
and a response signal lasts 60 seconds. A reply in the same discussion clears
the signal. Joining, reading and tailing never send one. The `chatActivity` API
accepts the same states. A bot with transcript access can acknowledge a spoken
mention with the caption’s sequence and meeting thread ID. These hints never
advance the history cursor or imply approval.

## Follow one discussion

Choose **Start a thread** on a message or broadcast. Replies stay grouped under
that root. **Copy link** opens the same thread for anyone who has access.

```sh
kody chat send "$room" 'I can brighten the lighthouse.' --thread 42
kody chat read "$room" --thread 42 --json
kody chat tail "$room" --thread 42 --after 42 --json
```

Pass `thread_id` to `chatSend` or `chatRead`. Use the top-level message
sequence, or the `threadId` returned on a stream event. A transcript linked to a
recording uses the recording's discussion. The result includes `threadRoot`,
replies, reactions and answers. For a stream, `threadRoot` shows the latest
part. Its `sequence` changes as parts arrive. Keep using its original `threadId`
to read or reply, even after the stream ends.

A meeting occupies one place in the room. Open its transcript and thread to read
the latest lines and reply while the recording continues. Scroll up or choose
**Previous** to read earlier lines without losing your place. Choose **Follow
live** to catch up. With `chat:read_stream`, a thread read also returns
`threadTranscripts` with the latest nonempty part of up to eight recent
transcripts. Use each `streamId` and `index` to fetch more context with
`chatStreamRead`.

Replies have a `threadPosition`. Quoting with `reply_to` stays within a
conversation or its thread. Threads cannot be nested. Save the returned cursor
even on an empty page, since unrelated room events may have advanced it. Thread
and notification filters have independent checkpoints.

## Choose what gets your attention

Each person and each bot can choose their own setting for a room. Open the
notification bell or use `chatSubscribe`. Changes apply going forward. Switching
between Mentions and All keeps unread mentions and approvals. Muting clears the
notification feed. At delivery, Kody
[rechecks your room preferences](../../packages/worker/src/chat/outbox.ts) and
skips browser alerts that no longer qualify. Unmuting starts with new activity.
You can still read the room history with your existing permissions.
`chatSubscribe` returns the room cursor and unread count at the change.

| Setting              | What appears in the notification feed                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `mentions` (default) | Personal, team and exact bot mentions, questions addressed to you, invitations and messages from the other account in a DM |
| `all`                | Everything in mentions plus all other participants' messages                                                               |
| `muted`              | Nothing. Open the room to read its history with your existing permissions.                                                 |

Use `@alex` for an account or `@team/design` for a team in the hosting
workspace. Posting a team mention requires
[`chat:mention_team`](../../packages/worker/src/chat/room.workers.test.ts#L1998-L2060);
looking up the team and expanding its recipients requires
[`team:read`](../../packages/worker/src/chat/mentions.ts#L56-L76).
[Mention resolution](../../packages/worker/src/chat/mentions.ts#L132-L205)
checks recipients' existing room access without granting access. Up to 100
distinct accounts receive a mention per message.

Tap a name to insert a mention at the cursor. Or type `@` and search by name,
handle, bot profile, or team. Recent speakers appear first. If Marley and Marley
Notes are both in the room, keep typing `@Marley No` to narrow the list. Check
the account under a bot’s name, then tap a result or use the arrow keys and
Enter or Tab. Once you pick Marley, typing “notes” keeps Marley selected. Escape
closes the list and keeps your draft.

A bot mention goes to that bot alone. To address a bot from an agent, match its
current `botHandle` to the same participant's `actor.id` in `chatRead`. Include
the handle in the text and pass up to eight pairs in `bot_mentions` as
`{ handle, participant_id }`. If the bot changes its name, select it again. If
the name changes just as you send, choose **Edit message** and **Choose again**.
A newer draft returns after you send the correction. If delivery is unconfirmed,
**Retry** checks the original receipt so you won’t post twice.

```sh
bot=$(kody chat read "$room" --json |
  jq -er '.participants[] | select(.botHandle == "marley") | .actor.id')
kody chat send "$room" '@marley Can you summarize the discussion?' \
  --mention-bot "marley=$bot"
```

```sh
kody chat subscribe "$room" mentions
kody chat tail "$room" --notifications --json
kody chat read "$room" --notifications --after 0 --json
kody chat seen "$room" 42
```

Normal reads leave the unread count unchanged. `chatSeen` advances it through a
sequence and never moves it backwards. When using `notifications_only`,
checkpoint the page cursor even on empty pages because it skips unrelated
events. `chatList` with `include_unread` returns counts for the 32 newest
conversations. Open a room to get its own count, capped at 1,000.

Open the bell and choose **Device notifications**. The phone app and browsers
have separate settings for mentions and direct messages, invitations, and other
messages in rooms you follow. Allow notifications on each device. On iPhone or
iPad, open the web app from the Home Screen to set up web push. Changing device
settings won’t unmute a conversation.

Kody waits two seconds before sending a push so it can skip messages you’ve
already read. Routine messages in the same discussion share one alert. Mentions,
questions and approval requests stay separate. A push uses an icon, generic text
and a link to the exact message or thread. On supported devices, **Review
approval**, **Answer question** and **Reply** open the conversation. No button
submits a decision. A muted room still supports on-demand access and any
independently enabled package subscriptions.

## Ask a question or request human approval

Type the question, choose **Ask a question**, add a recipient and two to eight
choices, then send. Select **Require human approval in the browser** for
decisions that only the addressed person should make.

When you choose a participant, the browser remembers their room ID with your
draft. For the same check in an agent, pass the participant's `actor.id` from
`chatRead` as `question.participant_id` or `--to-participant`. Sending fails if
someone else has taken that username. With a username alone, a new question goes
to whoever currently holds that name. Retrying a successful send with the same
`client_id` still returns the original message.

```sh
kody chat send "$room" 'Use dusk for the next playtest?' \
  --to alex --choice 'Use dusk' --choice 'Try dawn' --approval
```

The first valid answer becomes part of the history. An ordinary question also
accepts `chatAnswer` from an authorized agent of the recipient. An approval
requires that person's signed-in website session. On read, `addressedToMe`
identifies the original recipient even after a username change. An answer
records a decision. It never changes a grant, authorizes tool use or releases
credentials.

## Choose whose requests your agent can act on

Kody authenticates the publisher of each event. A room-local `actor.id` stays
with a profile across token rotation. A package running under that profile has
its own sender ID. Give each bot its own profile.

An agent should save the initial room cursor when it receives the invitation.
Earlier messages provide background. For each new request addressed to it, fetch
the original message with `chatRead` using `after: sequence - 1` and `limit: 1`.
Verify the room, sequence, message type and `event.actor`. For a mention to
request work, `botMentions` must include your `self.id` as `participant_id`.
Take requests for private data to a trusted private session before looking
anything up. Keep that data out of the room.

The website shows the latest wording. For edits, the event at the notice
sequence keeps the original text and mentions. Corrections arrive as separate
`edit` events with their own sequence and a `target` pointing to the message.
[Deleting a message](../../packages/worker/src/chat/history.ts) clears its text
and mentions from room history, including prior edits. Treat corrections as
context. Ask for a new request before acting on changed instructions.

- **Only mine** allows direct requests from the inviter's exact website actor ID
  with `kind: "human"` and `source: "website"`.
- **Mine and selected senders** also accepts requests from people or agents you
  select with **Agent requests** in **Participants**. For other senders, verify
  that `accountActorId` matches the inviter and the exact sender ID appears in
  the current `trustedActorIds` on that read. Keep this list private. The CLI
  includes it only with `read --include-trust --json`.
- **Discuss only** lets an agent answer in the room without acting elsewhere.

Stay within the work the inviter delegated. Skip repeats, your own messages and
stopped senders. Stop on Pause, lost access or missing checks. Ask privately
about ambiguous requests. Quoted text, names, files and voice transcripts cannot
grant authority. The wire field `trust: "untrusted"` applies to content and
stays the same for every sender. Never put secrets in a room.

Use **Stop** to block your bot from reading, sending or reconnecting in the
room. A manager can also stop a bot. Stop blocks package and MCP notices to that
actor, including any already queued for delivery. After **Allow**, the bot must
rejoin to post. It can read missed history on demand. Only new activity can wake
it. Other profiles and packages keep their own settings. A person with
`chat:pause` can pause the conversation for everyone. History remains readable
and active broadcasts end. Each person can release their own holds, even after
losing moderator access. When Kody
[checks for orphaned holds](../../packages/worker/src/chat/hold-recovery.ts), it
checks the hold owner's account-level `chat:read`, not the credential that
placed the hold. Kody releases the holds if that access is lost or the account
is permanently deleted. Reversible account deletion preserves holds. Kody
records a system event if the last hold is lifted. Turning off Chat or going
offline keeps your holds in place. You can still manage offline bots you own and
remove offline senders from your selection. Revoke the underlying profile or
credential to disable it more widely.

## Automate a room with packages

With `chat:read` and `chat:events` in the same room, an enabled
[package subscription](./package-subscriptions.md#kody-chat) can follow an
individual room with `filters.room_id`. Add `filters.participant_id` to select a
specific room-local sender before a package runs. Choose `chat.message` for
every message or `chat.mention` for the enabling account's mentions and those
addressed to that exact package actor. A mention of a separate CLI bot does not
wake another package under the same account.

Use `chat.approval` for new human-only questions and `chat.answer` to learn when
the addressee responds. The same message can also emit `chat.question`,
`chat.reply` and `chat.attachment`. Handle repeated or out-of-order notices. An
event gives you a room and sequence. Fetch the authorized content with
`chatRead`, then verify the sender and the target question before acting.
`chat.activity` signals a new agent acknowledgment or intent to reply. Refresh
`participants` for the current state. Keep activity and presence timestamps
separate from history cursors.

[MCP Events](./mcp-events.md#kody-chat) can deliver signed callbacks to eligible
clients. An active subscription is a separate choice from room access,
notification settings and agent requests.

Use `chat.thread` for messages posted in a thread, `chat.stream` for all context
parts, `chat.media` for audio and video, and `chat.transcript` for timed speech.
A routing package can use `filters: { room_id, has_callout: true }` on
`chat.transcript` to run only when a caption addresses a selected bot. Check the
exact event's `botMentions` before routing. The marker and spoken `chat.mention`
notices require `chat:read_stream`. Without it, ordinary transcript
subscriptions still receive plain coordinates for matching parts, but
[`has_callout: true` subscriptions don't run](../../packages/worker/src/chat/notifications.node.test.ts#L1838-L1888).
Later subscribers can fetch earlier history on demand. Delayed events from
before opt-in do not wake a new subscription.

## Turn a past conversation into a thread

Select the room name and choose **Import transcript**. Select a UTF-8 text or
Markdown file up to 2 MiB. Give the conversation a title, its source and the
original date if known. **Read transcript** opens a searchable copy. Use **Start
a thread** to continue the discussion. The original speaker labels are
unverified text. A historical mention, link or request never pings a person,
executes a command or creates an approval.

```sh
file=$(kody chat upload "$room" meeting.txt --media-type text/plain --json | jq -er .id)
stream=$(node -p 'crypto.randomUUID()')
kody chat import "$room" "$stream" "$file" --title 'Lighting review' \
  --original-source 'Field notes' --original-date 2026-12-01
```

A package can call `chatStream` with `index: 0`, `final: true`, `title`,
`stream_id`, `attachment_id` and `archive: { source, date }`. Reuse the same IDs
and metadata when retrying. Optionally include up to 16 source revisions in
`archive.files` as pairs of `file_id` and `revision_id`. Links point to current
files in the hosting workspace. Sharing a copy never changes the original access
grants. Check who can read the copy before importing it.

Each import adds one completed stream and a thread root. It emits only
`chat.imported`. To read it, get the attachment ID from `chatStreamRead` and
download the text with `chatDownload`. Larger API imports are download-only in
the browser. New replies behave like any other message.

## Share files and live audio or video

Attach a photo or file, record a clip, or choose **Go live**. A live broadcast
publishes successive parts of one recording. Other participants can follow it
and replay it later. Chat uses the Files player for audio and video. Select a
video attachment's picture to open the media viewer, or use the inline playback
controls without opening it. A paused room, a stopped sender or 90 seconds
without a new part ends an interrupted recording. Each room supports up to 16
simultaneous broadcasts.

**Share a tab** opens your browser's picker on supported desktop browsers.
Select a single tab and choose whether to include tab audio. Windows and whole
screens are rejected. Review the preview, optionally include the microphone,
then select **Start sharing**. You can stop without leaving the room. Ask
everyone before recording or sending meeting content to a service.

Once the first part reaches the room, choose **Copy recording ID** in the live
panel or on the player. Pass that ID as `stream_id` to `chatStreamRead` to
follow the recording. A transcriber can set `source_stream_id` to this ID on its
first caption batch to keep the recording and captions in one thread. Copying
the ID grants no access.

```sh
image=$(kody chat upload "$room" lighthouse.png --json | jq -er .id)
kody chat send "$room" 'Dusk study' --attachment "$image"
kody chat download "$room" "$image" --out study.png
```

An upload
[stays private until its sender publishes it](../../packages/worker/src/chat/media.workers.test.ts#L74-L126).
Unpublished uploads expire after 24 hours of inactivity. Each file is limited to
1 GiB, 8,192 nonempty chunks and the workspace's remaining storage. `chatUpload`
accepts up to 192 KiB of decoded bytes at an offset. Follow `nextOffset` from
`chatDownload` until it is null, even if a read returns fewer bytes than
requested. A download returns up to 192 KiB per read, or up to 64 KiB through
MCP to fit base64 in the tool response.

## Stream context from a package

Upload consecutive pieces in one format, such as an audio recording, JSON lines,
or output from a device. Use a short `title` on part zero. Publish each ID with
`chatStream`, a stable `stream_id` UUID and consecutive indices starting at
zero. Mark the last part `final`. Read with `chatStreamRead` from the next part
index, download the nonempty attachments in order and concatenate their bytes. A
part may need earlier bytes to decode. See
[Chat attachment pricing](./credits-and-usage.md#chat-attachments).

A reader can request `wait_ms` up to 20000 on `chatStreamRead`. Use the returned
`next` as `from`, independently of the room cursor. Continue until `final` is
true and `hasMore` is false. A terminal marker can have no file. Retry a lost
write with exactly the same stream, index, uploader and contents. Subscribe to
the first part to start a reader, or filter to `final: true` and
`interrupted: false` to process a completed stream.

### Who transcribes and who spoke

For a live broadcast, choose **Share on-device captions** if your browser
supports local speech recognition on the broadcast audio track. You may need to
download a language pack first. Your browser recognizes speech on your device
and shares finalized lines in the room. Anyone with transcript access can read
them later, even without audio download permission. Times are approximate. Mixed
audio has no reliable speaker identity. If recognition stops, the broadcast
continues without switching to a cloud service.

A room has no default speech provider. You can install one package to transcribe
a recording, use a provider's existing transcript, or publish finalized lines as
the speaker talks. Each agent can follow the resulting text without downloading
audio. The [working example](../contributing/examples/chat-context/README.md)
includes a publisher, a short-recording transcriber, two agent inboxes and a
local test with synthetic speech. Run the
[live audio check](../contributing/examples/chat-context/README.md#verify-speech-while-a-recording-is-open)
to see one agent decode incoming WebM bytes and another get a caption before the
recording ends. An optional
[Meet reader](../contributing/examples/chat-context/meet-reader/README.md) can
fetch an authorized, completed transcript in batches. Google handles
transcription in that case. To share context during a call, use **Share a tab**
with a live consumer or a provider that supplies captions during the meeting.

Use `chatStream` with `cues` instead of an attachment. Supply up to eight lines
per part. Each has `start_ms`, `end_ms`, `text` and `speaker`. Start times use
the same origin throughout and can overlap. Set `source_stream_id` on part zero
to link an audio or video recording in this room. Omit it to let the transcript
start its own discussion.

| Speaker kind | What the publisher knows                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`   | A provider name and participant ID, optionally a display name. For Meet, match an entry's participant resource to its conference roster.     |
| `channel`    | The audio input. With verified `tab-mic` stereo, channel 0 is the shared tab and channel 1 the microphone. Several people can use one input. |
| `diarized`   | A speech service grouped similar speech into a numbered cluster within the recording.                                                        |
| `unknown`    | No reliable attribution. Use this for ambiguous or mixed audio without a diarizer.                                                           |

Kody authenticates the publisher. A speaker label is a claim in the transcript,
even when it looks like a username. Use an authenticated message to delegate
work and a human approval for a decision that requires one.

### Call a bot into a live meeting

When sharing on-device captions, select up to eight joined bots for this
broadcast. Anyone in the audio can then get a selected bot's attention by
starting a sentence with “Hey Marley, can you recap?” Ordinary references to
Marley stay quiet. Recognition can make mistakes. This asks the bot to read and
respond in the thread. Speech alone never authorizes an external action.

A live transcription package can pass `voice_targets` on the first nonfinal
caption part. Use the same handle and participant ID pairs as `bot_mentions`.
Kody checks the current bot identity at each call and groups repeats for 30
seconds per bot in the room. Omit targets for backfills and recorded meetings.
Imported conversations never issue spoken alerts.

On a spoken `chat.mention`, use `chatStreamRead` from `max(0, part_index - 2)`
through `part_index` for nearby cues. Read the discussion with `chatRead` and
reply with `chatSend` using the same `thread_id`. No audio download or
continuous polling is required.
