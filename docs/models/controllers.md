# Interfaces and controllers

The [runner](./README.md#local-regression-checks) checks
[42 configurations](./expectations/controllers.txt) in this group. The 10
guarded runs preserve the listed behavior. The 32 controls introduce a mistake
and should violate their named property. They illustrate regressions that a
change could introduce. A failed control alone does not establish a bug in
production.

For example, a backup export can expire after its first poll. Its replacement
uses the new bookmark and the polls left in the original budget. The last
allowed poll can still succeed. `ResetPolls` shows how counting from zero again
would exceed the budget. To inspect this trace, run the following.

```sh
TRACE=1 bash docs/models/check.sh --both backup-writes
```

| Model                                                  | Schedule                                                                                        | What the user sees                                                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [ExportBudget](./backup-writes/ExportBudget.tla)       | Two polls and one restart, including a lost export on the final poll.                           | The last poll can complete. A restart can issue a new bookmark but does not reset the remaining poll budget.                                   |
| [UpdateCheck](./desktop-runner/UpdateCheck.tla)        | Up to two manual clicks join an automatic feed check, download or dialog, then the timer fires. | One check stays active. An up-to-date result or failure produces one dialog for joined manual requests. The later automatic check stays quiet. |
| [AvatarPreview](./ui-feedback/AvatarPreview.tla)       | Two decodes finish in either order. Preparing the crop fails once.                              | The preview belongs to the selected file and a retry clears the preparation error.                                                             |
| [UsernameChoice](./ui-feedback/UsernameChoice.tla)     | Two different drafts are checked. Either can be cleared or rejected locally.                    | The active draft owns the availability hint.                                                                                                   |
| [VerificationHint](./ui-feedback/VerificationHint.tla) | Resend and status clicks compete. One operation may return no result.                           | One operation owns the spinner. Retry clears the old message and an empty response releases the controls.                                      |
| [FormRetry](./ui-feedback/FormRetry.tla)               | A retry after a form error receives a repeated click or a delayed response.                     | Only the current submission can replace the pending state with feedback.                                                                       |
| [PromptLifetime](./ui-feedback/PromptLifetime.tla)     | A browser prompt opens after options load while an earlier completion is still queued.          | The active request owns the spinner through both stages.                                                                                       |
| [PageReturn](./ui-feedback/PageReturn.tla)             | The browser restores a cached page before an old error arrives.                                 | The user can click again and the old error cannot replace current feedback.                                                                    |
| [DeviceReply](./ui-feedback/DeviceReply.tla)           | A countdown expires before the poll reply, optionally followed by a restart.                    | A result can replace the local expiry only in its original view.                                                                               |
| [ConnectView](./ui-feedback/ConnectView.tla)           | The operation settles alongside a step transition, a repeated click and a delayed event.        | The save receipt stays visible, and only the current completion releases the button.                                                           |

## Trace replay

With the repository dependencies installed, run the following from the root.

```sh
TRACE=1 bash docs/models/check.sh --replay
```

The [driver](./replay.ts) captures 16 short runs with fixture data. It invokes
everystate once per configuration and checks every observation. The first
observation must match an initial state. Each later one names a model action and
records the fields visible at that step. The same trace must also disagree with
each selected negative control at the specified action. A malformed trace,
ignored input or timeout fails the run.

- [JobEdit](./job-edit/JobEdit.tla) runs the Jobs store against an in-memory
  SQLite database with the Jobs migrations. It reads the job before a pause,
  claim or scheduled retry and checks the outcome of a delayed edit. Each trace
  ends at the write. The caller's audit is outside this replay.
- `FormRetry` records the displayed state, message and whether a second click
  was accepted. It varies the order of the click and a delayed reply for four
  forms. Only the second request's error counts as settled.
- `DeviceReply` records the view after a timer tick, expiry and a late success.
  One run opens a new view before the reply. Reset and restart form one action.
- `ExportBudget` records polls, restarts and bookmarks at the mock API boundary.
  The last poll can complete, stay pending or report another lost export. A
  terminal limit comes from the controller's typed error.

The driver uses no production data or provider calls. A match shows that one
model path explains the recorded fields. Other paths, hidden state and eventual
progress need separate checks. The full model suite explores the bounded
schedules independently of these examples.

## Implementation checks and limits

The
[export tests](../../packages/backup-control-plane/d1-export-api.node.test.ts)
exercise the real controller with simulated API responses. The model assumes
each request eventually settles. The
[update tests](../../packages/desktop/test/updates.test.cjs) cover overlapping
checks and feedback. The model follows a current build or a failed check or
download. Native architecture staging has a
[separate model](./desktop-runner/ArchitectureSwap.tla) and
[tests](../../packages/desktop/test/architecture.test.cjs).

The [UI actor tests](../../packages/worker/client/ui-actor.node.test.ts) pair
request identifiers with responses, test repeated clicks and exercise timer
expiry and reset. The
[registered UI actors](../../packages/worker/client/state-machines.ts) link to
the definitions. Each has a corresponding state test in the same directory.
`FormRetry` follows the shared error and retry path of the login, username
signup, password reset and two-factor forms. The models check display and
request ordering only. They take server results as inputs.

The
[username field](../../packages/worker/start/components/username-choice-field.tsx)
uses a query keyed by the draft. The
[avatar editor](../../packages/worker/start/pages/account-avatar-editor.tsx)
tracks the decode generation. The
[device step](../../packages/worker/start/pages/connect-oauth-device-step.tsx)
also guards timers and callbacks. The
[pending verification page](../../packages/worker/start/pages/pending-verification.tsx)
has a separate background [delivery poll](./mailbox/DeliveryPoll.tla).
