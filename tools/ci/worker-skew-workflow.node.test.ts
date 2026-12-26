import { spawnSync } from 'node:child_process'
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const base = 'b'.repeat(40)
const live = 'a'.repeat(40)
const workflow = readFileSync(
	new URL('../../.github/workflows/validate.yml', import.meta.url),
	'utf8',
)
const run = workflow
	.match(
		/^      - name: Check both Worker bundle skew directions\n[\s\S]*?^        run: \|\n((?:^ {10}[^\n]*\n)+)/m,
	)?.[1]
	?.replace(/^ {10}/gm, '')
if (!run) throw new Error('Missing Worker bundle skew step.')

function checkSkew(input: {
	verifiedBase?: string
	broken?: string
	diagnostic?: 'unloadable' | 'vite-unresolved' | 'wrangler-unresolved'
	installFailure?: boolean
	checkFailure?: boolean
	deployed?: string
	available?: boolean
	prePnpm?: boolean
}) {
	const tmp = mkdtempSync(join(tmpdir(), 'worker-skew-workflow-'))
	const output = join(tmp, 'output')
	try {
		writeFileSync(output, '')
		if (input.verifiedBase) mkdirSync(join(tmp, 'bundle'))
		const result = spawnSync('bash', [], {
			env: {
				...process.env,
				RUNNER_TEMP: tmp,
				GITHUB_RUN_ID: 'test',
				GITHUB_RUN_ATTEMPT: '1',
				GITHUB_OUTPUT: output,
				MIGRATION_VALIDATION_BASE: base,
				VERIFIED_BASE: input.verifiedBase ?? '',
				PREVIOUS_BUNDLE: join(tmp, 'bundle'),
				BROKEN: input.broken ?? '',
				DIAGNOSTIC: input.diagnostic ?? 'unloadable',
				INSTALL_FAILURE: String(input.installFailure ?? false),
				CHECK_FAILURE: String(input.checkFailure ?? false),
				DEPLOYED: input.deployed ?? '',
				AVAILABLE: String(input.available ?? true),
				PRE_PNPM: String(input.prePnpm ?? false),
			},
			input: `
unset KODY_DEV_RUNTIME_BUILD
git() {
  case "$1 $2" in
    "worktree add") mkdir -p "$4"; printf '%s' "$5" > "$4/sha"; [[ "$PRE_PNPM" == true ]] || : > "$4/pnpm-lock.yaml" ;;
    "worktree remove") rm "$4/sha" ;;
    "-C "*) [[ "$3 $4" == "rev-parse HEAD^{tree}" ]] && cat "$2/sha" ;;
    "cat-file -e") [[ "$AVAILABLE" == true ]] ;;
    *) return 3 ;;
  esac
}
pnpm() {
  [[ "$*" == "install --frozen-lockfile --prefer-offline" ]] || return 3
  if [[ "$INSTALL_FAILURE" == true ]]; then
    echo "ERR_PNPM_FETCH_503 Service Unavailable" >&2
    return 1
  fi
}
npm() {
  [[ "$*" == "ci --prefer-offline" ]] || return 3
  if [[ "$INSTALL_FAILURE" == true ]]; then
    echo "npm error E503 Service Unavailable" >&2
    return 1
  fi
}
node() {
  case "$1" in
    tools/check-worker-startup-bundles.ts)
      [[ "\${KODY_DEV_RUNTIME_BUILD:-}" == 1 ]] || return 3
      echo "build $KODY_APP_COMMIT_SHA"
      if [[ "$CHECK_FAILURE" == true ]]; then
        echo '  ▲ [WARNING] Could not resolve "./optional"' >&2
        echo "Error: origin startup bundle emitted a malformed source map." >&2
        return 1
      fi
      if [[ " $BROKEN " == *" $KODY_APP_COMMIT_SHA "* ]]; then
        case "$DIAGNOSTIC" in
          wrangler-unresolved)
            printf 'Build failed with 1 error:\\n\\n  ✘ \\033[31m[ERROR] \\033[0mCould not resolve "./missing"\\n' >&2 ;;
          vite-unresolved)
            printf 'Build failed with 1 error:\\n\\n  Error: [vite]: Rolldown failed to resolve import "missing-worker-skew-fixture" from "entry.ts".\\n' >&2 ;;
          unloadable)
            printf '\\033[31m[UNLOADABLE_DEPENDENCY] \\033[0mCould not load packages/worker/src/app/package-viewer-access.ts\\n' >&2 ;;
        esac
        return 1
      fi ;;
    --input-type=module)
      if [[ "$3" == *worker-startup-bundle-budget* ]]; then
        echo "lift size ceiling in $(cat sha)"
        return
      fi
      echo "read production health" >&2
      echo "$DEPLOYED" ;;
    tools/ci/worker-skew.ts)
      [[ -z "\${KODY_DEV_RUNTIME_BUILD:-}" ]] || return 3
      echo "compare against $(cat "$3/sha")" ;;
    *) return 3 ;;
  esac
}
${run}
`,
			encoding: 'utf8',
		})
		return { ...result, outputs: readFileSync(output, 'utf8') }
	} finally {
		rmSync(tmp, { recursive: true, force: true })
	}
}

