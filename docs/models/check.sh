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

# Plain data keeps expectations reviewable independently of shell code.
# The final field is the exact property that a negative control violates.
for list in expectations/*.txt; do
  while read -r dir spec config property || [[ -n $dir ]]; do
    if [[ -z $dir || $dir == '#'* ]]; then continue; fi
    if [[ ! $dir =~ ^[a-z0-9-]+$ || ! $spec =~ ^[a-zA-Z][a-zA-Z0-9_]*$ || ! $config =~ ^[a-zA-Z][a-zA-Z0-9_]*$ ]]; then
      echo "Invalid entry in $list: $dir $spec $config" >&2
      exit 2
    fi
    check "$dir" "$spec" "$config" "$property"
  done <"$list"
done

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
