---
id: execution_contexts
title: Execution contexts
summary:
  Run execute, jobs, webhooks, or package builds on your laptop or server. Set
  up a machine, choose cloud fallback, check execute time limits, and share a
  runner or grant access to named host commands.

category: platform
audience: agents
---

# Execution contexts

Run `kody connect` on a laptop or server to run code there instead of in Kody
cloud. Use a machine when work needs local files, LAN access, or tools installed
on that host. [Enable the experiment](#how-to-turn-it-on), then
[add the machine](#set-up-a-machine) and
[choose fallback](#the-chain-and-cloud-fallback).

## What changes on a machine

The same token scopes, package grants, credentials, and Kody APIs apply. A
context runtime allowlist can narrow the capabilities available. A context adds
host folders, LAN, or [commands](#run-commands-on-the-machine) when allowed.

Cloud, contexts, and local CLI accept TypeScript modules. Update the daemon
(`kody daemon update`) if the chain reports `typescript_daemon_outdated` or
`package_runtime_daemon_outdated`. Published packages use their live runtime
services, including storage and credential handles, on the context.

Credential-bearing requests leave through Kody cloud. See the
[execution context protocol](../contributing/architecture/execution-contexts.md)
for what stays in the cloud and what the machine can do with a run.

For app notifications from a saved-package automation, see
[Realtime from package runs](./package-apps.md#realtime-from-package-runs).

### Storage on a machine

Ad hoc code has no `packageStorage()`. An imported published package uses its
real hosted storage, including writes. Every call crosses the network; batch
operations with `sql`. For scratch storage, use `kody dev` or
`execute --target mock` from the
[checkout](./package-apps.md#local-testing-with-kody-dev).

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

On macOS, `kody daemon status` distinguishes a disabled service from one
installed but not loaded in launchd. For an unloaded service, use
`kody daemon restart` or `kody daemon install`. If the GUI session is
unreachable (for example, over SSH with nobody logged in at the Mac), run
`kody daemon install` from a logged-in Mac session.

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

The context page shows the CLI version and update status. See
[Auto-update](../use/execution-contexts.md#auto-update) for timing and rollback,
and
[One runner per machine](../use/execution-contexts.md#one-runner-per-machine)
for desktop/service interaction.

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
fetches runs make. For local CLI runs, set the same variable in your shell. An
expired or wrong-host certificate has to be fixed on the server or proxy.

Revoking a context stops its daemon for good: it does not reconnect, and the
service disables itself instead of restarting. Remove the leftover service with
`kody daemon uninstall`.

<a id="worker-compute-on-a-machine"></a>

## Unique worker-days on a machine

A run on your machine uses no hosted CPU time or unique worker-days. When a run
falls back to Kody cloud, its CPU time counts and the worker counts once per UTC
day. See [Credits and usage](./credits-and-usage.md). Nested `execute` follows
your chain too, so it only counts on Kody cloud when it falls back or pins
`"cloud"`.

## The chain and cloud fallback

Kody tries up to eight contexts in order, with cloud last if included. It skips
a machine that is offline, busy, inaccessible, or missing a requirement.

| Run field                                    | Routing                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `context: "my-laptop"`                       | Pin one machine; add `fallback: "chain"` to allow fallback                                                                      |
| `chain: ["my-laptop", "build-box", "cloud"]` | Use that order for this run; [omit cloud for strict routing](../../packages/worker/src/execution-contexts/routing.node.test.ts) |
| `requires: ["fs"]` or `["lan"]`              | Skip cloud and machines without that access                                                                                     |

Jobs, webhooks, subscriptions, and workflow steps without `execution` follow the
acting person's chain but use cloud if every machine is offline or busy, even
with a strict stored chain. Explicit routing keeps its own fallback and
`whenOffline` rules.

Heartbeats arrive every 30 seconds. Kody skips a machine after 45 seconds
without one or after 10 seconds without accepting an offer. A waking daemon
pings before deciding its connection has dropped.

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

Hosted execute returns `inProgress` after about 45 s, before the run times out.
Its default sandbox time budget is 90 s, but cloud work can end sooner after
that response. See
[how to follow a hosted run](../use/execute.md#recovering-from-mcp-client-timeouts).

A context uses the same
[sandbox budget as Kody cloud](../use/execute.md#time-limits) for each surface,
including 5 minutes for subscription deliveries. This applies to own and shared
machines. An explicit grant override can raise the limit to 15 minutes; the
displayed 90 s default does not override it. Publish builds use a
[separate timeout](../../packages/worker/src/execution-contexts/routing.ts).

Set `executionContextUpdate({ id, grant: { limits: { timeoutMs } } })`. Omit
`timeoutMs` to leave it unchanged; use `null` to clear it. Check
`executionContextGet` at `grantSummary.timeoutMsExplicit`.

- **Execute:** MCP stops waiting after about 45 s; `kody execute --context`
  after about 105 s. Both return `inProgress: true` and `runId` while the
  machine keeps running.
- **Automations:** after 5 minutes, the automation result is
  `status: "running_on_execution_context"` with the context run's `runId`.
- **Deadline:** `runGet` reports the budget and cancellation reason `deadline`.
  When hop timing is available, batch slow network calls to Kody. If the machine
  never reports an end, Kody reconciles to `platform_interrupted` a few minutes
  after the deadline.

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

`workerUnits` is how many unique worker-days this call charged, and the text
line says it too: `Ran on my-laptop (your machine), 0 worker units.`

`attempts` lists every entry Kody skipped and why (`offline`, `busy`, …).
`fellBackToCloud: true` means no context could take the run and it ran on Kody
cloud. In `runGet` and `runList`, job, subscription, webhook, and workflow run
records show where they ran in `metadata.ranOn`.

A job, subscription, webhook, or workflow running on a machine can have both a
parent run record and a context child record. `runList` shows only the parent,
even when you filter by `package_id`, `surface`, or `execution_context_id`, so
one fire is counted once. Use the parent for job logs. To inspect a machine's
history, use `executionContextRunList`. If you already know the child run ID,
`runGet` still returns that record, with `parent_run_id` set and no `job_id`.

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

Enable [Host commands](../use/execution-contexts.md#host-commands) only if you
trust the code you run. The same grant applies to ad hoc, saved package, app,
and automation code. Pin a context without fallback if commands are required.

```ts
import { kody } from 'kody:runtime'

const result = await kody.command.run({
	file: 'git',
	args: ['status', '--short'],
	cwd: '/home/me/project',
	timeoutMs: 120_000,
})
```

Use `command` for shell text; use `file` and `args` to run a program. `stdin`
closes after at most 5 MB of input; `env` adds variables. `timeoutMs` defaults
to 60 s and caps at 15 min. Output keeps the last `maxOutputBytes` per stream
(256 KB default, 4 MB max) with truncation flags. A nonzero exit is a result,
not a tool error.

For longer work, `kody.command.start` returns a `commandId`. Use `output` with
returned stdout/stderr offsets, `status`, `kill` (TERM then KILL), or `list`.
Background commands survive the starting run, not a daemon restart or commands
being disabled. Up to 16 can run, each for 2 hours by default (24 hours max)
with 4 MB per output stream. Only the starter can read or kill one.

| Error                                        | Action                                     |
| -------------------------------------------- | ------------------------------------------ |
| `execution_context_commands_off`             | Enable commands on the machine             |
| `execution_context_command_not_granted`      | Check the context grant and token scope    |
| `execution_context_command_requires_context` | Route to a machine, not cloud or local CLI |
| `sandbox_unavailable`                        | Install bubblewrap, or `"sandbox": false`  |
| `sandbox_invalid`                            | Fix the named command's `sandbox` paths    |

For process permissions on macOS, see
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

### Sandbox a named command

With `build-providers` enabled for the operator, non-personal runs use the
[OS sandbox](../use/execution-contexts.md#the-sandbox-for-runs-that-are-not-your-personal-work):
its `cwd` and a temp folder writable, no network, no credentials. Widen it with
`sandbox` in the definition:

```json
{
	"name": "site-build",
	"exec": ["/bin/bash", "-c", "pnpm install --frozen-lockfile && pnpm build"],
	"args": [[]],
	"cwd": "/Users/me/builds/site",
	"sandbox": {
		"network": ["registry.npmjs.org"],
		"localhost": true,
		"write": ["~/builds/pnpm-store"],
		"env": { "PNPM_HOME": "~/builds/pnpm-store" }
	}
}
```

The sandbox protects the program and recognizes direct script arguments like
`node ./tools/build.js` and `sh ./build.sh`. Other arguments can be writable
files. It follows simple `env`, `nice`, `nohup`, `time` and `timeout` commands.
For `env`, use assignments, `-i` or `-u`. Other options such as `-S` and `-C`
are refused. Keep scripts loaded through other wrappers, inline code or custom
interpreters outside writable folders.

A
[nested read-only restriction](../../packages/cli/test/command-sandbox.test.ts)
still applies if its path is missing before launch. On Linux, the
[sandbox setup](../../packages/cli/src/execution-context/command-sandbox.ts)
refuses missing or symlinked protected paths inside writable folders and masks
host runtime directories: `/run` and any existing absolute `/var/run` or
`XDG_RUNTIME_DIR` targets outside it.

- `network`: `"none"` (default), `"all"`, or host names (`"*.example.com"` for
  subdomains, `"host:8443"` for a port other than 80 and 443). Host names go
  through a daemon proxy that
  [rejects resolutions containing non-public addresses](../../packages/cli/src/execution-context/sandbox-proxy.ts).
  Host names are macOS only; on Linux use `"none"` or `"all"`.
- `localhost`: allow local servers on macOS. Linux ignores this setting. With
  network off it uses a private loopback. With all network access it shares host
  loopback.
- `write`: more folders or files to write, absolute or `~/`. Never your home
  folder, anything above it, or a credential location.
- `read`: credential locations to read anyway (for example `~/.npmrc` for a
  private registry). Use this sparingly.
- `env`: fixed variables. Without one, package managers cache in the command's
  temp folder, which goes away after each run.
- `writeGit`: let it write `.git` in its folders (off by default). Linux refuses
  writable project folders unless a named command explicitly allows this. Use a
  disposable checkout there.
- `"sandbox": false` runs the command as you, unsandboxed, for every run. Use it
  only for a script you trust with your logins.

**Trusted step and untrusted step.** A build that pushes or publishes needs your
logins, and its install and build steps run code from the repository. Split the
script. Set `"sandbox": false` on the named command, keep git and
`kody package publish` in the script, and run the untrusted part with
`kody context sandbox exec`:

```bash
set -euo pipefail
cd ~/builds/site
git fetch origin main
git reset --hard origin/main
kody context sandbox exec --file ~/builds/site-sandbox.json -- \
  /bin/bash -c 'pnpm install --frozen-lockfile && pnpm build'
git add -A dist && git commit -m "Build" && git push
```

`--file` takes the same object as `sandbox` above, and `--name <command>`
borrows a named command's declaration. macOS cannot start a sandbox inside
another one (`sandbox_apply: Operation not permitted`), so a command that
sandboxes its own steps, with this or with `sandbox-exec`, needs
`"sandbox": false`. Inside a Kody sandbox, `kody context sandbox exec` runs the
program under the sandbox already in force and says so.

A named command does not use the `execution_context:command` grant. The operator
can use it, anyone else needs it shared with
`executionContextMachineAccessGrant` (`machine_capability:use`), and a token
needs the `machine_capability:use` scope. A saved package declares it in
`kody.machine`; see [Host commands](../use/execution-contexts.md#host-commands)
for every rule.

## Sharing a context

You can share a context with people or teams in your org. Their runs use the
grant you set (egress, limits). Someone you share with can use the context only
after they opt in to it: the "Opt into <name>?" dialog on the context's page,
`executionContextOptIn` (`executionContextOptOut` to leave), or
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

Host folders and host commands are operator-only. A shared run that requests
`requires: ["fs"]`
[gets `fs_operator_only`](../../packages/worker/src/execution-contexts/routing.node.test.ts#L381);
the sharing UI labels these paths operator-only. A share with `commands: true`
[fails with `commands_operator_only`, and legacy command shares confer no access](../../packages/worker/src/execution-contexts/commands.node.test.ts#L323).
If you leave the org, your context stops taking other people's runs
(`operator_left`).

The
[host-folder denylist blocks configured credential-store paths even inside an allowed folder](../../packages/cli/test/fs-access.test.ts#L450-L507).
It covers the Kody CLI config folder (login and context keys), `~/.ssh`,
`~/.gnupg`, Git credential files, cloud CLI logins (`~/.aws`, `~/.azure`,
gcloud, `gh`, `~/.kube`, Docker), package-manager tokens (`.npmrc`, `.pypirc`,
Cargo), and OS keyring files.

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
`automationExecutionSet` or in the UI. Reading an override needs Read on that
job (`job:read`) or on the package declaring the webhook or subscription
(`package:read`); setting one needs Write on it (`job:write` or
`package:write`). An override wins over the manifest; a bare
`{ context: "cloud" }` pins an automation to Kody cloud. A job's `entry` or a
subscription's `handler` can run on a context without being listed under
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

After [enabling the experiment](#how-to-turn-it-on) and running `kody connect`
on the build machine:

```sh
kody package publish @you/pkg --context my-box
```

A named context never falls back. Use `--context cloud` to override it. To bind
the package to a machine, set this in `package.json`:

```json
{ "kody": { "publish": { "execution": { "context": "my-box" } } } }
```

A bound publish fails if the machine is unavailable or its build fails. Without
a name or binding, publish follows the operator's chain. With the experiment
off, builds run on cloud. For a local build of pushed HEAD, use
`kody package publish @you/pkg --build local`. See
[Publish large packages](./publish-large-packages.md).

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
