#!/usr/bin/env bash
# Run from a clean copy because tla-ts writes trace files next to each spec.
set -euo pipefail
cd "$(dirname "$0")"
case ${CHECKER:-tla-ts} in
  tla-ts) package=tla-ts@0.0.22; checker=tla ;;
  everystate) package=everystate@0.4.1; checker=everystate ;;
  *) echo 'CHECKER must be tla-ts or everystate' >&2; exit 2 ;;
esac
if [[ ${1:-} != --installed ]]; then
  exec npx --yes --package="$package" -- bash "$PWD/check.sh" --installed "$@"
fi
shift
if (( $# > 1 )); then echo 'Usage: bash docs/models/check.sh [directory]' >&2; exit 2; fi
filter=${1:-}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ulimit -c 0
export NODE_OPTIONS=--max-old-space-size=256
count=0
failed=0
touch "$work/registered"
check() {
  local dir=$1 spec=$2 config=$3 property=${4:-} code=0 expected=0
  if [[ -n $filter && $filter != "$dir" ]]; then return; fi
  if grep -Fqx "$dir/$config.cfg" "$work/registered"; then
    echo "Duplicate model configuration: $dir/$config.cfg" >&2
    exit 2
  fi
  echo "$dir/$config.cfg" >>"$work/registered"
  ((count+=1))
  mkdir -p "$work/$dir"
  cp "$dir"/*.tla "$dir/$config.cfg" "$work/$dir/"
  (cd "$work/$dir" && timeout -k 5s 60s "$checker" -workers 1 -config "$config.cfg" "$spec.tla") >"$work/log" 2>&1 || code=$?
  if [[ -n $property ]]; then
    expected=12
    if [[ $property == 'Action property '* || $property == 'Temporal property '* ]]; then expected=13; fi
  fi
  local message='Model checking completed. No error has been found.'
  if [[ -n $property ]]; then message="Error: $property is violated."; fi
  if [[ $property == 'Temporal property '* ]]; then
    message="Error: $property was violated."
    # everystate omits the name, so require the sole property in the config.
    if [[ $checker == everystate ]] && [[ $(grep -E '^PROPERT(Y|IES) ' "$dir/$config.cfg") == "PROPERTY ${property#Temporal property }" ]]; then
      message='Error: Temporal properties were violated.'
    fi
  fi
  if [[ $code != "$expected" ]] || ! grep -Fqx "$message" "$work/log"; then
    echo "FAIL $config (exit $code, expected ${property:-success})" >&2
    cat "$work/log" >&2
    failed=1
    return
  fi
  echo "OK $config (${property:-pass})"
  if [[ ${TRACE:-} == 1 ]]; then cat "$work/log"; fi
}

check approval-request ApprovalRequest ApprovalRequest
check approval-request ApprovalRequest BlindReplace 'Invariant StableId'
check plan-transfer PlanTransfer PlanTransfer
check plan-transfer PlanTransfer SeparateChecks 'Invariant OneTransferPerOrg'
check dispatch Dispatch Dispatch
check dispatch Dispatch LateAccept 'Invariant NoExpiredCommit'
check dispatch Dispatch LateRemoval 'Invariant NoExpiredCommit'
check inbound-storage InboundStorage InboundStorage
check inbound-storage InboundStorage UncheckedRead 'Invariant OwnLeaseOnly'
check factory-ledger FactoryLedger FactoryLedger 'Invariant OneOwner'
check factory-ledger FactoryLedger FactoryLedgerExpiry 'Invariant OneOwner'
check factory-ledger FactoryLedger FactoryLedgerFallback 'Invariant OneOwner'
check factory-ledger FactoryLedger FactoryLedgerFixed
check factory-ledger FactoryLedger FactoryLedgerFixedExpiry
check factory-ledger FactoryLedger FactoryLedgerPlainWriter 'Invariant ClaimKept'
check files-transfer FilesTransfer EarlyRelease 'Action property NoEarlyRelease'
check files-transfer FilesTransfer FilesTransfer
check files-transfer FilesTransfer StaleRetry 'Invariant CommitMatchesAttempt'
check files-transfer FilesTransfer UndrainedWriter 'Invariant NoLostWrites'
check guest-claim GuestClaim GuestClaim 'Invariant SlugIsUsername'
check guest-claim GuestClaim GuestClaimCodes
check guest-claim GuestClaim GuestClaimFixed
check integration-refresh IntegrationRefresh IntegrationRefresh
check integration-refresh IntegrationRefresh IntegrationRefreshExpiry 'Invariant NoFalseReconnect'
check integration-refresh IntegrationRefresh IntegrationRefreshNoLease 'Invariant NoFalseReconnect'
check move-card MoveCard MoveCard 'Invariant ToldMeansMoved'
check move-card MoveCard MoveCardFixed
check move-card MoveCard MoveCardFixedPersisted
check move-card MoveCard MoveCardPersisted 'Action property OnlyValidMoves'
check publish-pointer MCPublishPointer MCPublishPointer 'Action property NoBackwardMove'
check publish-pointer MCPublishPointer MCPublishPointerFixed
check publish-pointer MCPublishPointer MCPublishPointerRetry 'Invariant SnapshotServed'
check publish-pointer MCPublishPointer MCPublishPointerRetryFixed

check dispatch OfferRecovery OfferRecovery
check dispatch OfferRecovery ResumeBeforeReply 'Invariant PauseIsFinal'
check dispatch OfferRecovery ExpireLocally 'Invariant CommitDelivered'
check dispatch OfferRecovery ResetBeforeWrite 'Invariant Recoverable'

check dispatch OfferRelease OfferRelease
check dispatch OfferRelease LostAbort 'Invariant SlotRecoverable'
check dispatch OfferRelease LateAbort 'Invariant OwnHold'
check dispatch OfferRelease SkipVerified 'Invariant FinalFrame'
check dispatch OfferRelease NoFairness 'Temporal property Drained'

if (( count == 0 )); then echo "Unknown model directory: $filter" >&2; exit 2; fi
for config in */*.cfg; do
  if [[ -n $filter && $filter != "${config%/*}" ]]; then continue; fi
  if ! grep -Fqx "$config" "$work/registered"; then
    echo "Unregistered model configuration: $config" >&2
    failed=1
  fi
done
echo "Checked $count configurations with $checker."
exit "$failed"
