import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
	classifyPrDeployRehearsalPaths,
	formatGitHubRehearsalOutputs,
	isPrDeployRehearsalPath,
} from './pr-deploy-rehearsal-filter.ts'

test.each([
	'.github/workflows/deploy.yml',
	'.github/workflows/validate.yml',
	'.github/workflows/worker-release-rehearsal.yml',
	'.github/workflows/production-reconcile.yml',
	'.github/actions/setup-validate/action.yml',
	'tools/ci/worker-candidate-stack.ts',
	'tools/ci/worker-release-rehearsal.ts',
	'tools/ci/reconcile-inputs.ts',
	'tools/ci/preview-resources.ts',
	'tools/deploy.ts',
	'tools/node-runtime.ts',
	'tools/origin-worker-config.ts',
	'tools/check-worker-startup-bundles.ts',
	'wrangler-env.ts',
	'patches/wrangler+4.171.0.patch',
	'packages/worker/wrangler.jsonc',
	'packages/platform-worker/wrangler.jsonc',
	'packages/runtime-worker/wrangler.jsonc',
	'packages/jobs-worker/wrangler.jsonc',
	'packages/api-worker/wrangler.jsonc',
	'packages/worker/migrations/0123_example.sql',
	'packages/worker/audit-migrations/0010_example.sql',
	'packages/jobs-worker/migrations/0005_example.sql',
	'tools/migration-ledger/ledger.json',
	'tools/check-migrations.ts',
	'tools/open-pull-request-migration-prefixes.ts',
	'tools/migration-repairs.json',
])('triggers PR deploy rehearsal for %s', (file) => {
	expect(isPrDeployRehearsalPath(file)).toBe(true)
})

test.each([
	'packages/worker/src/app/handlers/home.ts',
	'packages/worker/client/routes/index.tsx',
	'packages/cli/src/index.ts',
	'packages/shared/src/d1-retry.ts',
	'docs/guides/secrets.md',
	'docs/contributing/index.md',
	'e2e/login.spec.ts',
	'tools/ci/worker-candidate-stack.node.test.ts',
	'tools/ci/pr-deploy-rehearsal-filter.node.test.ts',
	'tools/deploy.node.test.ts',
	'packages/mock-servers/cloudflare/wrangler.jsonc',
	'tools/files-spike/wrangler.jsonc',
])('skips PR deploy rehearsal for ordinary or test-only path %s', (file) => {
	expect(isPrDeployRehearsalPath(file)).toBe(false)
})

test('classifies mixed and large path lists cleanly for GITHUB_OUTPUT', () => {
	const ordinary = classifyPrDeployRehearsalPaths([
		'packages/worker/src/index.ts',
		'docs/guides/secrets.md',
	])
	expect(ordinary.required).toBe(false)
	expect(ordinary.matchedPaths).toEqual([])
	expect(formatGitHubRehearsalOutputs(ordinary)).toBe(
		'required=false\nreason=No deploy, CI workflow, wrangler, or migration paths changed\n',
	)

	const mixed = classifyPrDeployRehearsalPaths([
		'packages/worker/src/index.ts',
		'./.github/workflows/deploy.yml',
		'.github/workflows/deploy.yml',
		'packages/worker/wrangler.jsonc',
		'packages/platform-worker/wrangler.jsonc',
		'packages/runtime-worker/wrangler.jsonc',
		'packages/jobs-worker/wrangler.jsonc',
		'packages/worker/migrations/0001_init.sql',
	])
	expect(mixed.required).toBe(true)
	expect(mixed.matchedPaths).toHaveLength(6)
	const output = formatGitHubRehearsalOutputs(mixed)
	expect(output).toContain('required=true\n')
	expect(output).toContain('Matched 6 deploy-rehearsal path(s):')
	expect(output).toContain('(+1 more)')
	expect(output.trim().split('\n')).toHaveLength(2)
})

test('validate.yml gates deploy-path PRs on isolated rehearsal without prod secrets or fork exposure', () => {
	const workflow = readFileSync(
		new URL('../../.github/workflows/validate.yml', import.meta.url),
		'utf8',
	)
	const rehearsalStart = workflow.indexOf('\n  deploy_rehearsal:')
	const validateStart = workflow.indexOf('\n  validate:')
	expect(rehearsalStart).toBeGreaterThan(0)
	expect(validateStart).toBeGreaterThan(rehearsalStart)

	const rehearsalJob = workflow.slice(rehearsalStart, validateStart)
	const validateJob = workflow.slice(validateStart)

	expect(rehearsalJob).toContain('group: worker-release-rehearsal')
	expect(rehearsalJob).toContain('cancel-in-progress: false')
	expect(rehearsalJob).toContain('queue: max')
	expect(rehearsalJob).toContain("needs.static.result == 'success'")
	expect(rehearsalJob).toContain(
		"needs.static.outputs.deploy_rehearsal_required == 'true'",
	)
	expect(rehearsalJob).toContain(
		'github.event.pull_request.head.repo.full_name == github.repository',
	)
	expect(rehearsalJob).toContain(
		'github.event.pull_request.head.repo.fork == false',
	)
	expect(rehearsalJob).toContain("HUSKY: '0'")
	expect(rehearsalJob).toContain('CLOUDFLARE_ENV: preview')
	expect(rehearsalJob).toContain(
		'node tools/ci/worker-release-rehearsal.ts pr .tmp/worker-release',
	)
	expect(rehearsalJob).not.toMatch(/environment:\s*production/)
	expect(rehearsalJob).not.toMatch(
		/CLOUDFLARE_APP_API_TOKEN|CLOUDFLARE_RUNTIME_API_TOKEN|COOKIE_SECRET|SECRET_STORE_KEY|STRIPE_SECRET_KEY|DEPLOY_KODY_API_TOKEN/,
	)

	expect(validateJob).toContain('- deploy_rehearsal')
	expect(validateJob).toContain('GITHUB_PR_IS_FORK:')
})
