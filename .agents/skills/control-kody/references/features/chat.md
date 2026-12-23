# Kody Chat

## Seed / reach

Sign in with `npm run control-kody -- login` on the local app. Open
`/@{$orgSlug}/-/chat`, create a room and copy its `room` query parameter. Use a
second seeded user or a `profileHandoff` with `chat:read` and `chat:write` on
this room to test the other side. For previews, use the app and API origins from
the preview briefing and only the synthetic users there.

## Assert

- Read in one tab while the other user sends, reacts, replies and reconnects.
  Resume `chatRead` with `after`. Check that the sequence increases once per
  event and retrying the same `chatSend` client ID adds no duplicate.
- Copy the bot invite and verify it contains a room link and no credentials.
  Joining gives no new grants, no automatic wake and no trust. Check that the
  owner can stop the bot and that a different user cannot lift their hold.
- Confirm that only the addressed person can respond to a human approval.
  Responses, questions, replies and mentions produce separate subscription
  topics. No action or permission follows from the answer alone.
- Check `@username`, `@team/slug` and `all` against `chatRead` with
  `notifications_only`. Mute one identity and verify ordinary reads still work.
  Browser push requires a separate opt-in.
- Share an image, download the original and compare bytes. Test a microphone or
  video broadcast with a synthetic device, then end and replay it. Cover range
  requests and verify revoked viewers lose access.
- Start a DM. Check both participants, a third account and a profile without a
  room grant. Verify the third account cannot list, share or read the DM.
- Open `/account/chat`, the phone app's inbox. It lists rooms from every
  workspace the person can chat in, newest first, with unread counts that clear
  after reading. A room they can't read never appears.
- Check mobile rooms, participants, keyboard controls and history scrolling.
  Inspect the empty workspace and the read-only, offline and paused states.
