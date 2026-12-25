# Execution contexts

An execution context is a machine running `kody daemon` that registered with
Kody so execute runs can go there instead of Kody cloud. Flag
`execution-contexts` (off, audience `experiments_opt_in`): when off, management
routes answer `403 { error: "feature_disabled" }` and `context`, `fallback` or
`requires` fail with `feature_disabled`. Protocol:
[ECP v1](./execution-context-protocol.md). Performance and hop recordings:
[execution-context performance](../execution-context-performance.md) (the
[daemon config service](../../../packages/worker/src/execution-contexts/service.ts)
grants a 24 h recording window; re-enabling keeps the expiry; samples upload
after the result into `REPO_SESSION_BLOBS` and never delay it).

## Pieces

| Piece                                                                                     | Where                                                                                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Protocol (envelopes, frames, HTTP signatures, replay, server keys, vectors)               | `packages/shared/src/execution-context-protocol/`                                                           |
| Session Durable Object (`ExecutionContextSessionV1`, one per context, on `kody-platform`) | `packages/worker/src/execution-contexts/session-do.ts`                                                      |
| Registration, connect ticket, connect, server keys                                        | `packages/worker/src/execution-contexts/key-routes.ts`                                                      |
| Management, sharing, chain, runs, audit                                                   | `packages/worker/src/execution-contexts/service.ts`, MCP `executionContext*` / `executionChain*`            |
| Routing for execute (`context`, `fallback`, `requires`)                                   | `packages/worker/src/execution-contexts/routing.ts`, `execute-routing.ts`                                   |
| Lease authentication on CapabilityProxy and package graph                                 | `packages/worker/src/open-api/authenticate.ts`                                                              |
| API edge WebSocket forward (rate limited per context and IP)                              | `packages/api-worker/src/edge.ts`                                                                           |
| CLI (`kody context`, `kody chain`, `kody daemon`)                                         | `packages/cli/src/execution-context/`                                                                       |
| Website Start functions (page, chain, daemon card, desktop setup)                         | `packages/worker/start/server/execution-contexts.ts`                                                        |
| Website capability hops, page data, machine-access grants                                 | `packages/worker/src/app/handlers/execution-contexts.ts`                                                    |
| Host commands (ADR 0093): process manager, authorize hop, opt-in route                    | `packages/cli/src/execution-context/host-commands.ts`, `packages/worker/src/execution-contexts/commands.ts` |

