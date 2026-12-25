# Kody Chat

## Seed / reach

Sign in with `pnpm run control-kody -- login` on the local app. Open
`/@{$orgSlug}/-/chat`, create a room and copy its `room` query parameter. Use a
second seeded user or a `profileHandoff` with `chat:read` and `chat:write` on
this room to test the other side. For previews, use the app and API origins from
the preview briefing and only the synthetic users there.

## Assert

- Read in one tab while the other user sends, reacts, replies and reconnects.
  Resume `chatRead` with `after`. Check that the sequence increases once per
  event and retrying the same `chatSend` client ID adds no duplicate.
- Copy the bot invite and verify it contains a room link and no credentials.
  Compare all three delegation modes. Verify the inviter's website ID against
  `accountActorId` and check the private selection with `trustedActorIds`.
  Joining alone gives no grants or automatic wake. Check that the owner can stop
  the bot and that a different user cannot lift their hold.
- Join two bots with distinct names. Tap one name in a message and in a thread.
  Check insertion at the caret, rename handling and exact notification delivery.
  Check a public link card in both views and start a YouTube player on demand.
- Confirm that only the addressed person can respond to a human approval.
  Responses, questions, replies and mentions produce separate subscription
  topics. No action or permission follows from the answer alone.
- Check `@username`, `@team/slug` and `all` against `chatRead` with
  `notifications_only`. Mute one identity and verify ordinary reads still work.
  Browser push requires a separate opt-in.
- Share an image, download the original and compare bytes. Test a microphone or
  video broadcast with a synthetic device, then end and replay it. Cover range
  requests and verify revoked viewers lose access.
- Publish timed captions on a recording with one selected bot. Verify a single
  meeting row, a spoken callout to just that bot, thread context, replies,
  scrolling back, **Follow live** and the last cue after reload.
- Start a DM. Check both participants, a third account and a profile without a
  room grant. Verify the third account cannot list, share or read the DM.
- Open `/account/chat`, the phone app's inbox. It lists readable rooms across
  workspaces, newest activity first, falling back to room creation time when no
  activity preview is available. It queries the 60 most recently created rooms
  for previews and unread counts; failed or timed-out requests leave the room
  listed without a preview or unread count. Check that unread counts clear after
  reading and that
  [unreadable rooms stay out of the list](../../../../../packages/worker/src/chat/room.workers.test.ts#L2925-L2967).
- Check mobile rooms, participants, keyboard controls and history scrolling.
  Check the composer with the keyboard open. Inspect the empty workspace,
  read-only and paused states, recovery from offline and HTTP polling while a
  socket reconnects.