test('a verified base skips the old install and build but still runs skew', () => {
	const result = checkSkew({ verifiedBase: base, installFailure: true })
	expect(result.status).toBe(0)
	expect(result.stdout).not.toContain('build ')
	expect(result.stdout).toContain('compare against ' + base)
	expect(result.outputs).toBe('checked_base=true\n')
	expect(
		checkSkew({ verifiedBase: live, installFailure: true }).status,
	).not.toBe(0)
})

test('compares against a buildable base without checking live production', () => {
	const result = checkSkew({})
	expect(result.status).toBe(0)
	expect(result.stdout).toContain(`compare against ${base}`)
	expect(result.stderr).not.toContain('read production health')
	expect(result.outputs).toBe('checked_base=true\n')
})

test('does not hold the base to the size ceiling, so a PR can repair an over-budget main', () => {
	const result = checkSkew({})
	expect(result.stdout.indexOf(`lift size ceiling in ${base}`)).toBeGreaterThan(
		-1,
	)
	expect(result.stdout.indexOf(`lift size ceiling in ${base}`)).toBeLessThan(
		result.stdout.indexOf(`build ${base}`),
	)
})

test('compares against the deployed checkout when the base build fails', () => {
	const result = checkSkew({ broken: base, deployed: live })
	expect(result.status).toBe(0)
	expect(result.stdout).toContain(`build ${base}`)
	expect(result.stdout).toContain(`build ${live}`)
	expect(result.stdout).toContain(`compare against ${live}`)
	expect(result.outputs).toBe('')
})

test.each(['wrangler-unresolved', 'vite-unresolved'] as const)(
	'recognizes the indented %s module-resolution error',
	(diagnostic) => {
		const result = checkSkew({
			broken: base,
			deployed: live,
			diagnostic,
		})
		expect(result.status).toBe(0)
		expect(result.stdout).toContain(`compare against ${live}`)
	},
)

test('installs a base from before the pnpm migration with npm', () => {
	const result = checkSkew({ prePnpm: true })
	expect(result.status).toBe(0)
	expect(result.stdout).toContain(`compare against ${base}`)
})

test('fails without fallback when the base install fails', () => {
	const result = checkSkew({ installFailure: true, deployed: live })
	expect(result.status).toBe(1)
	expect(result.stderr).toContain('ERR_PNPM_FETCH_503 Service Unavailable')
	expect(result.stderr).not.toContain('read production health')
	expect(result.stdout).not.toContain('build ')
})

test('fails without fallback when a base startup assertion fails', () => {
	const result = checkSkew({ checkFailure: true, deployed: live })
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('emitted a malformed source map')
	expect(result.stdout).toContain('not falling back')
	expect(result.stderr).not.toContain('read production health')
	expect(result.stdout).not.toContain('compare against')
})

test('both tested-tree stamps require a successful comparison against the normal base', () => {
	expect(workflow).toContain(
		'skew_checked_base: ${{ steps.worker_skew.outputs.checked_base }}',
	)
	const stampConditions = ['Stamp tested tree', 'Stamp merge queue tree'].map(
		(name) => workflow.split(name)[1]?.split('        env:')[0],
	)
	for (const condition of stampConditions) {
		expect(condition).toContain(
			"needs.static.outputs.skew_checked_base == 'true'",
		)
	}
})

test.each([
	['', true],
	[base, true],
	['not-a-sha', true],
	[live, false],
] as const)(
	'fails closed without a distinct, available deployed SHA (%s)',
	(deployed, available) => {
		const result = checkSkew({ broken: base, deployed, available })
		expect(result.status).toBe(1)
		expect(result.stdout).toContain('No distinct deployed production commit')
		expect(result.stdout).not.toContain('compare against')
	},
)

test('fails closed if the deployed build fails too', () => {
	const result = checkSkew({ broken: `${base} ${live}`, deployed: live })
	expect(result.status).toBe(1)
	expect(result.stdout).toContain(
		`Cannot build Worker bundles from deployed production commit ${live}`,
	)
	expect(result.stdout).not.toContain('compare against')
})