Machine access loads separately from the list and chain
([listing machines](../../use/execution-contexts.md#listing-machines)).

## Lifecycle

```mermaid
sequenceDiagram
  participant CLI as kody daemon
  participant Edge as api edge
  participant API as origin
  participant DO as ExecutionContextSessionV1
  CLI->>API: POST /v1/execution-contexts (signed by the new key, token needs execution_context:create)
  CLI->>API: POST /v1/execution-contexts/connect-ticket (HTTP signature)
  CLI->>Edge: GET /v1/execution-contexts/connect?ticket=...
  Edge->>API: forward upgrade (no cookies, no authorization)
  API->>DO: fetch (hibernating WebSocket)
  DO-->>CLI: welcome (signed server frame)
  CLI-->>DO: hello
  Note over API,DO: execute picks a target from context or the chain
  DO-->>CLI: run.request
  CLI-->>DO: run.accept
  DO-->>CLI: run.commit (lease starts)
  CLI-->>DO: run.ready
  DO-->>CLI: run.start
  CLI->>API: CapabilityProxy call, Kody-ECP-Signature + Kody-ECP-Run
  API->>DO: authorizeRunCall, then fresh access check for the requester
  CLI-->>DO: run.result
```

## Background service

`kody daemon install` (or `kody connect`: register, then install) runs a
per-user service. Code in `packages/cli/src/execution-context/`: `service.ts`,
`service-commands.ts` (install, status, logs, restart, uninstall,
`kody update`), `auto-update.ts`, `runner-lock.ts`.

| OS      | Service                                                                                                                                                                                                                                               |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | `systemd --user` unit `kody-daemon-<ecid>.service`, `Restart=always`, `RestartPreventExitStatus=0`, start limit, `WantedBy=default.target`. Install prints `sudo loginctl enable-linger <user>`, never runs it.                                       |
| macOS   | LaunchAgent `codes.kody.daemon.<ecid>` via `launchctl bootstrap gui/<uid>`, `RunAtLoad`, `KeepAlive` on failure, `ThrottleInterval`.                                                                                                                  |
| Windows | Task `\Kody\kody-daemon-<ecid>` (`schtasks /Create /XML`, UTF-16, logon trigger, `InteractiveToken`, `LeastPrivilege`, no admin) running hidden `daemon-task.ps1` as supervisor; stop uses `schtasks /End` plus `taskkill /T /F`. No Windows Service. |

- Windows runtime: workerd `windows-64` (also on arm64 under emulation) cached
  as `workerd.exe` in `%LOCALAPPDATA%\kody\cache`. `fs-access.ts` handles drive
  letters, UNC, `\\?\`, case-insensitive containment and junctions;
  `host-fs-shim.ts` keeps `/bundle`, `/tmp`, `/dev` virtual; orphan reaping uses
  `Get-CimInstance Win32_Process`; `raiseSignal` dispatches in-process because
  self-signalling is a hard TerminateProcess.
- Units hold only paths, context id, `PATH` and `KODY_DAEMON_SERVICE`, never a
  token or passphrase. Install refuses root and npx, pnpm dlx, bunx or temp-dir
  CLIs and points at `npm install -g @kodycodes/cli`.
- A service has no TTY, so install offers to rewrap a passphrase key with a file
  key (`wrapping-key`, mode 600, beside `key.enc`); the Ed25519 key still signs.
- Revoke or delete stops for good: a `revoked` frame or 401/403 `revoked` /
  `unknown_context` makes `runDaemon` return, write `stopped.json`, disable the
  service and exit 0 (not restarted).
- `daemon.json` (pid, version, manager) lets `kody daemon status` flag an old
  CLI. SIGTERM drains in-flight runs, so restart and update finish runs first.
  Re-running install repairs the unit. A background command keeps its slot from
  admission through cleanup. On POSIX, if the group leader exits after TERM
  while descendants remain, the daemon retains the five-second escalation timer
  and the slot. Shutdown escalates immediately.
- **Auto-update:** on start and every ~4 h (±30 min) read npm `latest` for
  `@kodycodes/cli`, verify sha512, extract into the managed store
  (`$XDG_DATA_HOME/kody/cli` on Linux, `<config>/cli` elsewhere), reuse or
  `npm install` deps, prove `kody version`, point `current.json`. Never
  downgrades; failures back off 1 h doubling to 24 h (`update-state.json`).
  After runs and background commands finish (`drainHold`, max 24 h) it
  relaunches: services exit 75, terminal or desktop daemons supervise the new
  version (`KODY_DAEMON_SUPERVISED=1`). A version exiting within 60 s falls
  back; three such starts mark it bad. Disable with local policy `autoUpdate` or
  `KODY_DAEMON_AUTO_UPDATE=0`; the context page shows `autoUpdate: on|off`.
- **One runner per context:** `daemon.lock` (O_EXCL) after hand-off; a second
  terminal or desktop daemon exits naming the holder, a service polls. A server
  `1012 replaced` close makes the daemon log other local daemons and exit.
- Desktop setup: sign in, personal register, optional team attach, runner.
  Team-first setup (`putDesktopExecutionFirst` with `targetOrgSlug`) attaches
  the personal registration and puts it first in the org chain without
  re-registering. Daemon card and **This machine** call
  `runExecutionContextDaemonAction` (pause, resume, restart, update, logs).

## Revoke, then delete

- `executionContextRevoke` (`DELETE /v1/execution-contexts/{id}`,
  `kody context revoke <name>`) kills the key, disconnects, cancels in-flight
  runs and releases the name; the row lists as revoked for 30 days.
- `executionContextDelete` (`POST /v1/execution-contexts/{id}/delete`,
  `kody context delete <name>`, Delete on a revoked context) needs
  `execution_context:delete` plus Manage, owner org only; unrevoked is
  `context_not_revoked`.
- `deleteContext` drops it from every chain (cloud stays last; empty falls back
  to cloud), soft-deletes `execution_context` and machine-capability grants,
  bumps affected org access epochs, then deletes machine capabilities, opt-ins,
  attachments, chain entries and the row. **No foreign keys: add new dependent
  tables to that batch.**
- Run records keep `metadata.executionContext` so `ranOn` still renders; the
  session DO history becomes unreachable and expires with the object.

## Host commands

[ADR 0093](../decisions/0093-execution-context-host-commands.md):
`kody.command.*` runs shell commands on the machine. Both switches must be on:

- **Local opt-in** `commands.enabled` in `execution-context-policy.json`
  (`kody context commands on|off`, desktop **Machine › Allow commands**; missing
  is off).
- **Server state** `grant.commands.enabled` in `grant_json`. Only the signed
  `POST /v1/execution-contexts/commands` (ECP signature plus consumed nonce)
  sets `true`; `executionContextUpdate` accepts `false` and refuses `true` with
  `commands_opt_in_local`. Writes bump `grant_version` and push `grant.update`.

**Operator only:** commands run as the machine's OS user, which holds its Kody
login and key, so `loadContextAccess` gives `canRunCommands` (and
`execution_context:command`) to the operator alone. `executionContextShareSet`
refuses `commands: true` with `commands_operator_only` (old command grants
confer nothing), the daemon never gives `hostCommands` to a `sharedRun`, and
profiles can withhold it. Commands drop every `KODY_*` env var and refuse a
`cwd` in the credential denylist (defense in depth only).

```mermaid
sequenceDiagram
  participant Code as run code (workerd)
  participant D as kody daemon (HostCommands)
  participant API as CapabilityProxy
  participant DO as ExecutionContextSessionV1
  Code->>D: kody.command.run / start (local runtime bridge)
  D->>D: local opt-in and grant.commands on? else commands_off
  D->>API: kody.command.authorize (signed, Kody-ECP-Run)
  API->>API: lease, grant.commands, canRunCommands, audit command_started
  D->>D: spawn as the daemon user (process group)
  D-->>DO: command.finished frame
  DO->>DO: audit command_finished (exit, signal, duration, reason)
```

- `HostCommands` lives with the daemon, so background jobs outlive the 90 s run
  window. Jobs belong to the requester (others get `command_not_found`); either
  switch off, revoke or shutdown kills every process group.
- Audit rows hold the command (first 1000 chars, trimmed to valid JSON), cwd,
  env keys, run id and background flag, never env values (output may contain
  them).
- Package attribution comes from origin, not machine code: `recordRunPackages`
  (`run-packages.ts`) records `entries` and `all` on the lease, and
  `command_started` carries `entryPackageIds` (first 8) and `packageCount`.
- Saved package code gets the same `kody.command` via
  `__kodyCreatePackageBoundKody`, with the same checks.
- Cloud and `--local` runs throw `execution_context_command_requires_context`;
  the authorize hop refuses other principals with that code.
- Windows: `pwsh`, `powershell.exe` or `cmd.exe` (`shell: 'cmd'`), UTF-8, hidden
  windows; `.cmd` / `.bat` resolve via `PATHEXT` with escaped args
  (`windows-command.ts`); kills use `taskkill /T /F`.

Tests: `packages/cli/test/host-commands.test.ts`,
`packages/cli/test/execution-context.test.ts` (real daemon and workerd against a
fake ECP server), `execution-contexts/commands.node.test.ts`. PR Validate runs
the host-command tests on Linux and adds macOS and Windows x64 when the PR
touches platform inputs. The full queue suite runs all three. Nightly Validate
also runs the Windows Arm suite and routes failures to the factory.

### Machine access data model

Machine access narrows these powers per person, profile and package. The machine
defines capabilities; Kody stores who may use them.

**Storage and grants**

- `machine_capabilities` (`0276-machine-capabilities.sql`): one row per power,
  kind `shell` | `command` | `lan` | `fs`, name unique per context and kind;
  `allowed_packages_json` is its package list.
- A grant is a `grants` row (resource type `machine_capability`, permission
  `machine_capability:use`). Like `execution_context:execute`, it never comes
  from a role, so checks read the grant directly. Who may change grants is
  decided on the context (`execution_context:manage_access`); `accessGrant`
  refuses to add one, `accessRevoke` removes one. Org transfer leaves
  capabilities and grants in the owning org.
- Local layer: the policy file's `capabilities`
  (`packages/cli/src/execution-context/machine-capabilities.ts`, edited with
  `kody context capability`). A named command is a fixed `exec` plus allowed
  argument shapes (exact words or whole-argument patterns);
  `resolveMachineCommand` returns the `execFile` call or refuses with
  `machine_command_args_refused`. A network entry is IPs or CIDRs plus ports.
  Executable paths stay on the machine.
- **Sandbox
  ([ADR 0108](../decisions/0108-host-commands-sandboxed-unless-personal.md)):**
  with `build-providers` enabled for the operator, routing requests
  `sandboxHostCommands` for non-personal runs and skips older daemons when host
  commands are enabled. `command-sandbox.ts` plans the paths and builds the
  Seatbelt profile or bubblewrap arguments, `sandbox-proxy.ts` holds the
  per-command domain allowlist, and `host-commands.ts` wraps the launch and
  reports `sandbox` to the authorize hop for the audit row.
- **Reporting:** `POST /v1/execution-contexts/capabilities`, signed with the
  context key (like the host commands opt-in) so only the machine adds or
  widens. Full set (kind, name, description, summary of argument shapes or hosts
  and ports); `syncMachineDefinedCapabilities` upserts `command` and `lan` rows;
  dropped definitions get `removed_at`, soft-deleted grants and a cleared list.
  Reported on `kody context capability add|remove`, daemon start and policy-file
  change; audited `machine_capabilities_changed`. Folders count toward the
  100-entry report limit.

**Named commands:** `kody.command.run({ capability, args })`. `HostCommands`
resolves from local policy, refuses fields other than `args`, `timeoutMs`,
`maxOutputBytes`, and sends `kody.command.authorize` (name and args). Origin
`assertNamedCapabilityAccess` requires a live `command` row, operator or grant,
the profile chain and token scope for `machine_capability:use`, and the package
rule over the lease's entry packages (`assertMachinePackageAccess`; a truncated
package set is refused). It does not need the shell opt-in; turning the shell
off leaves named-command jobs running.

**Shell** (`shell` / `shell`): both the default rule and an explicit package
list apply to
[starting commands and managing shell jobs](../../../packages/worker/src/execution-contexts/commands.node.test.ts).
When the shell is on with an empty list, the
[`open_shell` notice](../../../packages/worker/src/execution-contexts/box-notices.ts)
offers
[suggestions from recent shell use](../../../packages/worker/src/execution-contexts/machine-access.ts).

**Whole local network** (`grant.egress.mode` `public-and-lan`) is `lan` / `*`, a
name no machine can define: added by 0284 and `ensureNetworkCapability`, listed
only while on, never shareable. `authorizeContextLan` with `*` checks that the
caller can run on the context and that the run passes its package rule, then
records `lan_used` with `wholeNetwork`. In that mode the egress gate asks before
a run's first request to each local address or name (`localhost`, `.localhost`,
`.local`) and port (parallel firsts ask once), and blocks on refusal; other
names resolving locally are not asked; `kody execute --allow-private-network`
never asks. `setMachineAccessPackages` saves a `*` list only when the last
reported client is Kody CLI 3.44.0+ (`wholeNetworkAskCliVersion`), else
`daemon_outdated`; a later downgrade stops asking.

**Named network destinations:** plain `fetch`. The egress gate
(`packages/cli/src/local-egress.ts`) holds the machine's `lan` entries; when
egress mode would refuse and the host is an IP literal inside an entry, it asks
`/lan-authorize`, which sends `kody.lan.authorize` (name, address, port).
`authorizeContextLan` applies the named-command checks to the `lan` row and
records `lan_used`. Allowed traffic leaves through a second workerd network
service (`lan`) bound only to the gate; redirects return to the run so each hop
is checked. `machineLanCovers` re-reads policy before each ask, so narrowing
applies mid-run. Host names never match, so DNS rebinding cannot widen.

**Host folders (`fs`):** reported one per folder (path and mode). Names come
from `folderCapabilityNames` (the `kody context policy allow` name, else the
folder name, plus a path hash on collision; never order-dependent).
`kody.fs.authorize` (`authorizeContextFolder`) needs a live `fs` row and the
operator, enforces the package rule, records `fs_used` on success, and needs no
new scope. `resolveHostPath` asks once per folder per run before first use
(writes also ask for every allowed folder inside the path); refusal fails that
call with `EACCES` and re-asks next time. A missing `fs` row returns
`machine_capability_off` and fails the operation. Run code cannot call
`kody.fs.authorize`.

**Package lists:** `executionContextMachineAccessPackagesSet` sets a
capability's list. With a non-empty list,
[`assertMachinePackageAccess`](../../../packages/worker/src/execution-contexts/commands.ts)
requires listed entry packages and rejects ad hoc code. With an empty list, the
package rule allows ad hoc code and checks package ownership against the
context's org: entry packages for named commands and destinations, the full
served graph for shell, whole LAN and host folders.

The [package check](../../../packages/worker/src/execution-contexts/commands.ts)
uses an owner-scoped lookup for the default decision. It uses a cross-org
package lookup only to label already-refused packages in the error, including
the owning org and whether the package is a transitive dependency.

**Package declarations:** every entry package of a run using a named command or
network destination must declare it in its served published `kody.machine` by
name and kind (`packagesNotDeclaring` in `machine-needs.ts`), else
`machine_need_undeclared` naming packages and JSON to add. Imported packages and
ad hoc code do not declare. For folders a missing declaration is only logged
(`undeclaredPackageIds` on `fs_used`) when the operation is authorized.

**People and profiles**

- Non-operators need the context shared (`access.usable`) plus a live
  `machine_capability:use` grant reaching them as user, team member or org
  member (`hasMachineAccessGrant`), rechecked every use so revoke or unshare
  stops the next call. Only the operator grants (`grantMachineAccess`, `command`
  and `lan` only); operator, Manage holders and org owners list and revoke. On
  the machine a `sharedRun` gets `HostCommands` with `namedOnly` (refuses every
  shell call before asking) and the `lan` entries; host folders stay unmounted.
- Profiles get a grant from the person they act for, who must be the operator or
  a grant holder (`grantMachineAccess` with a `profile` subject via
  `grantResourceToProfile`: own active profile, every parent holds it first).
  `hasMachineAccessGrant` never matches profile grants; the profile chain check
  in `assertNamedCapabilityAccess` reads them. That person, the operator, Manage
  holders and org owners revoke.
- The three machine access tools pass the surface gate with
  `execution_context:manage_access` or `execution_context:execute`; without
  `manage_access` (`MachineAccessScope.withoutManageAccess`) callers only grant,
  list and revoke on their own profiles, and a profile caller grants only to its
  sub-profiles. Anyone who neither manages nor has the machine shared is refused
  before definitions are read.

### End-to-end check

`tools/e2e/execution-context-commands.ts` checks a real deployment unattended.
It registers a throwaway context with temporary `XDG_CONFIG_HOME`,
`XDG_STATE_HOME`, and `XDG_DATA_HOME` directories, turns commands on locally,
starts a daemon, runs an `execute` routed to the context that runs a foreground
command and a background start, poll, and kill, checks the audit log for
`command_started` and `command_finished`, then revokes and deletes the context.
It never touches the default CLI config or an existing context.

```sh
KODY_API_TOKEN=<token with execution_context:create, execution_context:execute, execution_context:command, execution_context:delete> \
  npm run e2e:context-commands -- --api-url https://api.kody.codes
```

The account needs the `execution-contexts` experiment on. PR previews sign with
the committed test key set; set `KODY_ECP_TRUST_TEST_ROOT=1` to run it against a
preview (see the TEST ONLY rule below).

## Rules that matter

**Keys and trust**

- The private key is generated on the machine and never leaves it, stored
  AES-256-GCM wrapped by the OS keyring or `KODY_CONTEXT_KEY_PASSPHRASE`. Linux
  Secret Service and Windows Credential Manager use `@napi-rs/keyring` (Windows
  keeps it by default); macOS uses `/usr/bin/security` (`keyring-entry.ts`) with
  a wait notice at 1.5 s, a kill after `KODY_KEYCHAIN_TIMEOUT_MS` (2 min) and
  signal cleanup via `helperChildren`. `--key-storage file` is mode 600 on
  POSIX, profile ACL on Windows.
- Server frames are signed with `ECP_FRAME_SIGNING_KEYS`; daemons trust only
  `/v1/execution-contexts/server-keys` signed by a root pinned in
  `server-keys.ts` (test set only when the signer is a test key). Without the
  secret the session refuses to connect: set it through the Deploy workflow,
  never by hand, before enabling the flag.
- **TEST ONLY:** previews and local dev serve keys signed by `root-test-1`,
  whose private key is public. The CLI trusts it only with
  `KODY_ECP_TRUST_TEST_ROOT=1` and an https `*.workers.dev` or `localhost` API
  (`serverKeyRootsFor` in `client.ts`). Never set it on a real machine.
- The connect ticket is a bearer secret in a query string: the edge never logs
  it and Sentry redacts it.

**Access and credentials**

- Share-with-all is the `all_members` flag on the context or attachment, never
  an `org`-subject grant (refused); compiled access gives every live Member
  `execution_context:read` and `:execute`. Share changes and detach bump
  `access_epoch`.
- Every API hop re-checks the requester's live access (account, membership,
  share, opt-in, attachment); loss ends the lease `access_lost`, as do leaving,
  opting out, detaching and narrowing.
- The operator must stay a live org member, else others get `operator_left`
  (fail closed).
- Operator runs have cloud-equal access (workflows and `contextRuns: 'deny'`
  capabilities via `credential.contextRunByOperator`, kept across lineage);
  nested `execute` runs on cloud. Others get `context_run_denied` for those.
- Credentialed calls (`authenticatedFetch`, `gatewayFetch`,
  `oauthClientCredentials`, `credentialClient*`) run in Kody cloud, so values
  never reach the machine
  ([0083](../decisions/0083-context-runs-never-see-credential-values.md)). There
  is no context-level credential setting: runs use the requester's credentials
  as in cloud, and routing never skips a context for credential reasons. On
  shared contexts only the operator and opted-in people can run
  (`not_opted_in`); opt-in is credential consent (`trust-copy.ts`,
  `universal/execution-context-trust-copy.ts`).
- The `execute` `credentials` call map is stored on the lease
  (`ExecutionContextLease.credentials`); CapabilityProxy refuses a `credentials`
  field from the machine.

**Routing**

- Chains are per user per org, at most 8 entries, cloud last when present (a PUT
  with anything after cloud is 400); omitting cloud makes it strict.
- A named context never falls back without `fallback: "chain"`.
  `requires: ["fs" | "lan"]` skips cloud.
- Busy (not accepting, every slot taken, or `run.reject` `code: "busy"`) is
  skipped like offline with `outcome: "busy"` in `ranOn.attempts`; undispatched
  accepts count toward `maxConcurrent`. A named context without fallback fails
  saying it was busy.
- Offline or unusable targets fail by default, listing skips.
  `whenOffline: "queue"` waits `queueMinutes` (default 60, max 1440), re-checks
  access on reconnect, and fails `execution_context_queue_expired`. The session
  removes the queue entry atomically with either commit or a durable failure.
  Pending failures keep the child and parent handles until their writes and
  notification handoffs settle. An alarm retries interrupted work with the
  original end time and the same run and package delivery key. Delivery to
  individual error subscribers remains best effort. `queued_outcomes` retains
  the failure and its time separately from the request for a late parent.
  History cleanup keeps up to 1,000 recent outcomes per session for up to 30
  days. Requester purge removes them.
- Runs and automations (`execution` on jobs, webhooks, subscriptions, workflow
  steps) may set `context` or `chain`; API, MCP and UI beat the manifest.
  Automations use the runner's access; unset, they run in cloud if the flag is
  off for that person, else walk their chain with cloud appended even when
  strict ([0086](../decisions/0086-automation-execution-contexts.md),
  [automation router](../../../packages/worker/src/execution-contexts/automation-settings.ts)).
- The
  [chain display helper](../../../packages/worker/src/execution-contexts/service.ts)
  omits missing or revoked contexts; an explicit cloud pin may suggest the
  user's chain.
- Every routed execute response carries `ranOn` (MCP `structuredContent`, CLI
  `--json`, `POST /v1/execute`; pre-routing errors may omit it):
  `{ kind: "cloud" | "context", id: "cloud" | "ec_…", name: "Kody cloud" | context name, yours?, attempts, fellBackToCloud }`,
  plus text such as `Ran on build-box (your machine).` or
  `Ran on Kody cloud after build-box was busy.` `runGet` adds `metadata.ranOn`;
  `executionContextRunList` rows carry `{ kind, id, name }` or null.
  `routeExecute` persists `metadata.executionContext` onto still-running rows
  when a machine takes or queues a run (and updates if routing moves to cloud),
  and webhook delivery rows copy `executionContext` from the bound export
  invocation so `runList`, `runGet`, and `execution_context_id` filtering match
  both while running and after completion.

**Daemon runs**

- Egress: the grant's `egress` (from `welcome`, re-applied on `grant.update`) is
  enforced by `local-egress.ts` as `globalOutbound`; refusals name the mode,
  host and port and point to `executionContextUpdate` `grant.egress` instead of
  workerd's `internal error; reference = …`.
- **Host folders:** `grant.fs` intersected with local policy
  (`kody context policy`, `execution-context-policy.json`; absent is none),
  `realpath`-canonicalized, narrower mode wins, re-applied on change. The daemon
  advertises `features: ["fs"]` only while something is mounted; routing refuses
  `requires: ["fs"]` with `no_fs` or `no_local_fs`. Operator only: nothing is
  mounted for a `sharedRun` and shared `requires: ["fs"]` is `fs_operator_only`;
  daemons lacking `host-operator-only` (`ecpHostOperatorOnlyFeature`) are
  skipped for shared runs with `grant.fs` (`fs_daemon_outdated`).
  `credentialDenylist` (`fs-access.ts`: CLI config, context keys, policy, SSH,
  GPG, git, cloud and package-manager credentials, keyring files) is never
  mounted or reachable, symlinks included. A `node:fs` shim goes over the
  run-secret loopback bridge
  ([CLI README](../../../packages/cli/README.md#execution-context-host-folders)).
- **Concurrency:** `limits.maxConcurrent` (`executionContextDaemonConfig`
  `max_concurrent`, default 2, max 8) comes from `welcome` and every
  `grant.update`, applying live; lowering never drops runs. Each run gets its
  own workerd and temp dir; only granted folders (same `rw` folder is shared)
  and the package-graph LRU (32 entries, 60 s, keyed by requester, org,
  conversation and source; never for code importing saved packages) are shared.
- **Lost runs:** a committed run silent 30 s past its deadline is `lost`. A
  reconnecting daemon lists held and unacked runs in `hello` (`heldRuns`) and
  resends `run.result` until `run.result.ack`; Kody ends the rest `lost`,
  `run.cancel`s held runs it already ended, and applies `pendingResults`. A
  started run is never re-run; daemons without `heldRuns` keep the deadline
  timer.
- **`run-start-ack`:** Kody sends `run.commit` with `startAck: true`, waits for
  `run.ready`, then `run.start`. Uncommitted runs are discarded on drop; no
  `run.ready` by socket close or 5 s is `lost`, a late one gets `run.abort`, and
  a waiting caller moves the never-started run to the next target (else
  `execution_context_lost`). Anything that may have started is never moved.
  Queued runs (no waiting caller) commit without `startAck`.
- `run.result` `timing` (`queueMs`, `setupMs`, `packageGraphMs`,
  `packageGraphCached`, `executeMs`, `daemonMs`) plus Kody's `serverMs` and
  `transitMs` (`serverMs - daemonMs`) return as
  `structuredContent.ranOn.timing`.
- Context runs record `metadata.executionContext` (`runList` filter
  `execution_context_id`) and do not count toward hosted execute quota.
