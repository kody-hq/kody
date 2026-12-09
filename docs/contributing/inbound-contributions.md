# Inbound contributions

How outside patches enter [this repository](https://github.com/kody-hq/kody).
The decision and the why live in
[0018 — Inbound CLA](./decisions/0018-inbound-cla.md).

This page is the platform-repo contribution path. Most reusable behavior belongs
in a [public package](../use/community-packages.md). You do not sign a CLA to
publish or fork a catalog listing.

## What needs a CLA

A pull request needs a signed Contributor License Agreement when any commit on
it is authored by someone other than Kent C. Dodds or an allowlisted bot, unless
a bot opened the pull request and its head branch is in `kody-hq/kody`. That
pull request stays exempt even if a person later pushes commits to it.
Person-opened pull requests and all fork pull requests still run the CLA check.

The contributor keeps copyright. The CLA is an inbound license so the repository
can stay a single-licensor tree under the [Kody License](../../LICENSE).

Sign the [Individual CLA](../legal/individual-cla.md) unless an employer owns
the work. If an organization owns the work, an authorized representative
completes the [Entity CLA](../legal/entity-cla.md) instead.

There is no exception for docs-only or one-line patches.

## How to sign (individual)

1. Open the pull request.
2. Read the [Individual CLA](../legal/individual-cla.md).
3. Comment exactly:

   ```
   I have read the CLA and I hereby sign the CLA
   ```

4. The exact phrase, allowing surrounding whitespace, satisfies the `CLA` check
   only when posted by the pull request author or a commit author on that pull
   request. A bystander's comment does not sign for another contributor.

The check runs on `pull_request_target` so fork pull requests can receive the
unsigned-instructions comment (`pull_request` is read-only for forks). The job
still checks out only the base branch tip and never runs pull request head code.
See [0018 — Inbound CLA](./decisions/0018-inbound-cla.md).

Signing once covers past, present, and future contributions from that GitHub
identity. Unsigned prior contributors sign the same way before their next merge
that requires a CLA. The workflow reads existing signers from the
`cla-signatures` branch, not from the pull request branch, so adding your own
username on the branch does not pass the check. Only the GitHub identity that
posted the exact signing comment is treated as signed.

After a pull request merges, the recorder scans it and the most recent 50 merged
pull requests, so a replaced or missed run is healed by a later run. A
maintainer can also start the recorder manually with `workflow_dispatch`. New
signers are committed directly to `cla-signers.json` on the `cla-signatures`
branch. That branch holds only signer records, sits outside the `main` ruleset,
and runs no workflows, so recording needs no bot pull request or Validate run.

## How to sign (entity)

An authorized representative emails
[me@kentcdodds.com](mailto:me@kentcdodds.com) with:

- subject `Kody Entity CLA`
- legal name and address of the organization
- representative name and title
- GitHub usernames authorized to submit on the organization's behalf
- a statement that the organization accepts the
  [Entity CLA](../legal/entity-cla.md)

Licensor records those usernames after accepting the agreement.

## Who does not sign

These identities are allowlisted in `cla-signers.json` on the `cla-signatures`
branch and do not sign, even on pull requests that require a CLA:

- `kentcdodds` (Licensor)
- `kody-bot` and other logins listed in that file
- `cursoragent` (Cursor Cloud Agent commit author)
- Licensor-owned commit emails listed in that file
- GitHub accounts whose login ends in `[bot]` or starts with `app/`

Cursor Cloud Agent pull requests follow the Licensor path even when GitHub
authors the pull request as `kentcdodds` and the commits as `cursoragent`.

## Maintainer steps

Do not merge a pull request while the `CLA` check is red.

Individual signatures are recorded automatically after merge as commits to the
`cla-signatures` branch. The recorder self-heals over the most recent 50 merged
pull requests and can be started manually with `workflow_dispatch`. After an
accepted Entity CLA, add each authorized username to `cla-signers.json` on the
`cla-signatures` branch with `signedAt` as an ISO date (`YYYY-MM-DD`) and `cla`
of `entity`. Allowlist edits go in the same file.

When a successor pull request carries a contributor's commits from a closed or
superseded one, the `CLA` check reads comments on the successor only. Link the
original signing comment on the successor, then record that signer. The recorder
lives on `main` and the signer file lives on `cla-signatures`, so from a `main`
checkout whose `origin` is `kody-hq/kody`:

```sh
git fetch origin cla-signatures:refs/remotes/origin/cla-signatures
git worktree add --detach ../cla-signatures origin/cla-signatures
node tools/ci/check-cla.ts --signers ../cla-signatures/cla-signers.json --record-signer <login> --signed-at <YYYY-MM-DD> --comment-file <file>
git -C ../cla-signatures commit -am "cla: record <login> from #<original PR>"
git -C ../cla-signatures push origin HEAD:cla-signatures
git worktree remove ../cla-signatures
```

The comment file holds the original signing comment body. Read the recorder
output before committing: `added=true` means commit and push; `skipped=false`
with `added=false` means the signer is already recorded, so skip the commit and
push; `skipped=true` means the comment file is not the exact signing text, so
fix the file and run the recorder again. If the push is rejected because the
branch moved, remove the worktree and start again. Then re-run the check. Do not
ask the contributor to sign a second time.

Make the `CLA` check required for `main` in GitHub branch protection so a green
review cannot bypass it. The job skips only bot-opened pull requests whose head
branch is in this repository. GitHub treats a skipped job as a passing required
check. Pull requests opened by people and all fork pull requests still run the
check.

## Out of scope

- Publishing or forking public packages
- Issues, discussions, and security reports that do not include a patch
- Private vulnerability reports ([Security policy](../../SECURITY.md))
