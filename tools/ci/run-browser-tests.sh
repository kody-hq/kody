#!/usr/bin/env bash
# Keep the suite's exit code. Only a recognized Vite/workerd crash warrants
# starting the server and running the entire command a second time.
set -euo pipefail
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if "$@" 2>&1 | tee "$log"; then
	exit 0
else
	status=$?
fi
if ! node tools/ci/retry-classifiers.ts e2e "$log"; then
	exit "$status"
fi
echo "::warning::Playwright web server crashed. Retrying once with a fresh server."
# Keep the retry out of Nx and include it in the new reporter's evidence.
KODY_BROWSER_SUITE_RETRY=1 NX_SKIP_NX_CACHE=true "$@"
