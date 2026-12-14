import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
	assertLivePackageAppLimiter,
	readLedgerTuple,
	selectRollbackTuple,
} from './production-worker-ledger.ts'

const v1 = '11111111-1111-1111-1111-111111111111'
const v2 = '22222222-2222-2222-2222-222222222222'
const prior = { platform: v1, runtime: v1, origin: v1 }
const latest = { ...prior, origin: v2 }

test('single-worker migrations require every live limiter to match the release flag', () => {
	const platform = {
		className: 'PackageAppRateLimitBucket',
		scriptName: undefined,
	}
	const state = {
		className: 'PackageAppRateLimitBucketV2',
		scriptName: 'kody-app-state',
	}
	expect(() =>
		assertLivePackageAppLimiter('kody-platform', platform, false),
	).not.toThrow()
	expect(() =>
		assertLivePackageAppLimiter(
			'kody-runtime',
			{
				...platform,
				scriptName: 'kody-platform',
			},
			false,
		),
	).not.toThrow()
	expect(() =>
		assertLivePackageAppLimiter('kody-production', state, true),
	).not.toThrow()
	for (const [binding, desired] of [
		[state, false],
		[platform, true],
		[undefined, false],
	] as const) {
		expect(() =>
			assertLivePackageAppLimiter('kody-platform', binding, desired),
		).toThrow('Use a coordinated production Deploy to change limiter targets.')
	}
})

test('rejects malformed and incomplete production tuples', () => {
	expect(readLedgerTuple(prior)).toEqual(prior)
	expect(() => readLedgerTuple({ origin: v1 })).toThrow(
		'Invalid Worker version',
	)
	expect(() => readLedgerTuple({ ...prior, origin: '--yes' })).toThrow(
		'Invalid Worker version',
	)
})

test('selects the newest verified tuple that is not already serving', () => {
	expect(selectRollbackTuple([latest, prior], latest)).toEqual(prior)
	expect(
		selectRollbackTuple([latest, prior], { ...latest, platform: v2 }),
	).toEqual(latest)
	expect(selectRollbackTuple([latest], latest)).toBeUndefined()
})

test('production operations require typed confirmation and repository maintain or admin permission', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	expect(workflow).toContain('inputs.operation == inputs.confirmation')
	expect(workflow).toContain('environment: production\n')
	expect(workflow).toContain('secrets.CLOUDFLARE_API_TOKEN')
	expect(workflow).toContain('/collaborators/$encoded_actor/permission')
	expect(workflow).toContain(
		'.role_name == "maintain" or .role_name == "admin"',
	)
	expect(workflow.indexOf('Authorize production operation')).toBeLessThan(
		workflow.indexOf('actions/checkout'),
	)
	expect(workflow).toContain(
		'node tools/ci/production-worker-ledger.ts rollback',
	)
	expect(workflow).toMatch(
		/migrate-runtime\|migrate-platform\)\s+node tools\/ci\/production-worker-ledger\.ts check-package-app-limiter/,
	)
	expect(workflow.indexOf('check-package-app-limiter')).toBeLessThan(
		workflow.indexOf('production-resources.ts ensure'),
	)
})

test('approved bootstrap and migrations pass only option pairs to config generators', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	const lines = workflow.replaceAll(/\\\n\s*/g, ' ').split('\n')
	for (const worker of ['runtime', 'platform']) {
		const command = lines.find((line) =>
			line
				.trimStart()
				.startsWith(`node tools/ci/${worker}-worker-config.ts generate `),
		)
		expect(command).toBeDefined()
		expect(command?.split(' | ')[0]).toMatch(/ generate(?: +--[\w-]+ +\S+)+$/)
	}
})

test('the wildcard operations use the route helper and not the deployment steps', () => {
	const workflow = readFileSync(
		new URL(
			'../../.github/workflows/production-worker-operations.yml',
			import.meta.url,
		),
		'utf8',
	)
	expect(workflow).toContain('group: deploy-production')
	expect(workflow).toContain('inputs.operation == inputs.confirmation')
	const [, routeStep = ''] = workflow.split(
		'Switch the production package-app wildcard',
	)
	expect(
		routeStep.split('Generate reviewed production Worker configurations')[0],
	).toMatch(
		/inputs\.operation == 'route-package-app-front'[\s\S]*inputs\.operation ==\s+'rollback-package-app-front-route'[\s\S]*node tools\/ci\/package-app-wildcard-route\.ts/,
	)
	expect(
		workflow.match(
			/inputs\.operation == 'bootstrap' \|\| inputs\.operation ==\s+'migrate-runtime' \|\| inputs\.operation == 'migrate-platform'/g,
		),
	).toHaveLength(2)
})

test('fresh topology links jobs after the bootstrap origin but before the final origin', () => {
	const bootstrap =
		readFileSync(
			new URL(
				'../../.github/workflows/production-worker-operations.yml',
				import.meta.url,
			),
			'utf8',
		)
			.split('            bootstrap)')[1]
			?.split(';;')[0] ?? ''
	expect(bootstrap).toMatch(
		/deploy kody-production "\$ORIGIN_BOOTSTRAP_CONFIG"[\s\S]*deploy kody-jobs "\$jobs_config"[\s\S]*deploy kody-production "\$ORIGIN_CONFIG"/,
	)
})
