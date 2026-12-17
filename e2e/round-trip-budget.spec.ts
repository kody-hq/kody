import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describeChildExit } from '../tools/apply-local-app-migrations.ts'
import { e2ePersistPathForPort } from '../tools/check-stale-local-migrations.ts'
import { runCls } from '../tools/app-perf/cls.ts'
import { requestLabel } from '../tools/app-perf/run.ts'
import {
	describeOverBudget,
	formatDepthTable,
	measureRouteDepths,
	overBudget,
	readRoutes,
} from '../tools/app-perf/round-trip-budget.ts'
import { expect, test } from './playwright-utils.ts'

const projectRoot = path.resolve(import.meta.dirname, '..')

// Every route in tools/app-perf/routes.txt, signed in as an account with about
// 200 packages and 70 jobs, must stay within its sequential round-trip budget.
test('every page stays within its round-trip depth budget on a large account', async ({
	page,
	browser,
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
			e2ePersistPathForPort(),
			'--wrangler-env',
			'test',
			'--skip-run-log',
		],
		{
			cwd: projectRoot,
			encoding: 'utf8',
			// Stream output: Wrangler --file JSON for month-to-date billing
			// outgrows spawnSync maxBuffer (ENOBUFS / status null).
			stdio: ['ignore', 'inherit', 'inherit'],
		},
	)
	expect(seed.status, describeChildExit('seed-large-account', seed)).toBe(0)
	await login({ email: user.email, password: user.password, mode: 'login' })
	const origin = new URL(baseURL ?? 'http://127.0.0.1:3847').origin
	const cookie = (await page.context().cookies(origin))
		.map(({ name, value }) => `${name}=${value}`)
		.join('; ')
	const results = await measureRouteDepths({
		origin,
		cookie,
		routes: await readRoutes(
			path.join(projectRoot, 'tools/app-perf/routes.txt'),
			{
				org: user.username,
				package: `${user.username}/perf-pkg-000`,
			},
		),
	})
	console.log(formatDepthTable(results))
	const over = overBudget(results)
	expect(over, describeOverBudget(over)).toEqual([])

	const args = [
		'--org',
		user.username,
		'--package',
		`${user.username}/perf-pkg-000`,
		'--routes',
		path.join(projectRoot, 'tools/app-perf/cls-ci-routes.txt'),
		'--max',
		'0.01',
	]
	const probe = { origin, browser, readCookie: () => cookie, requestLabel }
	// The stream header only delays optional page sections. Without any
	// streamed sections the normal run would measure the same render twice.
	const forced = await runCls([...args, '--stream'], probe)
	expect(forced.failed, 'CLS with forced streaming').toBe(false)
	if (forced.streamed) {
		const normal = await runCls(args, probe)
		expect(normal.failed, 'CLS with normal rendering').toBe(false)
	}
})
