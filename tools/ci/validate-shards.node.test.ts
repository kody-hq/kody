import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const workflow = readFileSync(
	new URL('../../.github/workflows/validate.yml', import.meta.url),
	'utf8',
)

test('PR skew and migration checks use the base of the checked-out merge tree', () => {
	const resolveBase = workflow.match(
		/      - &resolve-validation-base\n[\s\S]*?        run: \|\n((?: {10}[^\n]*\n)+)/,
	)?.[1]
	expect(resolveBase).toBeDefined()
	const script = resolveBase
		?.replace(/^ {10}/gm, '')
		.replace('>> "$GITHUB_ENV"', '')
	const result = spawnSync('bash', ['-c', script ?? 'exit 1'], {
		encoding: 'utf8',
		env: {
			...process.env,
			EVENT_BASE: 'stale-event-base',
			GITHUB_EVENT_NAME: 'pull_request',
		},
	})
	expect(result.status).toBe(0)
	const parent = spawnSync('git', ['rev-parse', 'HEAD^1'], {
		encoding: 'utf8',
	})
	expect(result.stdout.trim()).toBe(
		`MIGRATION_VALIDATION_BASE=${parent.stdout.trim()}`,
	)
	expect(workflow).toContain('- *resolve-validation-base')
	expect(workflow).toContain('base="${MIGRATION_VALIDATION_BASE:-}"')
})

test('CI matrices hash shards, retain crash retry and aggregate every shard at the gate', () => {
	const node = workflow.slice(
		workflow.indexOf('\n  node:'),
		workflow.indexOf('\n  workers:'),
	)
	const e2e = workflow.slice(
		workflow.indexOf('\n  e2e:'),
		workflow.indexOf('\n  ui_verify:'),
	)
	const workers = workflow.slice(
		workflow.indexOf('\n  workers:'),
		workflow.indexOf('\n  mcp:'),
	)
	expect(node).toContain('shard: [1, 2, 3]')
	expect(node).toContain('NODE_TEST_SHARD: ${{ matrix.shard }}/3')
	expect(node).toContain('fail-fast: false')
	expect(node).toContain('enforce-unit-job-budget.ts --leg node')
	expect(workers).toContain('shard: [1, 2, 3]')
	expect(workers).toContain('WORKERS_TEST_SHARD: ${{ matrix.shard }}/3')
	expect(workers).toContain('fail-fast: false')
	expect(workers).toContain('enforce-unit-job-budget.ts --leg workers')
	expect(workers).toContain('run: bash tools/ci/workers-unit-attempt.sh')
	expect(workers).toContain('outcome_1: ${{ steps.attempt.outputs.outcome_1 }}')
	expect(workers).toContain('outcome_2: ${{ steps.attempt.outputs.outcome_2 }}')
	expect(workers).toContain('outcome_3: ${{ steps.attempt.outputs.outcome_3 }}')
	const workersRetry = workflow.slice(
		workflow.indexOf('\n  workers_retry:'),
		workflow.indexOf('\n  mcp:'),
	)
	expect(workersRetry).toContain('shard: [1, 2, 3]')
	expect(workersRetry).toContain("WORKERS_ATTEMPT: '2'")
	expect(workersRetry).toContain('run: bash tools/ci/workers-unit-attempt.sh')
	expect(workersRetry.replace(/\s+/g, ' ')).toContain(
		"needs.workers.outputs.outcome_1 == 'timeout' || needs.workers.outputs.outcome_2 == 'timeout' || needs.workers.outputs.outcome_3 == 'timeout'",
	)
	const retryStepsBody = workersRetry.slice(
		workersRetry.indexOf('\n    steps:'),
	)
	const retrySteps = retryStepsBody.split(/\n      - /).slice(1)
	expect(retrySteps.length).toBeGreaterThan(0)
	for (const step of retrySteps) {
		const ifExpression = step.match(/(?:^|\n)\s*if:\s*(.+)/)?.[1]?.trim()
		expect(ifExpression).toBeTruthy()
		// Require the true comparison and reject OR bypasses such as
		// `always() || env.RETRY == 'true'` (current steps only AND the gate).
		expect(ifExpression).not.toMatch(/\|\|/)
		expect(ifExpression).toMatch(/\benv\.RETRY\s*==\s*'true'/)
	}
	expect(e2e).toContain('shard: [1, 2, 3, 4]')
	expect(e2e).toContain('E2E_SHARD: ${{ matrix.shard }}/4')
	expect(e2e).toContain('fail-fast: false')
	expect(e2e).not.toContain('--skipNxCache')
	expect(e2e).not.toContain('--shard=')
	expect(e2e.match(/node tools\/run-nx.ts run worker:test-e2e/g)).toHaveLength(
		2,
	)
	expect(e2e).toContain('retry-classifiers.ts e2e e2e-attempt-1.log')
	const gate = workflow.slice(workflow.indexOf('\n  validate:'))
	expect(gate).not.toContain('      - e2e_report\n')
	const uiVerify = workflow.slice(
		workflow.indexOf('\n  ui_verify:'),
		workflow.indexOf('\n  e2e_report:'),
	)
	expect(uiVerify).toContain('shard: [1, 2]')
	expect(uiVerify).toContain('fail-fast: false')
	expect(uiVerify).toContain('UI_VERIFY_SHARD: ${{ matrix.shard }}/2')
	expect(
		uiVerify.match(/--fully-parallel --shard="\$UI_VERIFY_SHARD"/g),
	).toHaveLength(2)
	expect(uiVerify).not.toContain('--update')
	expect(uiVerify).toContain('name: ui-verify-${{ matrix.shard }}')
	for (const job of [
		'node',
		'workers',
		'e2e',
		'ui_verify',
		'workers_retry',
		'host_commands',
		'host_commands_macos',
		'host_commands_macos_fallback',
	]) {
		expect(gate).toContain(`      - ${job}\n`)
	}
	expect(gate).toContain('NEEDS: ${{ toJSON(needs) }}')
	expect(gate).toContain('run: node tools/ci/validate-gate-verdict.ts')
})

