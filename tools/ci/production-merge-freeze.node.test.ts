import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, vi } from 'vitest'
import { shouldFreezeNightly } from './production-merge-freeze.ts'

test('queue freeze lookup fails closed and uses the ref written by CI freeze', () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-merge-freeze-'))
	const remote = join(root, 'remote.git')
	const entry = fileURLToPath(
		new URL('./production-merge-freeze.ts', import.meta.url),
	)
	const git = (...args: Array<string>) =>
		execFileSync('git', args, { cwd: root, stdio: 'pipe' })
	const operation = (name: string) =>
		spawnSync(process.execPath, [entry, name], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_ACTIONS: 'true',
				GITHUB_REF: 'refs/heads/main',
			},
		})
	try {
		git('init', '-q')
		git('init', '--bare', '-q', remote)
		git('remote', 'add', 'origin', remote)
		git(
			'-c',
			'user.name=CI',
			'-c',
			'user.email=ci@example.test',
			'commit',
			'--allow-empty',
			'-m',
			'test freeze',
		)
		expect(operation('check').status).toBe(0)
		expect(operation('set')).toMatchObject({
			status: 0,
			stdout: 'Set the repository merge freeze flag.\n',
		})
		expect(
			git(
				'ls-remote',
				'origin',
				'refs/heads/deploy-state/merge-freeze',
			).toString(),
		).toContain('deploy-state/merge-freeze')
		expect(operation('check')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('Production merges are frozen'),
		})
		git('push', 'origin', ':refs/heads/deploy-state/merge-freeze')
		expect(operation('check').status).toBe(0)
		git('remote', 'set-url', 'origin', join(root, 'missing.git'))
		expect(operation('check')).toMatchObject({
			status: 1,
			stderr: expect.stringContaining('Could not read production state ref'),
		})
	} finally {
		rmSync(root, { force: true, recursive: true })
	}
})

const nightlyEnv = {
	GITHUB_API_URL: 'https://api.github.com',
	GITHUB_REPOSITORY: 'example/project',
	GITHUB_RUN_ID: '42',
	GITHUB_RUN_ATTEMPT: '2',
	GITHUB_TOKEN: 'test-token',
	WINDOWS_ARM_RESULT: 'success',
}
const verdict = {
	name: 'suite / ✅ Validate',
	status: 'completed',
	conclusion: 'success',
}

test('nightly trusts a passing verdict after another job was cancelled', async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(
			Response.json(
				{
					jobs: [
						{
							name: 'suite / Host commands (macOS)',
							status: 'completed',
							conclusion: 'cancelled',
						},
					],
				},
				{
					headers: { link: '<https://api.github.com/jobs?page=2>; rel="next"' },
				},
			),
		)
		.mockResolvedValueOnce(Response.json({ jobs: [verdict] }))
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(false)
	const path =
		'https://api.github.com/repos/example/project/actions/runs/42/attempts/2/jobs?per_page=100&page='
	expect(request.mock.calls.map(([url]) => url)).toEqual([
		path + '1',
		path + '2',
	])
	expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({
		authorization: 'Bearer test-token',
	})
})

const noMacosRunner = {
	name: 'Record nightly macOS runner unavailability',
	status: 'completed',
	conclusion: 'success',
}

test('nightly does not freeze when only the two unassigned macOS pools failed the gate', async () => {
	const request: typeof fetch = async () =>
		Response.json({
			jobs: [
				{
					...verdict,
					conclusion: 'failure',
					steps: [noMacosRunner],
				},
			],
		})
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(false)
	expect(
		await shouldFreezeNightly(
			{ ...nightlyEnv, WINDOWS_ARM_RESULT: 'failure' },
			request,
		),
	).toBe(true)
})

test.each([
	{ ...noMacosRunner, conclusion: 'skipped' },
	{ ...noMacosRunner, conclusion: 'failure' },
	{ ...noMacosRunner, status: 'in_progress' },
	{ ...noMacosRunner, name: 'Unrelated successful step' },
])(
	'nightly freezes without a completed, successful no-runner marker: %j',
	async (step) => {
		const request: typeof fetch = async () =>
			Response.json({
				jobs: [{ ...verdict, conclusion: 'failure', steps: [step] }],
			})
		expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(true)
	},
)

test.each([
	['completed', 'failure'],
	['completed', 'skipped'],
	['completed', 'cancelled'],
	['in_progress', 'success'],
])('nightly freezes when the verdict is %s/%s', async (status, conclusion) => {
	const request: typeof fetch = async () =>
		Response.json({ jobs: [{ ...verdict, status, conclusion }] })
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(true)
})

test('nightly freezes when the exact verdict job is absent', async () => {
	const request: typeof fetch = async () =>
		Response.json({ jobs: [{ ...verdict, name: '✅ Validate' }] })
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(true)
})

test('nightly freezes on HTTP and network errors', async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response(null, { status: 403 }))
		.mockRejectedValueOnce(new Error('Network error'))
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(true)
	expect(await shouldFreezeNightly(nightlyEnv, request)).toBe(true)
})

test('Windows Arm failure freezes without requesting a passing verdict', async () => {
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValue(Response.json({ jobs: [verdict] }))
	expect(
		await shouldFreezeNightly(
			{ ...nightlyEnv, WINDOWS_ARM_RESULT: 'failure' },
			request,
		),
	).toBe(true)
	expect(request).not.toHaveBeenCalled()
})
