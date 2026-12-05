---
id: execution_contexts
title: Execution contexts
summary:
  Run execute and automations on your own laptop or build server instead of Kody
  cloud. Credentials stay in Kody cloud; the machine adds host folders, LAN, and
  (after a local opt-in) shell commands via kody.command.run /
  kody.command.start, from execute or saved packages, with the
  execution_context:command grant. An experiment you turn on at
  /account/experiments.
category: platform
audience: agents
---

# Execution contexts

An execution context is a machine you run code on: your laptop, a home server,
or a build box. Run `kody connect` there and `execute`, jobs, webhooks, and
other automations can run on that machine instead of Kody cloud. Include Kody
cloud last in your chain to use it as a fallback.

Use one when code needs something only a machine has: a folder on disk, a device
on your local network, or a tool installed there.

> [!WATCH] https://www.youtube.com/watch?v=i5qCOaIiYc8 Watch: Where Kody code
> runs: the cloud, your laptop, or your own machine

> [!NOTE] Execution contexts are an experiment, off until you turn them on at
> [Experiments](https://kody.codes/account/experiments). An agent can turn them
> on for you with `experimentSet` (see How to turn it on below).

## What changes on a machine

A run on your machine has the same permissions and credentials as the same run
on Kody cloud: the same token scopes, credential picks, package capabilities,
org grants, Kody APIs, workflows, and nested `execute` (which follows your chain
just like any other `execute`). The context's runtime allowlist, if you set one,
narrows what runs on it may call. Three things are added, and only when you
allow them:

- **Host folders.** Folders you allow with `kody context policy allow` (and that
  the context's server grant includes) are mounted for the run.
- **Local network.** With the server grant's egress set to `public-and-lan`
  (`kody context grant lan on`), the run can reach devices on your network.
- **Host commands.** After you turn them on at the machine, runs with the
  command grant can run shell commands there (see
  [Run commands on the machine](#run-commands-on-the-machine)).

Code runs the same way too. Execute code is a TypeScript module everywhere: Kody
cloud, a context, and `execute --local` apply the same TypeScript transform, so
annotations, `enum`, `satisfies`, and top-level `await` work on all three. A
daemon older than this support is skipped for TypeScript code (reason
`typescript_daemon_outdated`, which says to run `kody daemon update`), so the
run falls through the chain instead of failing with a syntax error.

Saved package code gets the same runtime services on a context as in Kody cloud:
`packageStorage()`, `readOnlyPackageStorage()`, `packageSecrets`, and
`credential` resolve on every call of the run, including after awaits and
fetches. A daemon older than this support is skipped for code that loads saved
packages (reason `package_runtime_daemon_outdated`, which says to run
`kody daemon update`).

Credentials stay in Kody cloud and never reach the machine. When code on your
machine calls a service with a credential, that request leaves from Kody cloud,
which adds the credential on the way out. The machine sees the response, not the
credential.

### Storage on a machine

A context has no scratch storage. Ad hoc `execute` there has no
`packageStorage()`, the same as on Kody cloud: the call throws. A published
package you import (`import x from 'kody:@scope/package/export'`) uses its real
hosted bucket, the one its cloud runs read and write. Each storage call (`get`,
`set`, `list`, `sql`, and the rest) is a separate network round trip from the
machine to Kody cloud, so a loop of small calls is much slower than the same
loop on Kody cloud; batch work into fewer `sql` calls. A test that runs an
imported package on a context touches that package's real data. For scratch
storage, run the package's own code from its checkout under `kody dev` or
`execute --target mock` (see
[Local testing with `kody dev`](./package-apps.md#local-testing-with-kody-dev)).

## Set up a machine

1. Turn the experiment on ([How to turn it on](#how-to-turn-it-on)).
2. Install the CLI and sign in on the machine:

   ```sh
   npm install -g @kodycodes/cli
   kody login
   ```

   From the **Kody desktop app**, while you are already signed in there, machine
   setup can approve that login in a sandboxed app window (**Continue to
   approve**). Closing the window cancels. Otherwise the CLI opens the system
   browser, or use `kody login --device` / `--no-browser` on a remote machine.

3. Register the machine, give it a name, and install the daemon as a background
   service so it keeps running after reboots and crashes:

   ```sh
   kody connect --name my-laptop
   ```

   `kody connect` is `kody context register` plus `kody daemon install`. Pass
   `--no-install` to skip the service and run `kody daemon` in a terminal
   instead, or `--yes` to accept the defaults without prompts.

4. Optional: allow folders runs may use (read-only unless you pass `rw`). A
   folder needs both layers, so run both commands:

   ```sh
   kody context policy allow ~/projects --mode rw
   kody context grant allow ~/projects --mode rw
   ```

   - **Local policy** (`kody context policy`) lives on this machine, and only
     the machine owner changes it. It is the ceiling for what any run here may
     touch.
   - **Server grant** (`kody context grant`, or `executionContextUpdate`
     `grant.fs` / `grant.egress`) lives in Kody, and anyone with Contribute or
     Manage on the context can change it. It says what runs on this context may
     ask for.

   A run gets only what both allow; the narrower mode wins. `policy allow` never
   changes the server grant. `kody context list`, `kody context policy show`,
   and `kody context grant show` point out a folder that only one layer allows,
   with the command that fixes it. The local network has only the server layer
   (`kody context grant lan on|off`).

   On Windows use native paths, for example
   `kody context policy allow C:\Users\you\projects --mode rw`. Runs see the
   same paths (`C:\...` or `C:/...`, and UNC shares like `\\server\share`);
   matching ignores case.

5. Add it to your chain so runs go there first:

   ```sh
   kody chain add my-laptop
   ```

The machine shows up under **Execution contexts** in your workspace
(`/@<you>/-/execution-contexts`), where you can see its status, its runs, and
the chain.

## Keep it running: the background service

`kody daemon install` (run by `kody connect`) installs a per-user service for
the context, so the daemon starts at login or boot and restarts after a crash:

- **Linux:** a `systemd --user` unit. To keep it running while you are logged
  out, and to start it at boot before you log in, enable linger once:
  `sudo loginctl enable-linger "$(id -un)"`. Kody prints that command instead of
  running it.
- **macOS:** a per-user LaunchAgent, so it runs while you are logged in.
- **Windows:** a per-user Task Scheduler task (`\Kody\kody-daemon-<ecid>`) that
  starts at your logon. No administrator rights, no Windows Service. It runs
  hidden and restarts the daemon after a crash. Windows on Arm runs the x64
  runtime under emulation.

Running `kody daemon install` again (as `kody update` does) repairs the service:
it starts a stopped one, restarts one on an older version or with a changed
service file, and leaves a running, current one alone. It exits 0 once the
service runs this CLI's version.

| Command                                        | What it does                                           |
| ---------------------------------------------- | ------------------------------------------------------ |
| `kody daemon status` (`--json`)                | Names each problem with the command that fixes it      |
| `kody daemon health` (`--max-age <s>`)         | Exits 0 only while connected: a container health check |
| `kody daemon logs` (`--lines <n>`, `--follow`) | Shows the daemon log                                   |
| `kody daemon restart`                          | Restarts after runs in flight finish                   |
| `kody daemon start` / `stop`                   | Starts or stops the service (or the running daemon)    |
| `kody daemon pause` / `resume` (`--context`)   | Server-side pause: chains skip it, from anywhere       |
| `kody daemon update` (`--context`)             | Updates now (same as `kody update` on this machine)    |
| `kody daemon config [show\|set ...]`           | Concurrency cap and auto-update, from anywhere         |
| `kody daemon install`                          | Installs the service, or repairs it                    |
| `kody daemon uninstall` (`--unregister`)       | Removes the service and offers to revoke the context   |
| `kody daemon auto-update on\|off\|status`      | Auto-update switch for every daemon on this machine    |
| `kody update`                                  | Installs the latest CLI and moves services onto it     |

Install the CLI globally (`npm install -g @kodycodes/cli`). The service refuses
to run from `npx`, `pnpm dlx`, or `bunx`, because those copies are deleted.

The service never runs as root and holds no API token or passphrase: it signs in
with the machine key. A background service cannot answer a passphrase prompt, so
when the key needs one, or Linux has no unlocked keyring, install offers a file
key instead: a random key stored next to the encrypted machine key, readable
only by you. On Windows the OS keyring is Windows Credential Manager, which a
logon task can use, so the keyring stays the default; the file key fallback is
protected by your user profile's folder permissions (Windows ignores POSIX
modes).

`--key-storage file` works on every OS, macOS included, for `kody connect` and
`kody daemon install`. The default stays the OS keyring.

On macOS the keyring is the login Keychain, and the first read can open a
Keychain approval dialog (choose **Always Allow** so it does not ask again). If
it takes more than a moment, the CLI prints
`Waiting for macOS Keychain approval for kody.codes (...)`: look for the dialog,
which can open behind other windows. After 2 minutes with no answer
(`KODY_KEYCHAIN_TIMEOUT_MS` changes this) it stops waiting and exits with the
fixes: approve the dialog and retry, move the key to a file with
`kody daemon install --key-storage file`, or register again with
`kody connect --name <name> --key-storage file`. Stopping the daemon (Ctrl-C or
SIGTERM) while the dialog is open also stops the Keychain request.

Daemons auto-update by default: on start and about every 4 hours each daemon
(service, terminal, or desktop app) checks npm, installs the verified newer
`@kodycodes/cli` into a Kody-managed folder, waits for runs in flight and
background host commands to finish, and relaunches onto it. It never downgrades,
keeps the old version when an update fails, and logs each step.
`kody daemon auto-update off` (or **This machine** in the desktop app) turns it
off on that machine. A daemon started from a source or branch build never
updates or hands off, so it keeps running the code you built; see
[execution contexts](../use/execution-contexts.md#auto-update).

The context page shows the daemon's CLI version, whether auto-update is on,
flags it when a newer `@kodycodes/cli` is out (run `kody update` on the
machine), and says whether it runs as a background service or in a terminal.
While the daemon is online its operator also sees its problems with the fix for
each, such as a failed auto-update or a service program a Node.js upgrade
removed.

The service starts `node` by a path that survives Node.js upgrades when there is
one (Homebrew's `opt` link, fnm's default alias, mise's major folder), and an
update after an upgrade that removed the daemon's own `node` repairs the service
file instead of failing; see
[Node.js upgrades](../use/execution-contexts.md#nodejs-upgrades).

One runner per machine: the service, a terminal `kody daemon`, and the desktop
app share one lock per context, so a second daemon refuses (a service waits)
instead of replacing the first in a loop. The desktop app adopts an existing
service and registration instead of starting or registering a second one; see
[one runner per machine](../use/execution-contexts.md#one-runner-per-machine).

### Stop, pause, and remote control

`kody daemon stop` stops the service on this machine until `kody daemon start`
or the next login or boot. It does not unregister: the context shows offline and
chains skip it. systemd (`RestartPreventExitStatus`), launchd
(`SuccessfulExit=false`) and the Windows task's launcher do not restart a daemon
that exits after a stop. `kody daemon status` then says
`stopped (kody daemon stop, <time>)` and exits 0; a service that crashed or
failed to start says `not running (crashed or failed to start)` and exits 1.

`kody daemon pause` is a server-side pause in Kody. It works from any machine
and while the context's machine is offline, and it survives reboots. While
paused, chains skip the context (`was paused`, never queued), queued runs fail,
and host commands are refused. The daemon stays connected, so status, update and
resume keep working. `kody daemon resume` (or **Resume** on the context page)
turns routing back on. Pass `--reason` to show why, and `--cancel-runs` to also
cancel runs in flight. The context's operator and people with Manage on it can
pause and resume it; org owners can pause (not resume) any context attached to
their org, as a kill switch.

With `--remote`, or with `--context` naming a context that is not on this
machine, `status`, `restart`, `update` and `logs` go through Kody to the
connected daemon over its signed connection. They fail at once with
`context_offline` when the daemon is not connected; a stopped daemon cannot be
started remotely. Restart needs a background service (or the desktop app) to
bring the daemon back, so a terminal daemon refuses it (`not_service_managed`).
Remote logs are for the operator only, at most 500 lines. The same operations
are capabilities (`executionContextPause`, `executionContextResume`,
`executionContextDaemonStatus`, `executionContextDaemonRestart`,
`executionContextDaemonUpdate`, `executionContextDaemonConfig`,
`executionContextDaemonLogs`) and Open API routes under
`/v1/execution-contexts/{id}/pause`, `/resume` and `/daemon`. The context page's
**Daemon** card and **This machine** in the desktop app use them too.

### Service environment: proxies and custom CAs

The service file only carries what kody needs (`PATH`, the service marker and
`XDG_CONFIG_HOME`). To give the daemon more variables, set them with kody so
every manager (launchd, systemd, Task Scheduler) gets them and reinstalls and
upgrades keep them:

```sh
kody daemon env set NODE_OPTIONS=--use-system-ca
kody daemon env list
kody daemon env unset NODE_OPTIONS
kody daemon install --env NODE_EXTRA_CA_CERTS=/path/to/corp-ca.pem   # repeatable
```

They are stored in the CLI config (`execution-context-policy.json`), so every
service kody writes on this machine gets them. `env set` and `env unset` also
rewrite the installed service file and restart its daemon (pick one with
`--context` when the machine has several). kody owns `PATH`,
`KODY_DAEMON_SERVICE` and `XDG_CONFIG_HOME`, so they cannot be set. The values
are written to the service file in plain text: do not put secrets there. Keep
API keys and tokens in [Kody credentials](./credentials.md) instead.

`kody daemon status` ignores these variables when it checks whether the service
file is outdated. A variable added to the service file by hand is kept on every
reinstall (never stripped) and `status` and `install` warn about it; move it to
`kody daemon env set` so kody manages it.

Behind a TLS-intercepting proxy, or a server with a private CA, HTTPS fetches
from a run fail certificate checks. The run gets an error that names the problem
(for example `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, `SELF_SIGNED_CERT_IN_CHAIN` or
`CERT_HAS_EXPIRED`) and the fix, never the certificate itself. If the proxy's CA
is in the OS trust store (Keychain on macOS, the Windows certificate store, or
`/etc/ssl` on Linux), run `kody daemon env set NODE_OPTIONS=--use-system-ca`
(Node 22.15+). Otherwise point `NODE_EXTRA_CA_CERTS` at a PEM file with the CA.
The daemon trusts the same CAs as Node for both its own Kody connection and the
fetches runs make. For `kody execute --local`, set the same variable in your
shell. An expired or wrong-host certificate has to be fixed on the server or
proxy.

Revoking a context stops its daemon for good: it does not reconnect, and the
service disables itself instead of restarting. Remove the leftover service with
`kody daemon uninstall`.

## Worker compute on a machine

A run on an execution context does not use your Worker compute allowance: the
code runs in workerd on your machine, not in a Kody cloud Dynamic Worker. When a
run falls back to Kody cloud, it counts like any other cloud run (one unit the
first time that worker runs on a UTC day). Nested `execute` follows your chain
too, so it only counts on Kody cloud when it falls back or pins `"cloud"`.

## The chain and cloud fallback

Your chain is the ordered list of places Kody tries for your runs: up to eight
contexts, with Kody cloud last if included. Kody walks the chain and uses the
first entry that can take the run. It skips an entry when it is offline, busy,
you lost access to it, or it lacks what the run `requires`.

Unset automations (jobs, webhooks, subscriptions, and workflow steps with no
`execution` setting) follow the acting person's chain too. If every machine in
the chain is offline or busy, an unset automation runs on Kody cloud right away,
even when the person's stored chain is strict. An explicit `execution` setting
(a named `context`, an explicit `chain` without `"cloud"`, or `requires`) keeps
strict behavior, including `whenOffline`.

A machine counts as offline as soon as its heartbeat goes quiet: the daemon
pings every 30 seconds, and a context whose last ping is older than 45 seconds
is skipped. A machine that goes to sleep between pings can still be offered one
run; when it does not accept within 10 seconds that run moves on, and the
context reads as offline until its next ping, so later runs skip it at once.
After the machine wakes, the daemon pings again before deciding its connection
is dead, so a short sleep does not force a reconnect.

A run can also pick where it goes:

- `context: "my-laptop"` runs there and does not fall back. Add
  `fallback: "chain"` to fall back to your chain instead of failing.
- `chain: ["my-laptop", "build-box", "cloud"]` uses that order for this run. A
  [strict chain](../../packages/worker/src/execution-contexts/routing.node.test.ts)
  leaves out `"cloud"` and fails rather than falling back to Kody cloud.
- `requires: ["fs"]` or `requires: ["lan"]` skips Kody cloud and any context
  without host folders or LAN.

## Busy machines

Kody decides how many runs a machine takes at once:
`kody daemon config set max-concurrent <n>` or `executionContextDaemonConfig`
with `max_concurrent`, from 1 to 8 (default 2). Changing it needs Manage on the
context
([test](../../packages/worker/src/execution-contexts/commands.node.test.ts)). A
running daemon applies a change live, with no restart, and runs in flight keep
running.

When every slot is taken, the machine is busy, and busy works like offline: the
run moves to the next chain entry or Kody cloud. A run that named one `context`
without `fallback: "chain"` fails instead, with an error that says to retry when
a run finishes or pass `fallback: "chain"`.

## Time limits on a machine

A run on an execution context gets the same time budget as the same surface on
Kody cloud, on your own machine or one shared from another org: 90 s for
`execute`, package export calls, and synchronous webhooks; 5 minutes for jobs,
async webhooks, subscriptions, and package workflow steps. A grant `timeoutMs`
you set (up to 15 minutes) replaces that budget for those runs on that machine;
the 90 s grant default does not. Context publish builds use the
[publish-build timeout](../../packages/worker/src/execution-contexts/routing.ts)
instead. `executionContextGet` reports whether an override is active in
`grantSummary.timeoutMsExplicit`. Set an override with
`executionContextUpdate({ id, grant: { limits: { timeoutMs } } })`. Omit
`timeoutMs` to leave the override unchanged, or pass `null` to clear it and
follow the surface budget.

A run that hits its budget is cancelled with `deadline`, and the error names the
budget (and calls out `grant.limits.timeoutMs` when an explicit grant override
differs from the surface's Kody cloud budget). When the machine reported hop
timing it also names how many `kody.*` calls ran and how long they took: each
call from a machine is an HTTPS round trip to Kody cloud, so the fix is usually
fewer or batched calls.

- **`execute`** waits for the result as long as its transport allows (about 45 s
  over MCP, about 105 s for the CLI's `kody execute --context`), then returns
  `inProgress: true` with the `runId`. The run keeps going on the machine.
- **Jobs, webhooks, subscriptions and workflow steps** wait up to 5 minutes for
  the run on the machine. A longer run is handed off: the automation's result
  reads `status: "running_on_execution_context"` with the context run's `runId`.
- **`runGet`** shows the run as `running` until it ends or its deadline passes.
  Kody reconciles it to `platform_interrupted` (outcome unknown) only a few
  minutes after that deadline, and only if the machine never reported an end. At
  the deadline itself the run is stopped and ends with "The run was cancelled
  (deadline).".

## Where a run ran: `ranOn`

Every routed `execute` result carries `ranOn` (in MCP `structuredContent`, CLI
`--json` output, and run records):

```json
{
	"kind": "context",
	"id": "ec_…",
	"name": "my-laptop",
	"attempts": [{ "target": "ec_…", "name": "build-box", "outcome": "busy" }],
	"fellBackToCloud": false,
	"workerUnits": 0
}
```

`workerUnits` is how many Worker compute units this call charged, and the text
line says it too: `Ran on my-laptop (your machine), 0 worker units.`

`attempts` lists every entry Kody skipped and why (`offline`, `busy`, …).
`fellBackToCloud: true` means no context could take the run and it ran on Kody
cloud. Automation runs record the same `ranOn` on their run records.

## Cancel a run

Stop a run on a machine before it finishes:

- CLI: `kody context cancel-run <name|ec id> <run id>`
- MCP / capabilities: `executionContextRunCancel({ id, run_id })`
- Open API: `POST /v1/execution-contexts/{id}/runs/{run_id}/cancel`
- Website: **Cancel** next to an in-progress run in the context's **Runs**
  table.

A running run is stopped on the machine; a queued run is dropped before it runs.
In `executionContextRunList` it ends `cancelled` with
`cancelReason: "user_cancelled"`, next to the other reasons such as `deadline`
(the time limit) or `revoked`. Its run record (`runGet`) ends with status
`error` and the message "The run was cancelled (user_cancelled).". You can
cancel your own runs; people who manage the context can cancel anyone's run on
it. Cancelling a run that already ended returns `cancelled: false` with its
state, so retrying is safe.

Once execute has handed back an in-progress run id, closing the CLI or MCP
client does not cancel it: the run keeps going and its result stays readable
with `runGet`. Cancel it explicitly instead. (Disconnecting while execute is
still waiting for the result, before it returns, can still cancel the run.) Runs
on Kody cloud cannot be cancelled this way.

## Run commands on the machine

With host commands on, code in a run on the machine calls `kody.command.*` from
`kody:runtime`. Commands run as the user running the daemon, in a real shell
(`$SHELL -c`, else `/bin/sh -c`), with that user's `PATH` and tools. On Windows
the shell is PowerShell (`pwsh`, else `powershell.exe`, UTF-8 output); pass
`shell: 'cmd'` for `cmd.exe`. `file` resolves through `PATH`/`PATHEXT`, so
`{ file: 'npm', args: ['test'] }` runs `npm.cmd`, and every kill ends the whole
process tree.

```ts
import { kody } from 'kody:runtime'

const result = await kody.command.run({
	command: 'git status --short && npm test',
	cwd: '/Users/me/code/app', // absolute, must exist
	env: { CI: '1' }, // added to the daemon's environment
	timeoutMs: 120_000, // default 60 s, max 15 min
})
// { commandId, exitCode, signal, timedOut, stdout, stderr,
//   stdoutTruncated, stderrTruncated, durationMs }
```

- `command` is shell text. To skip the shell, pass `file` and `args` instead
  (`{ file: 'git', args: ['clone', url] }`).
- `stdin` (string, up to 5 MB) is written to the command, then closed.
- Output keeps the last `maxOutputBytes` of each stream (default 256 KB, max 4
  MB); `stdoutTruncated` says when earlier bytes were dropped.
- A non-zero exit is a result, not an error. Errors are for denials and bad
  input.

Builds outlive a run's timeout, so start them in the background and poll:

```ts
const job = await kody.command.start({
	command: 'npm ci && npm run build',
	cwd: '/Users/me/code/app',
})
// later, in this or another run on the same machine:
const page = await kody.command.output({
	commandId: job.commandId,
	stdoutOffset: 0, // pass back the returned offsets to read the next chunk
	stderrOffset: 0,
})
// { state, exitCode, stdout, stderr, stdoutOffset, stderrOffset, done, ... }
await kody.command.status({ commandId: job.commandId })
await kody.command.kill({ commandId: job.commandId }) // SIGTERM, then SIGKILL
await kody.command.list() // your background commands on this machine
```

Background commands run for up to `timeoutMs` (default 2 hours, max 24 hours),
keep the last 4 MB of each stream, and live in the daemon, so they keep running
after the run that started them ends. Up to 16 run at once. Only the person who
started one can read or kill it. Restarting the daemon or turning commands off
stops them.

When a command cannot run, the error names what is missing:

| Code                                         | Meaning                                                                                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `execution_context_commands_off`             | The machine has not turned host commands on                                                  |
| `execution_context_command_not_granted`      | You lack `execution_context:command` on this context, or the run's token scopes leave it out |
| `execution_context_command_requires_context` | The run is in Kody cloud (including fallback) or a `--local` run                             |

Busy and offline machines fall back the same way as other runs. A run that fell
back to Kody cloud gets `execution_context_command_requires_context` from
`kody.command.*`, so pin `context` without `fallback` when the code needs
commands. Scheduled, triggered, and app-visit runs routed to the machine use
commands the same way as `execute`.

Saved packages can call `kody.command.*` too: package code (including an
imported community package) running on the machine gets the same host commands
under the same machine opt-in, command grant, and denials as code in `execute`.

Turn host commands on with `kody context commands on` or **Machine › Allow
commands** in the Kody desktop app. Only the machine can turn them on; turn them
off from the machine, the website, or `executionContextUpdate` with
`{ "grant": { "commands": { "enabled": false } } }`. Every command start and
finish is in `executionContextAuditList` (`command_started`, `command_finished`)
with the command, folder, exit code, and caller. Environment values are never
recorded. See [Host commands](../use/execution-contexts.md#host-commands) for
the security trade-off in plain words.

On macOS, commands that control other apps (Messages via `osascript`) need
Automation permission, and Contacts, Reminders and Calendars (EventKit) each get
their own prompt. macOS asks for the process responsible for the daemon, also
for programs a named command starts, and lists it under that name in System
Settings › Privacy & Security: **Kody** when the desktop app runs the runner,
**node** for a CLI service (even when the desktop app adopts it), and the
terminal app for `kody daemon` in a terminal. Contacts needs desktop 0.1.5 or
later; the desktop app has no Reminders or Calendars entitlement, so use a CLI
service for EventKit. See
[macOS app control](../use/execution-contexts.md#macos-app-control).

### Define a named command

A named command lets runs on the machine start one program with checked
arguments, with the shell (`kody context commands`) off. Define it on the
machine with `kody context capability add command <file.json>` (the same name
replaces it; `kody context capability list` shows what is defined):

```json
{
	"name": "kdocker",
	"description": "Docker compose for the media box",
	"exec": ["docker", "compose", "-f", "/srv/media/compose.yaml"],
	"args": [["ps"], ["restart", { "pattern": "[a-z0-9-]+" }]],
	"timeoutMs": 120000
}
```

A run calls
`kody.command.run({ capability: 'kdocker', args: ['restart', 'plex'] })`, and
the machine runs `docker compose -f /srv/media/compose.yaml restart plex` with
no shell (on Windows, a `.cmd` or `.bat` program runs through `cmd.exe`).

- `exec`: the program (a name on `PATH` or an absolute path) and its fixed
  leading arguments. The call's arguments come after them.
- `args`: the allowed shapes. A call must match one exactly: the same number of
  arguments, each equal to the word or matching `{ "pattern": "..." }`.
- A pattern is a JavaScript regular expression (`u` flag, 1 to 200 characters)
  that must match the whole argument: it is checked as `^(?:pattern)$`, so
  `[a-z0-9-]+` refuses `plex; rm -rf ~`.
- `[[]]` allows only a call with no arguments; add `[]` beside other shapes to
  allow both.
- Optional: `cwd` (absolute, default your home folder), `background: true` (also
  allows `kody.command.start`), `timeoutMs` (the ceiling a call can ask for,
  1000 to 3600000, default 120000; `kody.command.run` still stops at 15
  minutes), and `description`.

A named command does not use the `execution_context:command` grant. The operator
can use it, anyone else needs it shared with
`executionContextMachineAccessGrant` (`machine_capability:use`), and a token
needs the `machine_capability:use` scope. A saved package declares it in
`kody.machine`; see [Host commands](../use/execution-contexts.md#host-commands)
for every rule.

## Sharing a context

You can share a context with people or teams in your org. Their runs use the
grant you set (egress, limits), but never your host folders or host commands:
those are only for your own runs, because they act as your machine. Someone you
share with can use the context only after they opt in to it: the "Opt into
<name>?" dialog on the context's page, `executionContextOptIn`
(`executionContextOptOut` to leave), or
`POST /v1/execution-contexts/{id}/opt-in` (from the CLI,
`kody api executionContextOptIn`). Until then the context is skipped for their
runs (`not_opted_in`) and the run moves down their chain; a run that names the
context without `fallback: "chain"` fails instead.

Opting in is their consent, and the opt-in notice says so: while their run is
active, the operator's machine can make Kody API calls as them (within the Kody
API access its grant allows), use their credentials (GitHub, email and any
others they've connected) and read the responses, and change the results their
run returns. Their runs use their own credentials exactly as in Kody cloud, and
the credential values stay in Kody cloud and never reach the machine. Their runs
cannot start workflows there, and Kody APIs kept for Kody cloud refuse them
(`context_run_denied`). The context's runtime allowlist narrows their runs too.

Shares never include host commands or host folders. Granting `fs` paths still
only mounts them for the operator's own runs: shared runs get `fs_operator_only`
if they `requires: ["fs"]`, and the sharing UI labels those paths as
operator-only. A share with `commands: true` fails with
`commands_operator_only`, and legacy command shares stay listed but confer
nothing. If you leave the org, your context stops taking other people's runs
(`operator_left`).

Host folders never expose credential stores, even inside a folder you allow: the
Kody CLI config folder (your login and context keys), `~/.ssh`, `~/.gnupg`, git
credential files, cloud CLI logins (`~/.aws`, `~/.azure`, gcloud, `gh`,
`~/.kube`, Docker), package-manager tokens (`.npmrc`, `.pypirc`, Cargo), and OS
keyring files.

### Shared-box best practices

Kody records who the machine is logged in as (a person or one of their agent
profiles) and compares that login with the access of everyone the context is
shared with. Runs still use only the requester's own access for Kody API calls,
but anyone with host access on the machine acts with its login. When the login
can do something a grantee can't do personally, Kody shows a notice:

- the grantee sees their own on the context's page, in "what's waiting on me"
  (`context-elevation`), and once in the `notices` field of execute (runs on
  that context) and search results; only they can dismiss it
  (`executionContextNoticeDismiss`, signed in as themselves), and it comes back
  when the machine gains access they lack or its login changes;
- the operator and Manage holders see every grantee in the access review, and
  the share form warns before saving (`executionContextSharePreview`);
- the operator sees misconfigurations, which can't be dismissed
  (`context-misconfigured`): `operator_left`, `login_stale`, `profile_inactive`,
  `team_deleted`, `personal_login_on_team_context`, and
  `profile_not_assigned_to_team`.

The daemon tells Kody which login it runs as when it starts and every 6 hours,
so restart it (`kody daemon restart`, or let auto-update do it) after
`kody login` switches the machine to another login. Set the team a machine is
for with `executionContextUpdate({ team_slug })`, and the team an agent profile
is for with `profileUpdate({ team_slug })`; neither grants anything.

We recommend logging the machine in with an agent profile assigned to the team
you share it with, and giving that team the same permissions as the profile.
Nothing requires it: personal logins and shares outside the team keep working.

## Automations

Jobs, webhooks, subscriptions, and package workflow steps can choose where they
run with an `execution` setting of the same shape: `context` (with optional
`fallback: "chain"`) or their own `chain`, plus `requires`. Set it in the
package manifest (`kody.jobs.<name>.execution`, `kody.webhooks[].execution`,
`kody.subscriptions.<topic>.execution`) or override it with
`automationExecutionSet` or in the UI. An override wins over the manifest; a
bare `{ context: "cloud" }` pins an automation to Kody cloud. A job's `entry` or
a subscription's `handler` can run on a context without being listed under
`exports`. Webhooks name a package export.

If no target can take an explicitly routed run, it fails by default. With
`whenOffline: "queue"`, Kody can queue the run on an offline or busy machine,
even when it is the only target. A reachable later target, including Kody cloud,
takes the run instead. The queue waits for up to `queueMinutes` (default 60, max
1440). Before a queued run starts, Kody checks access, the grant, and the flag
again.

## How to turn it on

Pick one:

- **Experiments page.** Go to
  [kody.codes/account/experiments](https://kody.codes/account/experiments) and
  turn on **Execution contexts**. The **Execution contexts** link in your
  workspace navigation, marked _Experiment_, leads to the same switch.
- **Ask your agent.** Over Kody MCP, `experimentList` shows every experiment and
  whether it is on; `experimentSet` with
  `{ "experiment": "execution-contexts", "enabled": true }` turns it on for you.
- **CLI.** When it is off, `kody context`, `kody chain`, and `kody daemon` print
  the link above and stop.

Turn it off the same way. It is only for your account.

## Related

The context operator can turn **Hop recording** on or off in the Daemon card.
Sharing Manage access does not grant that switch
([daemon config authorization test](../../packages/worker/src/execution-contexts/mutation-scopes.node.test.ts)).
Recording expires 24 hours after activation; turning it on while active keeps
the existing expiry. See
[recording and reading hop timings](../contributing/execution-context-performance.md#read-the-run-record).

- [Execute field reference](../use/execute.md) for `context`, `chain`,
  `fallback`, and `requires`
- [Execution contexts field reference](../use/execution-contexts.md)
- [Local CLI execute](./local-execute.md), which runs code on your machine for
  one call without a daemon

## Try publishing from a context

Publishing from a context is part of the Execution contexts experiment. The one
switch at
[kody.codes/account/experiments](https://kody.codes/account/experiments) turns
on both execution contexts and publishing from them; turning it off turns both
off.

1. Turn on **Execution contexts** at
   [Experiments](https://kody.codes/account/experiments).
2. Run `kody connect` on the machine that should build your packages.
3. Publish on it: `kody package publish @you/pkg --context my-box`. Use
   `--context cloud` to build on Kody cloud instead. A named context never falls
   back.
4. Optional: bind a package to one machine in `package.json`:

   ```json
   { "kody": { "publish": { "execution": { "context": "my-box" } } } }
   ```

   A bound publish that names no context builds only there. When that machine is
   offline, busy, or its build fails, the publish fails with an error that says
   how to pass `--context` or change the binding. It never falls back to your
   chain or Kody cloud.

With no `--context` and no binding, a publish follows your chain like `execute`:
the contexts you operate, in order, then Kody cloud unless your chain is strict.
`kody package publish @you/pkg --build local` builds on the machine you run the
CLI on instead, after pushing HEAD. With the experiment off, every publish
builds on Kody cloud. More detail:
[publish large packages](./publish-large-packages.md).

## Publish builds

With `publish-offload` enabled, `kody package publish <package> --build context`
uses an execution context to bundle the pushed commit. Kody verifies the upload
and handles publication.

See [Where a publish builds](./publish-large-packages.md#where-a-publish-builds)
for context selection and cloud fallback, and
[What the daemon receives](./publish-large-packages.md#what-the-daemon-receives)
for the clone token and upload ticket. A scoped credential needs
`execution_context:execute` to route a run to a context.
[Routing scope check](../../packages/worker/src/execution-contexts/routing.ts).
