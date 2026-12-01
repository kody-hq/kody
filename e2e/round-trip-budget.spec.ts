import { spawnSync } from 'node:child_process'
import path from 'node:path'
import {
	describeOverBudget,
	formatDepthTable,
	measureRouteDepths,
	overBudget,
	readRoutes,
} from '../tools/app-perf/round-trip-budget.ts'
import { expect, test } from './playwright-utils.ts'

const projectRoot = path.resolve(import.meta.dirname, '..')
// Seeded packages have no stored source, which these pages read. Measure them
// with `npm run app-perf -- budget --package` against a real package.
const needsPackageSource = new Set([
	'/@{package}/credentials',
	'/@{package}/triggers',
])

// Every route in tools/app-perf/routes.txt, signed in as an account with about
// 200 packages and 70 jobs, must stay within its sequential round-trip budget.
test('every page stays within its round-trip depth budget on a large account', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(240_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `round-trip-budget-${runId}@example.com`,
		username: `round-trip-budget-${runId}`,
		password: 'round-trip-budget-password',
	})
	const seed = spawnSync(
		process.execPath,
		[
			'tools/app-perf/seed-large-account.ts',
			'--email',
			user.email,
			'--persist-to',
			'.wrangler/state/e2e',
			'--wrangler-env',
			'test',
			'--skip-run-log',
		],
		{ cwd: projectRoot, encoding: 'utf8', stdio: 'pipe' },
	)
	expect(seed.status, `${seed.stdout}\n${seed.stderr}`).toBe(0)
	await login({ email: user.email, password: user.password, mode: 'login' })
	const origin = new URL(baseURL ?? 'http://127.0.0.1:3847').origin
	const cookie = (await page.context().cookies(origin))
		.map(({ name, value }) => `${name}=${value}`)
		.join('; ')
	const results = await measureRouteDepths({
		origin,
		cookie,
		routes: (
			await readRoutes(path.join(projectRoot, 'tools/app-perf/routes.txt'), {
				org: user.username,
				package: `${user.username}/perf-pkg-000`,
			})
		).filter((route) => !needsPackageSource.has(route.pattern)),
	})
	console.log(formatDepthTable(results))
	const over = overBudget(results)
	expect(over, describeOverBudget(over)).toEqual([])
})
