# Rotate the DR ledger signing key

Use the [DR dashboard](./rollback.md#dr-dashboard-rollback) through Access. For
a rollback dry run, select **Review Worker rollback** and check the plan. Stop
before confirmation. Keep existing objects immutable throughout rotation.

0. **Trigger.** Routine rotation requires no Kent approval. Notify Kent for an
   emergency rotation after a suspected leak.
1. **Mint.** In a trusted `kody execute` module, generate 32 random bytes with
   `crypto.getRandomValues` and encode them as hex. Send the result directly to
   protected secret storage for the following writes. Return only operation
   status. Never print the value or include it in CLI arguments or logs.
2. **Add the verifier first.** Set `DR_LEDGER_KEY_NEXT` on
   `kody-production-d1-backups`. Leave its existing `DR_LEDGER_KEY` in place
   without reading or copying it. Open
   [ledger status](https://kody-dr.kentcdodds.com/ledger-status). Require both
   configured flags, 32 records and 32 old matches. Counts for `old`, `new`,
   `both` and `neither` are exclusive.
3. **Switch writers.** Between deploys, set the same `DR_LEDGER_KEY_NEXT` in the
   GitHub production environment and update the operations release-writer
   package's signing secret for `ledger.kody.invalid`. Retain the old signing
   configuration for abort and for computing the compatibility fingerprint of
   application secrets during overlap. Check the next deploy's begin and record
   object keys against status. Both must match `new`, every older object must
   still verify and the rollback dry run must pass.
4. **Wait for 32/32 new.** Each complete deploy writes two objects, so expect
   about 16 deploys. Use the observed counts to decide.
5. **Remove the old verifier.** Pause writers. Immediately before removal, run
   and record this automated check against fresh Access-authenticated responses.
   Save the timestamp, object keys, counts and successful exit status in the
   rotation log. Require the same 32 objects in both reads, including the dry
   run with only the new key enabled.

   ```sh
   set -eu
   url=https://kody-dr.kentcdodds.com/ledger-status
   # Use an authenticated curl config supplied by the operator.
   read_status() {
     curl -fsS --config "$ACCESS_CONFIG" "$url$1" |
       jq -e 'select(.configured == {old: '"$2"', new: true}
         and .counts == {old: 0, new: 32, both: 0, neither: 0}
         and (.records | length == 32 and all(.match == "new")))
         | {counts, keys: [.records[].key]}'
   }
   full=$(read_status "" true)
   isolated=$(read_status "?only=new" false)
   test -n "$full" && test "$full" = "$isolated" || exit 1
   date -u
   printf '%s\n' "$full"
   ```

   Remove only `DR_LEDGER_KEY` from the Worker. Verify new-only status and
   repeat the rollback dry run before resuming writers.

**Reset the slots after success.** Before another rotation, use the protected
copy from step 1 to set the active key as `DR_LEDGER_KEY` on the Worker and in
GitHub production. Require 32 `both` matches. Clear `DR_LEDGER_KEY_NEXT` in
GitHub and then on the Worker. Confirm 32 `old` matches, check the next deploy
and repeat the rollback dry run. The release writer keeps the active key
throughout.

**Abort on any failed check.** Before switching writers, remove the new key.
After switching, revert signing to the original configuration and keep both
verifiers while mixed records remain. Never remove a key needed by the current
window. If the post-removal check fails, keep writers paused and restore the
previous dual-key Worker version before reverting signing.
