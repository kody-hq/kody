# Registered state machines

Run `bash docs/models/check.sh --coverage` to compare this map with the
[generated reference](../contributing/state-machines.md). The command reads
local files and reports new and removed machines. It also flags duplicate rows,
unknown scope labels and links missing a guarded configuration. Use
[the inventory](./README.md#local-regression-checks) for every model, including
work outside the registry such as file retention, storage registration and job
editing.

Each row names one example. **Model** means a bounded schedule checks a specific
property of that machine. **Related** means a nearby interaction has a model,
while the named state or transition is only partially represented. **Graph**
means this map relies on the
[existing registry tests](../../packages/worker/src/state-machines.node.test.ts).
The [UI actor tests](../../packages/worker/client/ui-actor.node.test.ts) also
exercise selected event sequences. A graph check verifies reachable states and
legal transitions. It does not simulate a request that outlives a screen or a
transaction that races another writer.

These checks cover ordering and recovery. They provide no security assessment or
proof of correctness for an entire feature. See the linked specs for bounds,
environment assumptions and the events each example admits.

## Service and host lifecycles

| Machine                                      | Scope | Example                                                   | Ordering or state                                         |
| -------------------------------------------- | ----- | --------------------------------------------------------- | --------------------------------------------------------- |
| `oauth_device_authorizations.status`         | Graph | —                                                         | Device request transitions                                |
| `agent_registrations.status`                 | Graph | —                                                         | Registration claim and consumption transitions            |
| `invites.status`                             | Graph | —                                                         | Invitation acceptance, revocation and expiry              |
| `newsletter_signups.status`                  | Model | [ConfirmBatch](./newsletter/ConfirmBatch.tla)             | Confirmation, preference and outbox settlement            |
| `publish_builds.status`                      | Model | [ProviderBuild](./provider-build/ProviderBuild.tla)       | Provider replies and build sealing                        |
| `dead_letter_messages.status`                | Model | [DeadLetter](./dead-letter/DeadLetter.tla)                | Replay claims, cleanup and lease expiry                   |
| `package_approval_requests.status`           | Model | [ApprovalRequest](./approval-request/ApprovalRequest.tla) | Approval ID reuse and competing requests                  |
| `org_plan_transfers.status`                  | Model | [PlanTransfer](./plan-transfer/PlanTransfer.tla)          | Reservation, expiry, retry and application                |
| `org_transfer_staging.state`                 | Model | [StorageCutover](./resource-transfer/StorageCutover.tla)  | Copy and cutover, including a lost reply                  |
| `package_codemod_runs.status`                | Model | [CodemodItem](./codemod-page/CodemodItem.tla)             | Interrupted and resumed item processing                   |
| `dr_paced_restore_drill_runs.status`         | Model | [DrillVerdict](./restore-lease/DrillVerdict.tla)          | Drill result after interrupted recovery                   |
| `package_owner_error_spike.status`           | Model | [AlertWindow](./alert-window/AlertWindow.tla)             | Replay of healthy hours during rearming                   |
| `admin_account_deletion_approvals.lifecycle` | Graph | —                                                         | Approval lifecycle transitions                            |
| `community_reports.status`                   | Model | [ReportDecision](./community-reports/ReportDecision.tla)  | Concurrent moderation and retry after partial work        |
| `credential_inventory_runs.status`           | Model | [InventoryPage](./inventory-page/InventoryPage.tla)       | Scan cursor and delayed completion                        |
| `dr_paced_restore_drill_sources.status`      | Model | [RestoreLease](./restore-lease/RestoreLease.tla)          | Lease changes while saving a source checkpoint            |
| `email_inbound_dedupe_pointer.state`         | Model | [PointerCharge](./inbound-effects/PointerCharge.tla)      | Rollover and deletion before a late settlement            |
| `email_inbound_delivery.state`               | Model | [InboundStorage](./inbound-storage/InboundStorage.tla)    | Reclaim during storage completion                         |
| `email_inbound_subscription_effect.state`    | Model | [SuppressMissing](./inbound-effects/SuppressMissing.tla)  | Reclaimed effect with a missing message                   |
| `enablements.state`                          | Model | [EnablementGate](./enablements/EnablementGate.tla)        | Changes between planning and dispatch                     |
| `referrals.status`                           | Model | [RewardBatch](./referrals/RewardBatch.tla)                | A repeated invoice or interrupted reward                  |
| `execution_context_queued.lifecycle`         | Model | [Dispatch](./dispatch/Dispatch.tla)                       | Offer acceptance and queue expiry                         |
| `execution_context_runs.state`               | Model | [OfferRecovery](./dispatch/OfferRecovery.tla)             | Pause, reset and delayed offer delivery                   |
| `follows.status`                             | Model | [FollowSuffix](./follow-window/FollowSuffix.tla)          | Pause and resumption during a delivery window             |
| `user_email_claims.status`                   | Graph | —                                                         | Email claim and release transitions                       |
| `org_invite_links.status`                    | Graph | —                                                         | Invitation link transitions                               |
| `platform_feedback.status`                   | Model | [FeedbackRetry](./feedback/FeedbackRetry.tla)             | Reopen and triage during an edit                          |
| `package_invocation_ledger.status`           | Model | [InvocationPoll](./invocation-poll/InvocationPoll.tla)    | Duplicate caller waits while a claim is replaced          |
| `component_probe.status`                     | Model | [ProbeOrder](./status-probes/ProbeOrder.tla)              | Out-of-order observations change an incident              |
| `host_background_command.state`              | Model | [HostDrain](./host-drain/HostDrain.tla)                   | Pending spawn and process stop                            |
| `backup_export_controller.kind`              | Model | [ExportBudget](./backup-writes/ExportBudget.tla)          | Poll and restart budgets and the bookmark after a restart |

## UI flows

| Machine                        | Scope   | Example                                                   | Ordering or state                                                                      |
| ------------------------------ | ------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `ui.submission_gate`           | Model   | [CreateSubmission](./ui-feedback/CreateSubmission.tla)    | Two submissions before the next render                                                 |
| `admin_codemods.ui_run`        | Related | [CodemodRefresh](./codemod-page/CodemodRefresh.tla)       | History reconciliation before the UI releases the submission gate after a failed step  |
| `avatar.ui_crop`               | Model   | [AvatarPreview](./ui-feedback/AvatarPreview.tla)          | Preview replacement during decode and retry after a prepare error                      |
| `clipboard.ui_feedback`        | Model   | [ValueReceipt](./ui-feedback/ValueReceipt.tla)            | Clipboard promise or feedback timer after a value change                               |
| `connect_oauth.device_poll`    | Model   | [DeviceReply](./ui-feedback/DeviceReply.tla)              | A final status after a countdown can replace an error until reset and restart          |
| `connect_oauth.step`           | Model   | [ConnectView](./ui-feedback/ConnectView.tla)              | A completed receipt survives a late return to the connect step until explicit setup    |
| `connect_oauth.operation`      | Model   | [ConnectView](./ui-feedback/ConnectView.tla)              | Double-clicks and a prior completion while an operation is busy                        |
| `desktop.setup_operation`      | Model   | [Onboarding](./desktop-runner/Onboarding.tla)             | Bridge completion after a runner change                                                |
| `desktop.setup_step`           | Model   | [Onboarding](./desktop-runner/Onboarding.tla)             | Resuming an interrupted setup                                                          |
| `email_verification.feedback`  | Model   | [VerificationHint](./ui-feedback/VerificationHint.tla)    | Exclusive check and resend operations, feedback reset and empty results                |
| `landing_testimonials.pointer` | Model   | [PointerLoss](./ui-feedback/PointerLoss.tla)              | Pointer capture ends mid-gesture                                                       |
| `login.form`                   | Model   | [FormRetry](./ui-feedback/FormRetry.tla)                  | Duplicate retry during form submission and late error feedback                         |
| `oauth_consent.interaction`    | Model   | [PageReturn](./ui-feedback/PageReturn.tla)                | Browser navigation restores the controls. A delayed error belongs to the earlier view. |
| `passkey.registration_ui`      | Model   | [PromptLifetime](./ui-feedback/PromptLifetime.tla)        | Display one browser prompt and release its spinner on the matching completion          |
| `password_reset.form`          | Model   | [FormRetry](./ui-feedback/FormRetry.tla)                  | An older form response arrives while a retry is in progress                            |
| `package_publish.ui_checks`    | Model   | [ValueReceipt](./ui-feedback/ValueReceipt.tla)            | A different commit is selected before checks finish                                    |
| `two_factor_verify.form`       | Model   | [FormRetry](./ui-feedback/FormRetry.tla)                  | A retry clears the previous form error and waits for its own response                  |
| `ui.undoable_action`           | Model   | [UndoReplacement](./ui-feedback/UndoReplacement.tla)      | Replacing or undoing a pending action                                                  |
| `username.availability_ui`     | Model   | [UsernameChoice](./ui-feedback/UsernameChoice.tla)        | Current draft and late name availability replies                                       |
| `username_signup.form`         | Model   | [FormRetry](./ui-feedback/FormRetry.tla)                  | After confirmation and a failed submission, only the new retry can update feedback     |
| `desktop.update_readiness`     | Model   | [ArchitectureSwap](./desktop-runner/ArchitectureSwap.tla) | Downloaded and staged native build during a later error                                |
| `desktop.update_check`         | Model   | [UpdateCheck](./desktop-runner/UpdateCheck.tla)           | A manual check joins an automatic download and shares its result                       |
| `desktop.machine_operation`    | Model   | [RunnerAction](./desktop-runner/RunnerAction.tla)         | Status refresh during start, stop or reset                                             |
