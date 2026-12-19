#!/usr/bin/env bash
# Run from a clean copy because tla-ts writes trace files next to each spec.
set -euo pipefail
cd "$(dirname "$0")"
usage='Usage: bash docs/models/check.sh [--list | --both] [directory] | bash docs/models/check.sh {--coverage | --replay}'
everystate_package=everystate@0.4.1
mode=${1:-}
if [[ $mode == --replay ]]; then
  if (( $# != 1 )); then echo "$usage" >&2; exit 2; fi
  ulimit -c 0
  export NODE_OPTIONS=--max-old-space-size=256
  exec npx --yes --package="$everystate_package" -- node "$PWD/replay.ts"
fi
if [[ $mode == --coverage ]]; then
  if (( $# != 1 )); then echo "$usage" >&2; exit 2; fi
  # Read the generated reference, including machines added after the map.
  # New or removed machines are reported for triage without enforcing a quota.
  LC_ALL=C awk -F '|' '
    function clean(s) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", s); return s }
    FILENAME ~ /^expectations\// {
      # Only an entry without an expected violation is a guarded example.
      if (split($0, fields, " ") == 3 && fields[1] !~ /^#/)
        registered["./" fields[1] "/" fields[2] ".tla"] = fields[2]
      next
    }
    FILENAME == "coverage.md" && /^\| *`/ {
      id = clean($2); gsub(/`/, "", id)
      label = clean($3)
      name = clean($4)
      path = name
      sub(/^\[[^]]*\]\(/, "", path); sub(/\)$/, "", path)
      sub(/^\[/, "", name); sub(/\].*/, "", name)
      if (id in depth) {
        label = "Unmapped"; name = "duplicate row"
      } else if (label == "Model" || label == "Related") {
        if (!(path in registered) || registered[path] != name) {
          label = "Unmapped"; name = "unregistered example"
        }
      } else if (label != "Graph") {
        label = "Unmapped"; name = "unknown scope"
      }
      depth[id] = label; spec[id] = name
      next
    }
    # Registered IDs are single-word headings in the generated reference.
    FILENAME != "coverage.md" && /^## [[:alnum:]_.-]+$/ {
      id = substr($0, 4)
      seen[id] = 1
      label = (id in depth) ? depth[id] : "Unmapped"
      printf "%-43s %-10s %s\n", id, label, spec[id]
      ++total; ++counts[label]
    }
    END {
      for (id in depth) if (!(id in seen)) print "Removed from reference: " id
      printf "%d machines (%d model, %d related, %d graph, %d unmapped)\n",
        total, counts["Model"], counts["Related"], counts["Graph"], counts["Unmapped"]
    }
  ' expectations/*.txt coverage.md ../contributing/state-machines.md
  exit
fi
case "$mode" in
  --help|-h) echo "$usage"; exit 0 ;;
  --list|--both|--installed) shift ;;
esac
if (( $# > 1 )) || [[ -n ${1:-} && ! $1 =~ ^[a-z0-9-]+$ ]]; then echo "$usage" >&2; exit 2; fi
if [[ $mode == --both ]]; then
  result=0
  for engine in tla-ts everystate; do
    CHECKER=$engine bash "$PWD/check.sh" "$@" || result=$?
  done
  exit "$result"
fi
case ${CHECKER:-tla-ts} in
  tla-ts) package=tla-ts@0.0.22; checker=tla ;;
  everystate) package=$everystate_package; checker=everystate ;;
  *) echo 'CHECKER must be tla-ts or everystate' >&2; exit 2 ;;
esac
if [[ $mode != --installed && $mode != --list ]]; then
  exec npx --yes --package="$package" -- bash "$PWD/check.sh" --installed "$@"
fi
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
  if [[ $mode == --list ]]; then
    if [[ ! -f "$dir/$spec.tla" || ! -f "$dir/$config.cfg" ]]; then
      echo "Missing files for $dir/$spec ($config)" >&2
      exit 2
    fi
    printf '%s %s %s\n' "$dir" "$spec" "${property:+control}" >>"$work/list"
    return
  fi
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
if [[ $mode == --list ]]; then
  printf '%-28s %-27s %7s %8s\n' Directory Model Guarded Controls
  LC_ALL=C sort "$work/list" | awk '
    function row() { printf "%-28s %-27s %7d %8d\n", dir, spec, guarded, controls }
    $1 != dir || $2 != spec {
      if (NR > 1) row()
      dir = $1; spec = $2; guarded = controls = 0
    }
    $3 == "control" { controls++; negatives++; next }
    { guarded++; positives++ }
    END {
      row()
      printf "%d configurations (%d guarded, %d controls)\n", NR, positives, negatives
    }'
else
  echo "Checked $count configurations with $checker."
fi
exit "$failed"
