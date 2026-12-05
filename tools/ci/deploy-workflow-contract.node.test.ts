import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
	assertCheckoutSatisfiesDeployWorkflowContract,
	expectedContractEnvName,
	extractShaGuardStepEnvLines,
	parseExpectedContractFromEnv,
	parseExpectedContractFromWorkflowSource,
} from './deploy-workflow-contract.ts'

test('Deploy gates all three upload-only stages on the same-commit fleet rehearsal', () => {
	const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8')
	const preview = readFileSync('.github/workflows/preview.yml', 'utf8')
	expect(deploy).toContain('uses: ./.github/workflows/preview.yml')
	expect(deploy).toContain(
		'fleet_rehearsal_sha: ${{ needs.sha-guard.outputs.deploy_sha }}',
	)
	expect(deploy).toContain("needs.fleet-rehearsal.result == 'success'")
	expect(deploy.match(/KODY_SPLIT_DEPLOY_UPLOAD_ONLY: '1'/g)).toHaveLength(3)
	expect(deploy).toContain('run: node tools/ci/deploy-worker-fleet.ts')
	expect(preview).toContain(
		'rehearsed_sha: ${{ steps.fleet_canaries.outputs.rehearsed_sha }}',
	)
	expect(preview).toMatch(
		/node tools\/ci\/rehearse-worker-fleet\.ts[^\n]*\n\s+echo "rehearsed_sha=/,
	)
})

test('Deploy notifies the independent status Worker on failure or cancellation', () => {
	const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8')
	expect(
		deploy.match(/if: \$\{\{ failure\(\) \|\| cancelled\(\) \}\}/g),
	).toHaveLength(2)
	expect(
		deploy.match(/https:\/\/status\.kody\.codes\/__maintenance\/deploy-alert/g),
	).toHaveLength(2)
})

test('parseExpectedContractFromWorkflowSource reads quoted and bare integers', () => {
	expect(
		parseExpectedContractFromWorkflowSource(
			`env:\n  ${expectedContractEnvName}: '2'\n`,
		),
	).toBe(2)
	expect(
		parseExpectedContractFromWorkflowSource(
			`env:\n  ${expectedContractEnvName}: "3"\n`,
		),
	).toBe(3)
	expect(
		parseExpectedContractFromWorkflowSource(
			`env:\n  ${expectedContractEnvName}: 4\n`,
		),
	).toBe(4)
	expect(parseExpectedContractFromWorkflowSource('no contract here')).toBe(null)
	expect(
		parseExpectedContractFromWorkflowSource(
			`${expectedContractEnvName}: '0'\n`,
		),
	).toBe(null)
})

test('parseExpectedContractFromWorkflowSource uses sha_guard env and ignores comments', () => {
	const source = `
jobs:
  sha-guard:
    steps:
      - name: Guard
        id: sha_guard
        env:
          # ${expectedContractEnvName}: '99'
          EVENT_NAME: workflow_run
          ${expectedContractEnvName}: '2'
        run: node tools/ci/deploy-workflow-contract.ts
`
	expect(parseExpectedContractFromWorkflowSource(source)).toBe(2)

	const staleCommentBeforeActive = `
# ${expectedContractEnvName}: '1'
jobs:
  sha-guard:
    steps:
      - id: sha_guard
        env:
          ${expectedContractEnvName}: '3'
        run: echo ok
`
	expect(
		parseExpectedContractFromWorkflowSource(staleCommentBeforeActive),
	).toBe(3)
})

test('found sha_guard without env does not fall back to another step declaration', () => {
	const source = `
jobs:
  sha-guard:
    steps:
      - id: sha_guard
        run: echo missing-env
      - id: other
        env:
          ${expectedContractEnvName}: '9'
        run: echo other
`
	expect(extractShaGuardStepEnvLines(source)).toEqual([])
	expect(parseExpectedContractFromWorkflowSource(source)).toBe(null)
})

test('parseExpectedContractFromEnv accepts only positive integers', () => {
	expect(parseExpectedContractFromEnv('1')).toBe(1)
	expect(parseExpectedContractFromEnv(' 12 ')).toBe(12)
	expect(parseExpectedContractFromEnv('0')).toBe(null)
	expect(parseExpectedContractFromEnv('')).toBe(null)
	expect(parseExpectedContractFromEnv(undefined)).toBe(null)
	expect(parseExpectedContractFromEnv('1.5')).toBe(null)
})

test('checkout that meets or exceeds the required contract deploys', () => {
	expect(
		assertCheckoutSatisfiesDeployWorkflowContract({
			checkoutVersion: 1,
			expectedVersion: 1,
		}),
	).toEqual({ ok: true, checkoutVersion: 1, expectedVersion: 1 })
	expect(
		assertCheckoutSatisfiesDeployWorkflowContract({
			checkoutVersion: 3,
			expectedVersion: 2,
		}),
	).toEqual({ ok: true, checkoutVersion: 3, expectedVersion: 2 })
})

test('missing or older checkout contract fails with a plain redeploy message', () => {
	const missing = assertCheckoutSatisfiesDeployWorkflowContract({
		checkoutVersion: null,
		expectedVersion: 1,
	})
	expect(missing.ok).toBe(false)
	if (missing.ok) throw new Error('expected failure')
	expect(missing.missing).toBe('deploy-workflow-contract')
	expect(missing.message).toBe(
		'This commit predates the current deploy workflow (missing deploy-workflow-contract). Redeploy from main or a newer commit.',
	)

	const older = assertCheckoutSatisfiesDeployWorkflowContract({
		checkoutVersion: 1,
		expectedVersion: 2,
	})
	expect(older.ok).toBe(false)
	if (older.ok) throw new Error('expected failure')
	expect(older.missing).toBe('deploy-workflow-contract v2')
	expect(older.message).toBe(
		'This commit predates the current deploy workflow (missing deploy-workflow-contract v2; checkout has v1). Redeploy from main or a newer commit.',
	)
})
