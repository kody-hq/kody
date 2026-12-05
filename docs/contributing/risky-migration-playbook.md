# Risky migration playbook

1. **Expand.** Add compatible storage before changing behavior. New code must
   read both representations; keep writes readable by the rollback version
   throughout the expand window. Do not drop or rename a required table, column,
   or permission atom in the release that introduces its replacement.
2. **Backfill outside deploys.** Run bounded, resumable background steps with
   idempotent writes. Store cursors and per-org failures. Publish coverage and
   compare behavior before and after; don't stop other orgs on one failure.
3. **Activate deliberately.** Keep legacy behavior until coverage is verified.
   Activate a verified org through an operator command, never through CI.
   Contract in a later release after incompatible rollback versions have been
   retired. Migrations CI flags risky SQL in new migrations; only use a
   `-- rollback-safety: expand <reason>` or
   `-- rollback-safety: contract <reason>` marker to document a verified
   compatibility window, not to override a failing rehearsal.
4. **Gate promotion.** Check the actual caller, callee, and schema versions. Run
   a real cloud package execute with a `kody:` import and a CLI API-token
   request on an isolated fleet built from the same commit. A health endpoint or
   an origin-only smoke isn't enough. Repeat both canaries against the live
   fleet, compare exact Worker version IDs from health to the staged IDs, and
   record the known-good tuple only after these checks pass. An isolated
   rehearsal uses the same commit, not production's staged version IDs.
5. **Roll back first.** If the deploy fails after callees go live, safely roll
   back before investigating or rolling forward. Proposed budget: begin within
   **10 minutes**, complete within **20 minutes**. See
   [production rollback](./rollback.md#human-approved-fleet-rollback).
6. **Alert independently.** A failed cutover, mixed version tuple, or failing
   scheduled import and CLI synthetic must reach operators without depending on
   Kody package execution.
