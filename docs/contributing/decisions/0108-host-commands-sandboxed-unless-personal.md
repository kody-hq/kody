# 0108: Host commands from runs that are not the operator's personal work run in an OS sandbox

- **Status:** proposed
- **Date:** 2026-12-16
- **Amends:** [0093](./0093-execution-context-host-commands.md) (commands still
  run as the daemon user, now confined unless the run is personal)

## Context

Under 0093 a host command runs as the daemon's OS user with that user's files,
keychain, Kody CLI login and network. That is right for the operator's own work.
Team builds and shared commands can run code the operator did not write. Use the
operating system's sandbox so an idle machine needs no extra VM or container.

## Decision

1. **Personal or sandboxed.** With `build-providers` enabled for the operator,
   Kody sets `sandboxHostCommands` unless the operator started the run in their
   personal org. Kody skips older daemons for runs that need the sandbox. With
   the flag off, host commands run as before.
2. **The OS sandbox, built in.** macOS: Seatbelt (`sandbox-exec -p`), Linux:
   bubblewrap. Writes go only to the command's cwd (never the home folder or
   above), its own temp folder, and declared paths. `.git` and the command's own
   program stay read-only. Credential locations, browser profiles, the keychain
   and the clipboard are denied. Network is off unless the operator declares it.
   The environment is clean. A domain allowlist goes through a CONNECT proxy in
   the daemon, alive only while its command runs. It never dials private or
   loopback addresses. We do not depend on `@anthropic-ai/sandbox-runtime`: it
   does the same thing with a SOCKS bridge and more dependencies, and the CLI
   keeps a small dependency set.
3. **The operator owns the policy.** A named command's `sandbox` field widens it
   (`write`, `read`, `network`, `localhost`, `env`, `writeGit`).
   `"sandbox": false` is the escape hatch. It runs unsandboxed, the daemon logs
   it, and the `command_started` audit row records `sandbox: off`. A run cannot
   widen its own sandbox. A sandboxed shell command may write its cwd only
   inside a writable host folder.
4. **No sandbox, no command.** Linux without `bwrap`, Windows, or a domain
   allowlist on Linux: refuse with `sandbox_unavailable`. A named command with
   `"sandbox": false` still runs. Linux also refuses writable project folders
   without explicit `writeGit` because mounts cannot protect new or nested Git
   metadata. Only macOS honors `localhost`. Linux has private loopback with the
   network off and shares host loopback with full network access.
5. **Trusted step and untrusted step.** macOS cannot nest sandboxes. A script
   that does its own trusted host step (git push, publish) sets
   `"sandbox": false` and runs its untrusted step with
   `kody context sandbox exec`, which applies the same sandbox.

## Consequences

- Team-org builds need a `sandbox` declaration (network to the registry, maybe
  `localhost` for a prerender). Each sandboxed command downloads its own package
  cache unless the operator declares a persistent one.
- Not sandboxed: the run's workerd (already an isolate with mediated egress and
  folders) and the `--build context` publish builder (CLI code with no
  credentials). Apple Events are not blocked in practice by Seatbelt's
  `appleevent-send`. macOS Automation consent is the guard there.
- Revisit if Linux needs domain allowlists (needs a network namespace bridge),
  Windows gets a sandbox (AppContainer), or operators need personal runs
  sandboxed too.