test('macOS host commands fall back to the Intel pool only when never assigned', () => {
	const hostCommands = workflow.slice(
		workflow.indexOf('\n  host_commands:'),
		workflow.indexOf('\n  host_commands_macos:'),
	)
	const macos = workflow.slice(
		workflow.indexOf('\n  host_commands_macos:'),
		workflow.indexOf('\n  host_commands_macos_fallback:'),
	)
	const fallback = workflow.slice(
		workflow.indexOf('\n  host_commands_macos_fallback:'),
		workflow.indexOf('\n  cli:'),
	)
	expect(hostCommands).toContain('["ubuntu-24.04","windows-latest"]')
	expect(hostCommands).toContain("needs.tested_tree.outputs.windows == 'false'")
	expect(macos).toContain('runs-on: macos-15\n')
	expect(fallback).toContain('runs-on: macos-15-intel')
	expect(fallback.replace(/\s+/g, ' ')).toContain(
		"needs.host_commands_macos.result == 'abandoned'",
	)
	for (const body of [macos, fallback]) {
		expect(body.replace(/\s+/g, ' ')).toContain(
			"github.ref != 'refs/heads/main'",
		)
	}
	expect(hostCommands).not.toContain("github.ref != 'refs/heads/main'")
	for (const body of [hostCommands, macos, fallback]) {
		expect(body).toContain('uses: ./.github/actions/host-commands')
	}
})

test('Windows on Arm runs in Nightly Validate, not on PRs or main pushes', () => {
	const arm = readFileSync(
		new URL('../../.github/workflows/windows-arm-main.yml', import.meta.url),
		'utf8',
	)
	const triggers = arm.slice(
		arm.indexOf('\non:'),
		arm.indexOf('\npermissions:'),
	)
	expect(triggers).toContain('workflow_call:')
	expect(triggers).toContain('workflow_dispatch:')
	expect(triggers).not.toContain('push:')
	expect(triggers).not.toContain('pull_request')
	expect(arm).toContain('name: 🖥️ Host commands (windows-11-arm)')
	expect(arm).toContain('uses: ./.github/actions/host-commands')
	expect(arm).toContain('name: 🪟 CLI (windows-11-arm)')
	expect(arm).toContain('uses: ./.github/actions/cli-windows')
	expect(arm.match(/runs-on: windows-11-arm\n/g)).toHaveLength(2)
	expect(workflow).not.toContain('windows-11-arm')
	expect(workflow).toContain('uses: ./.github/actions/cli-windows')
	const nightly = readFileSync(
		new URL('../../.github/workflows/nightly-validate.yml', import.meta.url),
		'utf8',
	)
	expect(nightly).toContain('schedule:')
	expect(nightly).toContain('nightly: true')
	expect(nightly).toContain('uses: ./.github/workflows/windows-arm-main.yml')
	expect(nightly.replace(/\s+/g, ' ')).toContain(
		"needs.suite.outputs.gate_outcome != 'success' || needs.windows_arm.result == 'failure'",
	)
	expect(nightly).not.toContain('needs.suite.result')
	expect(workflow).toContain('gate_outcome: ${{ steps.passed.outcome }}')
	expect(workflow).toContain('value: ${{ jobs.validate.outputs.gate_outcome }}')
	expect(nightly).toContain('node tools/ci/production-merge-freeze.ts set')
})

