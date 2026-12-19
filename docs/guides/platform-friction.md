---
id: platform_friction
title: Report friction
summary:
  Use for meaningful Kody friction, bugs, poor experiences, or suggestions:
  show the exact proposal and account-identity notification disclosure
  before asking for explicit approval, and write one actionable issue per
  submission (repro steps, expected vs actual, impact).
category: platform
audience: agents
---

# Report friction

Fix small Kody problems in scope, then offer a personal memory or explicitly
approved feedback if it helps. For contributor issues in this repo, use the
[friction log](../contributing/friction-log.md).

## What counts as Kody friction

Flag a confusing capability or package, reproducible bug, poor Kody experience,
concrete improvement, or reusable personal workaround. Ordinary provider
outages, authentication failures, and setup steps belong in
[integration bootstrap](./integration-bootstrap.md) unless Kody made them
meaningfully worse.

## Core rule

Name the issue briefly. Fix low-risk problems already in scope; propose memory
for durable personal context; offer feedback for a meaningful Kody issue. Keep
follow-up separate from the main task.

## Fix friction inline

Fix verified guidance errors within the authorized work and tell the user what
changed. Ask before changing behavior, adding jobs, changing visibility, or
widening scope.

## Memory changes require approval

Explain the proposed personal fact, preference, or durable workaround. Ask
before any write or deletion; run `metaMemoryVerify`, then use
`metaMemoryUpsert` or `metaMemoryDelete` only if verification supports it. Do
not store product bugs, transient state, or credentials. Approval is separate
from platform feedback.

## Submit platform feedback only after explicit approval

Show the exact summary and details and ask a direct question. Explain that the
approved text and account user ID, username, and email may reach deployment
admins immediately; delivered copies outside Kody cannot be recalled and may
remain after deletion. Silence, another approval, or a changed draft requires a
fresh yes.

Call `metaPlatformFeedbackSubmit` with `user_confirmed: true` only in an
interactive session after that yes. Use `other` when no category fits. Send
minimal context and no secrets or unrelated private content. If declined,
continue without submitting.

The rolling 24-hour limit starts at 20. Each of your last 80 submissions that is
in progress or resolved adds one slot, up to 100 per 24 hours. A separate limit
of 100 covers open, triaged, and in-progress submissions together. Before asking
for batch approval, check `metaPlatformFeedbackList` for
`submission_rate_limit`, `submissions_remaining`, and `next_slot_at`. Check the
totals for the three active statuses separately. Capacity can change before
submission.

Use `metaPlatformFeedbackGet` with `feedback_id` or `metaPlatformFeedbackList`
to check status. Reads and account export include submitter-visible resolution
notes and PR URLs, not reviewer identity or admin notes. Account deletion
removes rows and cancels queued delivery if it wins the race. For notification
delivery, see
[the admin event](https://kody.codes/docs/admin-events#platform.feedback.submitted-admins);
for retention and access, see
[Platform feedback](../use/privacy.md#platform-feedback).

## Write feedback admins can act on

One issue per call. Name the affected operation and symptom in the summary. Add
the goal, non-secret input, minimum reproduction, expected versus actual
behavior, exact error excerpt, frequency, impact, and workaround cost. For
suggestions lead with the problem; label suspected causes as guesses.

Details should use Markdown: bold labels for sections, numbered steps to
reproduce, inline code for names and IDs, and block quotes for verbatim errors.
Avoid raw HTML, images, and link syntax. Write URLs as plain text.

## Suggested phrasing

> May I submit this exact summary and details? Kody may send them with your
> account user ID, username, and email to deployment admins. Delivered copies
> outside Kody cannot be withdrawn and may remain after account deletion.
