# Execution contexts

Flag: `execution-contexts`, audience `experiments_opt_in`.

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/execution-contexts --contains 'Execution contexts'
```

Flag off: opt-in callout. Enable via Try or `/account/experiments`. Run
`kody context register --name my-machine` against the local origin.

## Assert

- List: `/@{$orgSlug}/-/execution-contexts`; detail:
  `/@{$orgSlug}/-/execution-contexts/$contextId`. Legacy
  `/account/execution-contexts` redirects to the personal org.
- Build rail follows Jobs, with Experiment badge; hidden for grant-only users.
- CLI registration does not change chains. Desktop prepends the verified
  machine, preserving entries; full chains require explicit replacement. Cloud
  is last and cannot be dragged.
- Team This machine setup: personal sign-in and registration, team access,
  runner connected. Manage setup reuses personal registration, leaves the
  personal chain alone and prepends to the team chain. Resume from the last
  stage; success requires the team chain entry.
- Desktop This machine always offers Set up / Resume / Manage setup, explains
  wizard unavailability and offers pause/resume and forget. Forget does not
  revoke the device or remove it from chains.
- OAuth/device consent locks a required org (`?org=` / requested org), explains
  why and rejects mismatches.
- `execution-context-detail`: back link and header Pause/Resume and Restart.
  Update now is shown only for online runners with a known newer release.
  `context-daemon`: View log, operator only, 500 lines max. Paused: who/why,
  `kody chain` shows `[paused]`, routing skips with `paused`.
- “What runs may do on the machine” (`context-machine-access`): named commands,
  local network destinations, host folders and grant holders. Operators see
  person/team/everyone; shared users see their profiles' grants and profile
  choice only. No host-folder form. Seed `machine_capabilities` rows locally to
  see this without a daemon.
- Org owners/admins can pause, not resume, attached contexts.