test('main reuses matching stamps with full-suite fallback and deploy checks the freeze ref', () => {
	const jobs = workflow.slice(workflow.indexOf('\njobs:'))
	const gate = jobs.slice(jobs.indexOf('\n  validate:'))
	const deploy = readFileSync(
		new URL('../../.github/workflows/deploy.yml', import.meta.url),
		'utf8',
	)
	const verificationJobs = [
		'static',
		'node',
		'workers',
		'mcp',
		'e2e',
		'ui_verify',
		'host_commands',
		'host_commands_macos',
		'host_commands_macos_fallback',
		'workers_retry',
		'cli',
		'cli_windows',
		'dev_runtime',
	]
	for (const job of verificationJobs) {
		const start = jobs.indexOf(`\n  ${job}:`)
		const body = jobs.slice(start, jobs.indexOf('\n    steps:', start))
		expect(`${job}: ${body}`).toMatch(/needs: (tested_tree|\[tested_tree,)/)
		expect(`${job}: ${body}`).toContain(
			"needs.tested_tree.outputs.skip != 'true'",
		)
	}
	expect(gate).toContain('- tested_tree')
	expect(gate).toContain('node tools/ci/tested-tree.ts stamp')
	expect(gate).toContain('node tools/ci/tested-tree.ts stamp-queue')
	expect(gate).toContain('node tools/ci/production-merge-freeze.ts check')
	expect(deploy).toContain('node tools/ci/production-merge-freeze.ts check')
	expect(deploy).toMatch(
		/wait-for-release: 'true'\s+- name: [^\n]+\n\s+if: steps\.sha_guard\.outputs\.deploy_main == 'true'\n\s+run: node tools\/ci\/production-merge-freeze\.ts check\s+- name: Resolve tested Worker bundle/,
	)
	expect(
		gate.slice(gate.indexOf('    needs:'), gate.indexOf('    permissions:')),
	).not.toMatch(/e2e_report|queue_shadow/)
	expect(jobs).toContain('node tools/ci/tested-tree.ts lookup')
	expect(jobs).toContain('node tools/ci/tested-tree.ts lookup-pr')
	expect(jobs).not.toContain('lookup-queue')
	expect(jobs).not.toContain('queue_shadow')
	expect(gate.replace(/\s+/g, ' ')).toContain(
		'github.event.pull_request.head.repo.full_name == github.repository',
	)
})

function permissionRank(level: string | undefined): number {
	if (level === 'write') return 2
	if (level === 'read') return 1
	return 0
}

function parsePermissionsBlock(
	source: string,
	indent: number,
): Record<string, string> {
	const prefix = ' '.repeat(indent)
	const childPrefix = ' '.repeat(indent + 2)
	const regex = new RegExp(
		`(?:^|\\n)${prefix}permissions:\\n((?:${childPrefix}[a-z-]+: (?:read|write|none)\\n?)+)`,
	)
	const body = source.match(regex)?.[1]
	if (!body) return {}
	const result: Record<string, string> = {}
	for (const line of body.trim().split('\n')) {
		const [scope, level] = line.trim().split(': ')
		if (scope && level) result[scope] = level
	}
	return result
}

function collectAllRequestedPermissions(
	source: string,
): Record<string, string> {
	const merged: Record<string, string> = {}
	const blocks = [
		...source.matchAll(
			/(?:^|\n)( *)permissions:\n((?:\1  [a-z-]+: (?:read|write|none)\n?)+)/g,
		),
	]
	for (const block of blocks) {
		const body = block[2]
		if (!body) continue
		for (const line of body.trim().split('\n')) {
			const [scope, level] = line.trim().split(': ')
			if (!scope || !level) continue
			if (permissionRank(level) > permissionRank(merged[scope])) {
				merged[scope] = level
			}
		}
	}
	return merged
}

test('Nightly Validate grants every permission requested by its reusable workflows', () => {
	const nightly = readFileSync(
		new URL('../../.github/workflows/nightly-validate.yml', import.meta.url),
		'utf8',
	)
	const arm = readFileSync(
		new URL('../../.github/workflows/windows-arm-main.yml', import.meta.url),
		'utf8',
	)

	const nightlyDefault = parsePermissionsBlock(nightly, 0)
	expect(nightlyDefault).toEqual({ contents: 'read' })

	const suiteBlock = nightly.slice(
		nightly.indexOf('\n  suite:'),
		nightly.indexOf('\n  windows_arm:'),
	)
	const suiteGrants = parsePermissionsBlock(suiteBlock, 4)
	const validateNeeds = collectAllRequestedPermissions(workflow)
	expect(Object.keys(validateNeeds).length).toBeGreaterThan(0)
	for (const [scope, required] of Object.entries(validateNeeds)) {
		expect(
			permissionRank(suiteGrants[scope]),
			`suite job must grant ${scope}: ${required} for validate.yml`,
		).toBeGreaterThanOrEqual(permissionRank(required))
	}

	const windowsArmBlock = nightly.slice(
		nightly.indexOf('\n  windows_arm:'),
		nightly.indexOf('\n  freeze:'),
	)
	const windowsArmJobGrants = parsePermissionsBlock(windowsArmBlock, 4)
	const windowsArmGrants =
		Object.keys(windowsArmJobGrants).length > 0
			? windowsArmJobGrants
			: nightlyDefault
	const armNeeds = collectAllRequestedPermissions(arm)
	expect(Object.keys(armNeeds).length).toBeGreaterThan(0)
	for (const [scope, required] of Object.entries(armNeeds)) {
		expect(
			permissionRank(windowsArmGrants[scope]),
			`windows_arm job must grant ${scope}: ${required} for windows-arm-main.yml`,
		).toBeGreaterThanOrEqual(permissionRank(required))
	}
})
