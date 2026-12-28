import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import {
	assertCheckoutSatisfiesDeployWorkflowContract,
	expectedContractEnvName,
	extractShaGuardStepEnvLines,
	parseExpectedContractFromEnv,
	parseExpectedContractFromWorkflowSource,
} from './deploy-workflow-contract.ts'

function deploySteps(workflow: 'deploy' | 'preview', job = 'deploy') {
	const source = readFileSync(
		new URL(`../../.github/workflows/${workflow}.yml`, import.meta.url),
		'utf8',
	)
	type Step = { name?: string; env?: Record<string, string>; run?: string }
	const { jobs } = parse(source) as {
		jobs: Record<string, { steps: Array<Step> }>
	}
	return jobs[job]!.steps
}

test('the API job checks the serving Deploy attempt before checking OpenAPI', () => {
	const steps = deploySteps('deploy', 'deploy-api-worker')
	const deploy = steps.find((step) => step.name === '☁️ Deploy API worker')
	const health = steps.find(
		(step) => step.name === '🩺 Healthcheck (API worker)',
	)
	expect(deploy?.run).toContain(
		'--var "APP_DEPLOYMENT_ID:${GITHUB_RUN_ID}.${GITHUB_RUN_ATTEMPT}"',
	)
	expect(health?.run).toContain(
		"process.env.GITHUB_RUN_ID + '.' + process.env.GITHUB_RUN_ATTEMPT",
	)
	expect(health?.run).toMatch(
		/json\?\.deployment !== deployment[\s\S]*\$API_URL\/openapi\.json/,
	)
})

test('origin and platform send pushes with the same optional browser and phone keys', () => {
	const steps = deploySteps('deploy')
	const sync = (target: string) =>
		steps.find((step) => step.env?.DEPLOY_SECRET_SYNC_TARGET === target)
	for (const target of ['kody-production', 'kody-platform']) {
		const step = sync(target)
		for (const key of [
			'VAPID_PRIVATE_KEY',
			'VAPID_SUBJECT',
			'APNS_PRIVATE_KEY',
			'APNS_KEY_ID',
			'APNS_TEAM_ID',
			'FCM_SERVICE_ACCOUNT',
		]) {
			expect(step?.env?.[key]).toBe(`\${{ secrets.${key} }}`)
			expect(step?.run).toContain(`--set-from-env-optional ${key}`)
		}
	}
	for (const target of ['kody-runtime', 'kody-jobs']) {
		expect(sync(target)?.run).not.toContain('VAPID_PRIVATE_KEY')
		expect(sync(target)?.env).not.toHaveProperty('VAPID_PRIVATE_KEY')
	}
})

test('preview shares its own VAPID key between origin and platform', () => {
	const step = deploySteps('preview').find((step) =>
		step.run?.includes('PREVIEW_VAPID_PRIVATE_KEY='),
	)
	expect(step?.env).not.toHaveProperty('VAPID_PRIVATE_KEY')
	expect(step?.run).toContain(
		'extra_args+=(--set "VAPID_PRIVATE_KEY=$PREVIEW_VAPID_PRIVATE_KEY")',
	)
	expect(step?.run).toContain('app_extra_args=("${extra_args[@]}"')
	expect(step?.run).toMatch(
		/--name "\$APP_WORKER_NAME".*"\$\{app_extra_args\[@\]\}"/,
	)
	expect(step?.run).toMatch(
		/--name "\$PLATFORM_WORKER_NAME".*"\$\{extra_args\[@\]\}"/,
	)
})

test('archives live origin assets before the optional package-app release', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/deploy.yml', import.meta.url),
		'utf8',
	)
	const steps = Array.from(
		workflow.matchAll(/^      - name: (.+)$/gm),
		([, name]) => name,
	)
	const archive = steps.indexOf('Save deployed production client assets')
	const release = steps.indexOf('Release unrouted package-app Workers')
	expect(archive).toBeGreaterThanOrEqual(0)
	expect(release).toBeGreaterThan(archive)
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
