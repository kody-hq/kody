import { execFileSync, spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import {
	checkMigrationFilenameReferences,
	checkMigrationFilenames,
	checkMigrationLedger,
	checkMigrationsDirectory,
	checkNewMigrationOwnerColumnNames,
	checkRepositoryMigrationFilenameReferences,
	collectMigrationFilenameReferences,
	expectedMigrationBaselineSha256,
	formatMigrationPrefix,
	formatOpenPullRequestMigrationAdvisory,
	getMaxMigrationPrefix,
	getNextMigrationPrefix,
	hashMigrationContent,
	isPlaceholderMigrationFilename,
	ownerColumnNamingEnforcementStartPrefix,
	parseMigrationFilename,
	readMainlineMigrationFilenames,
	readMigrationLedger,
	mustYieldMigrationPrefix,
	shouldEnforceOpenPullRequestOverlaps,
	suggestFreeMigrationPrefix,
	resolveTrustedMigrationBase,
	type MigrationLedgerEntry,
	type TrustedMigrationHistory,
} from './check-migrations.ts'

function withoutInheritedGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([key]) => !key.startsWith('GIT_')),
	)
}

const uniqueMigrations = [
	'0001-init.sql',
	'0002-chat-threads.sql',
	'0075-stable-user-id-not-null.sql',
	'0077-drop-email-raw-mime-inline.sql',
] as const

function expectErrorsMention(
	errors: ReadonlyArray<string>,
	needles: ReadonlyArray<string>,
) {
	expect(
		needles.filter((needle) => !errors.some((error) => error.includes(needle))),
	).toEqual([])
}

// Runs the live checkMigrationsDirectory() path, including the repository scan.
test(
	'migration filename helpers parse, score prefixes, and accept unique plus grandfathered pairs',
	{ timeout: 30_000 },
	async () => {
		const parseCases: Array<
			[string, ReturnType<typeof parseMigrationFilename>]
		> = [
			['0001-init.sql', { prefix: '0001', description: 'init' }],
			[
				'0075-stable-user-id-not-null.sql',
				{ prefix: '0075', description: 'stable-user-id-not-null' },
			],
			...[
				'1-init.sql',
				'0001_init.sql',
				'0001-Init.sql',
				'0001-init-.sql',
				'0001-.sql',
				'0001-init.SQL',
				'readme.md',
				'0001-init.sql.bak',
			].map((filename): [string, null] => [filename, null]),
		]
		expect(
			parseCases.map(([filename]) => [
				filename,
				parseMigrationFilename(filename),
			]),
		).toEqual(parseCases)

		const filenamesWithGap = [
			'0001-init.sql',
			'0038-backfill-usernames.sql',
			// Gap at 0039 is intentional and must not be treated as an error.
			'0040-drop-source-rescue-events.sql',
			'0075-stable-user-id-not-null.sql',
		]
		expect(getMaxMigrationPrefix(filenamesWithGap)).toBe(75)
		expect(getNextMigrationPrefix(filenamesWithGap)).toBe('0076')
		expect(formatMigrationPrefix(76)).toBe('0076')
		expect(formatMigrationPrefix(1)).toBe('0001')
		expect(getNextMigrationPrefix([])).toBe('0001')
		expect(
			getNextMigrationPrefix([...filenamesWithGap, '9999-BadName.sql']),
		).toBe('0076')

		expect(checkMigrationFilenames(filenamesWithGap)).toMatchObject({
			ok: true,
			errors: [],
			nextPrefix: '0076',
		})
		expect(checkMigrationFilenames([...uniqueMigrations])).toMatchObject({
			ok: true,
			errors: [],
			nextPrefix: '0078',
			maxPrefix: 77,
		})

		const live = await checkMigrationsDirectory()
		expect(live.ok).toBe(true)
		expect(live.errors).toEqual([])
		expect(live.nextPrefix).toMatch(/^\d{4}$/)
	},
)

test('migration ledger rejects historical mutation and lower-prefix additions while accepting monotonic additions', async () => {
	const ledger = await readMigrationLedger()
	const baselineFiles = ledger.migrations.map((entry) => ({ ...entry }))
	const trustedHistory: TrustedMigrationHistory = {
		ref: 'trusted-base',
		files: baselineFiles,
		ledgerEntries: baselineFiles,
		ledgerBaselineSha256: expectedMigrationBaselineSha256,
	}
	const squashed = '0001-squashed-init.sql'
	const withSquashed = (patch: Partial<MigrationLedgerEntry> | null) =>
		checkMigrationLedger(
			baselineFiles.flatMap((entry) =>
				entry.filename !== squashed
					? [entry]
					: patch
						? [{ ...entry, ...patch }]
						: [],
			),
			ledger,
			trustedHistory,
		)
	const withAddition = (addition: MigrationLedgerEntry) => {
		const nextLedger = structuredClone(ledger)
		nextLedger.migrations.push(addition)
		return checkMigrationLedger(
			[...baselineFiles, addition],
			nextLedger,
			trustedHistory,
		)
	}

	const baseline = checkMigrationLedger(baselineFiles, ledger, trustedHistory)
	expect(baseline).toMatchObject({ ok: true, errors: [] })

	const rejections: Array<
		[ReturnType<typeof checkMigrationLedger>, Array<string>]
	> = [
		[withSquashed({ sha256: '0'.repeat(64) }), [squashed, 'modified']],
		[withSquashed(null), [squashed, 'missing', 'cannot be deleted or renamed']],
		[
			withSquashed({ filename: '0001-renamed.sql' }),
			[
				squashed,
				'missing',
				'0001-renamed.sql',
				'has no ledger entry',
				'tools/migration-ledger/0001-renamed.sql.sha256',
			],
		],
		[
			withAddition({ filename: '0001-too-low.sql', sha256: '1'.repeat(64) }),
			['0001-too-low.sql', 'at or below frozen baseline maximum 0001'],
		],
	]
	for (const [result, mentions] of rejections) {
		expect(result.ok).toBe(false)
		expectErrorsMention(result.errors, mentions)
	}

	expect(
		withAddition({
			filename: `${baseline.nextPrefix}-normal-addition.sql`,
			sha256: '2'.repeat(64),
		}),
	).toMatchObject({
		ok: true,
		errors: [],
		nextPrefix: String(baseline.maxPrefix + 2).padStart(4, '0'),
		maxPrefix: baseline.maxPrefix + 1,
	})
})

test('trusted history rejects a migration and ledger digest co-edit', async () => {
	const ledger = await readMigrationLedger()
	const bootstrapFiles = ledger.migrations.map((entry) => ({ ...entry }))
	const historicalEntry = {
		filename: '0095-historical.sql',
		sha256: hashMigrationContent('SELECT 1;\n'),
	}
	const trustedHistory: TrustedMigrationHistory = {
		ref: 'trusted-base-with-0095',
		files: [...bootstrapFiles, historicalEntry],
		ledgerEntries: [...bootstrapFiles, historicalEntry],
		ledgerBaselineSha256: expectedMigrationBaselineSha256,
	}
	const editedEntry = {
		...historicalEntry,
		sha256: hashMigrationContent('SELECT 2;\n'),
	}
	const editedLedger = structuredClone(ledger)
	editedLedger.migrations.push(editedEntry)

	const result = checkMigrationLedger(
		[...bootstrapFiles, editedEntry],
		editedLedger,
		trustedHistory,
	)
	expect(result.ok).toBe(false)
	expectErrorsMention(result.errors, [
		'0095-historical.sql',
		'Historical ledger entries cannot be edited',
		'differs from trusted history',
		'Migration and ledger digests cannot be changed together',
	])

	const withoutTrustedBase = checkMigrationLedger(
		[...bootstrapFiles, editedEntry],
		editedLedger,
	)
	expect(withoutTrustedBase.ok).toBe(false)
	expectErrorsMention(withoutTrustedBase.errors, [
		'no trusted Git base is available',
		'Fetch origin/main history',
	])
})

test('trusted history allows a listed migration-repairs digest rewrite', async () => {
	const ledger = await readMigrationLedger()
	const bootstrapFiles = ledger.migrations.map((entry) => ({ ...entry }))
	const historicalEntry = {
		filename: '9999-repairable.sql',
		sha256: hashMigrationContent('SELECT 1;\n'),
	}
	const trustedHistory: TrustedMigrationHistory = {
		ref: 'trusted-base-with-9999',
		files: [...bootstrapFiles, historicalEntry],
		ledgerEntries: [...bootstrapFiles, historicalEntry],
		ledgerBaselineSha256: expectedMigrationBaselineSha256,
	}
	const repairedEntry = {
		...historicalEntry,
		sha256: hashMigrationContent('SELECT 2;\n'),
	}
	const repairedLedger = structuredClone(ledger)
	repairedLedger.migrations.push(repairedEntry)

	const withoutRepair = checkMigrationLedger(
		[...bootstrapFiles, repairedEntry],
		repairedLedger,
		trustedHistory,
	)
	expect(withoutRepair.ok).toBe(false)

	const withRepair = checkMigrationLedger(
		[...bootstrapFiles, repairedEntry],
		repairedLedger,
		trustedHistory,
		[
			{
				filename: historicalEntry.filename,
				fromSha256: historicalEntry.sha256,
				toSha256: repairedEntry.sha256,
				reason: 'rolled back before d1_migrations recorded the file',
			},
		],
	)
	expect(withRepair.ok).toBe(true)

	const wrongDestination = checkMigrationLedger(
		[...bootstrapFiles, repairedEntry],
		repairedLedger,
		trustedHistory,
		[
			{
				filename: historicalEntry.filename,
				fromSha256: historicalEntry.sha256,
				toSha256: hashMigrationContent('SELECT 3;\n'),
				reason: 'rolled back before d1_migrations recorded the file',
			},
		],
	)
	expect(wrongDestination.ok).toBe(false)
})

test('migration text and bytes handle one leading UTF-8 BOM and line endings alike', () => {
	for (const sql of [
		'\uFEFFSELECT 1;\r\n',
		'\uFEFF\uFEFFSELECT 1;',
		"SELECT '\uFEFF';",
	])
		expect(hashMigrationContent(sql)).toBe(
			hashMigrationContent(Buffer.from(sql)),
		)
	expect(hashMigrationContent('\uFEFFSELECT 1;')).toBe(
		hashMigrationContent('SELECT 1;'),
	)
	expect(hashMigrationContent('CREATE TABLE example (id TEXT);\r\n')).toBe(
		hashMigrationContent('CREATE TABLE example (id TEXT);\n'),
	)
	expect(hashMigrationContent('line one\r\nline two\r\n')).toBe(
		hashMigrationContent('line one\nline two\n'),
	)
})

test('trusted migration base resolves the PR base, push before, merge base, or first parent without accepting HEAD', async () => {
	const head = { 'rev-parse HEAD^{commit}': 'head' }
	const onMain = {
		...head,
		'merge-base HEAD origin/main': 'head',
		'merge-base HEAD main': 'head',
	}
	const cases: Array<{
		name: string
		env: NodeJS.ProcessEnv
		responses: Record<string, string | null>
		expected: string | null
	}> = [
		{
			name: 'pull request base SHA',
			env: { MIGRATION_VALIDATION_BASE: 'pr-base', GITHUB_BASE_REF: 'main' },
			responses: { ...head, 'rev-parse pr-base^{commit}': 'pr-base-sha' },
			expected: 'pr-base-sha',
		},
		{
			name: 'main push before SHA',
			env: { MIGRATION_VALIDATION_BASE: 'push-before' },
			responses: { ...head, 'rev-parse push-before^{commit}': 'before-sha' },
			expected: 'before-sha',
		},
		{
			name: 'local feature branch merge base',
			env: {},
			responses: { ...head, 'merge-base HEAD origin/main': 'branch-base' },
			expected: 'branch-base',
		},
		{
			name: 'main or detached checkout first parent',
			env: {},
			responses: { ...onMain, 'rev-parse HEAD^1': 'parent-sha' },
			expected: 'parent-sha',
		},
		{
			name: 'depth-one detached cloud checkout',
			env: {},
			responses: { ...onMain, 'rev-parse HEAD^1': null },
			expected: null,
		},
	]
	const resolved = []
	for (const { name, env, responses } of cases) {
		resolved.push({
			name,
			expected: await resolveTrustedMigrationBase({
				env,
				git: async (args) => responses[args.join(' ')] ?? null,
			}),
		})
	}
	expect(resolved).toEqual(
		cases.map(({ name, expected }) => ({ name, expected })),
	)
})

test('mainline migration filenames come from the base ref, not the trusted base', async () => {
	const listings: Record<string, string> = {
		'ls-tree --name-only origin/release:packages/worker/migrations':
			'0001-a.sql\n0002-b.sql',
		'ls-tree --name-only origin/main:packages/worker/migrations':
			'0001-a.sql\n0002-b.sql\n0003-c.sql\nREADME.md',
	}
	const git = async (args: ReadonlyArray<string>) =>
		listings[args.join(' ')] ?? null
	expect({
		pullRequestBase: await readMainlineMigrationFilenames({
			env: { GITHUB_BASE_REF: 'release' },
			git,
		}),
		local: await readMainlineMigrationFilenames({ env: {}, git }),
		noMainline: await readMainlineMigrationFilenames({
			env: {},
			git: async () => null,
		}),
	}).toEqual({
		pullRequestBase: ['0001-a.sql', '0002-b.sql'],
		local: ['0001-a.sql', '0002-b.sql', '0003-c.sql'],
		noMainline: [],
	})
})

test('trusted history preserves byte boundaries and duplicate blobs in a batch larger than 1 MiB', async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'kody-migration-batch-'))
	const options = {
		cwd: root,
		env: withoutInheritedGitEnv(process.env),
		encoding: 'utf8',
	} as const
	const dir = path.join(root, 'packages/worker/migrations')
	const large = '-- ' + 'é'.repeat(270_000) + "\r\nSELECT '雪';"
	const migrations = [
		['0001-first.sql', large],
		['0002-empty.sql', ''],
		['0003-repeat.sql', large],
		['0004-last.sql', '\uFEFFSELECT 1;\n\n'],
	] as const
	try {
		await mkdir(dir, { recursive: true })
		for (const [name, sql] of migrations)
			await writeFile(path.join(dir, name), sql)
		await writeFile(path.join(dir, 'README.md'), 'Ignored')
		execFileSync('git', ['init', '-q'], options)
		execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '.'], options)
		const tree = execFileSync('git', ['write-tree'], options).trim()
		await writeFile(path.join(dir, '0004-last.sql'), 'uncommitted change')
		const checker = new URL('./check-migrations.ts', import.meta.url).href
		const result = execFileSync(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`import { readTrustedMigrationHistory } from ${JSON.stringify(checker)}
			const history = await readTrustedMigrationHistory(process.argv[1])
			console.log(JSON.stringify(history.files))`,
				tree,
			],
			options,
		)
		expect(JSON.parse(result)).toEqual(
			migrations.map(([filename, sql]) => ({
				filename,
				sha256: hashMigrationContent(Buffer.from(sql)),
			})),
		)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

// Bootstraps a real temp git repo and spawns the checker script, which can
// exceed the default test timeout on loaded local machines.
test(
	'runtime main validation rejects a historical migration and ledger co-edit',
	{ timeout: 30_000 },
	async () => {
		const tempRoot = await mkdtemp(
			path.join(os.tmpdir(), 'kody-migration-main-'),
		)
		const checkerPath = fileURLToPath(
			new URL('./check-migrations.ts', import.meta.url),
		)
		// Husky exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE into hook
		// processes. Without stripping them, `git init` and `git add` here
		// would target the real repository instead of the scratch one.
		const scratchGitEnv = withoutInheritedGitEnv(process.env)
		const runGit = (...args: Array<string>) =>
			execFileSync('git', args, {
				cwd: tempRoot,
				encoding: 'utf8',
				stdio: 'pipe',
				env: scratchGitEnv,
			})
		const migrationPath = path.join(
			tempRoot,
			'packages/worker/migrations/0091-future.sql',
		)
		const ledgerDir = path.join(tempRoot, 'tools/migration-ledger')
		const commitMigration = async (sql: string, message: string) => {
			await writeFile(migrationPath, sql)
			await writeFile(
				path.join(ledgerDir, '0091-future.sql.sha256'),
				`${hashMigrationContent(sql)}\n`,
			)
			runGit('add', '.')
			runGit('commit', '-m', message)
		}

		try {
			await cp(
				'packages/worker/migrations',
				path.join(tempRoot, 'packages/worker/migrations'),
				{ recursive: true },
			)
			await cp('tools/migration-ledger', ledgerDir, { recursive: true })
			runGit('init', '-b', 'main')
			runGit('config', 'maintenance.auto', 'false')
			runGit('config', 'user.name', 'Migration Test')
			runGit('config', 'user.email', 'migration-test@example.com')
			runGit('add', '.')
			runGit('commit', '-m', 'bootstrap')

			await commitMigration('SELECT 1;\n', 'land migration')
			await commitMigration('SELECT 2;\n', 'co-edit migration and ledger')

			const result = spawnSync(process.execPath, [checkerPath], {
				cwd: tempRoot,
				encoding: 'utf8',
				env: {
					...scratchGitEnv,
					GITHUB_BASE_REF: '',
					GITHUB_REF_NAME: 'main',
					MIGRATION_VALIDATION_BASE: '',
					GH_TOKEN: '',
					GITHUB_TOKEN: '',
					GITHUB_REPOSITORY: '',
				},
			})
			expect(result.status).toBe(1)
			expect(result.stderr).toContain('0091-future.sql')
			expect(result.stderr).toContain(
				'Historical ledger entries cannot be edited',
			)
			expect(result.stderr).toContain('differs from trusted history')
			expect(result.stderr).not.toContain('prefix scan')
		} finally {
			await rm(tempRoot, { recursive: true, force: true })
		}
	},
)

test('migrations:check flags docs and source references to missing migration filenames', () => {
	expect(
		isPlaceholderMigrationFilename('0074-platform-oauth-app-visibility.sql'),
	).toBe(false)
	expect(
		collectMigrationFilenameReferences(
			'See 0075-platform-oauth-app-visibility.sql and 0075-platform-oauth-app-visibility.sql again.',
		),
	).toEqual(['0075-platform-oauth-app-visibility.sql'])

	const knownFilenames = new Set([
		'0001-squashed-init.sql',
		'0075-platform-oauth-app-visibility.sql',
		'0001-jobs-init.sql',
		'0001-audit-events.sql',
	])
	expect(
		checkMigrationFilenameReferences({
			knownFilenames,
			files: [
				{
					path: 'docs/contributing/setup/migrations.md',
					content:
						'Use the next free prefix (for example, 0076-my-change.sql).',
				},
				{
					path: 'docs/contributing/architecture/integrations.md',
					content:
						'Visibility lives in 0075-platform-oauth-app-visibility.sql.',
				},
				{
					path: 'docs/contributing/architecture/data-storage.md',
					content:
						'Jobs schema is packages/jobs-worker/migrations/0001-jobs-init.sql.',
				},
			],
		}),
	).toEqual([])
	expect(
		checkMigrationFilenameReferences({
			knownFilenames,
			files: [
				{
					path: 'docs/contributing/decisions/0002-data-placement.md',
					content:
						'RunLog dropped D1 rows in 0112-drop-package-invocations.sql.',
				},
				{
					path: 'docs/contributing/architecture/integrations.md',
					content:
						'Visibility lives in 0074-platform-oauth-app-visibility.sql.',
				},
				{
					path: 'packages/worker/src/integrations/platform-apps.node.test.ts',
					content:
						"const visibilityMigration = '0074-platform-oauth-app-visibility.sql'",
				},
				{
					path: 'packages/worker/src/app/note.tsx',
					content:
						"const visibilityMigration = '0074-platform-oauth-app-visibility.sql'",
				},
			],
		}),
	).toEqual([
		'docs/contributing/architecture/integrations.md references migration "0074-platform-oauth-app-visibility.sql", which is not in packages/worker/migrations (or jobs/audit migration directories). After a renumber, update the reference to the current filename.',
		'packages/worker/src/integrations/platform-apps.node.test.ts references migration "0074-platform-oauth-app-visibility.sql", which is not in packages/worker/migrations (or jobs/audit migration directories). After a renumber, update the reference to the current filename.',
		'packages/worker/src/app/note.tsx references migration "0074-platform-oauth-app-visibility.sql", which is not in packages/worker/migrations (or jobs/audit migration directories). After a renumber, update the reference to the current filename.',
	])
})

test('migrations:check walks tsx files when scanning the repository', async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'migration-tsx-refs-'))
	const srcDir = path.join(tempRoot, 'packages', 'worker', 'src')
	const migrationsDir = path.join(tempRoot, 'packages', 'worker', 'migrations')
	try {
		await mkdir(srcDir, { recursive: true })
		await mkdir(migrationsDir, { recursive: true })
		await writeFile(path.join(migrationsDir, '0001-squashed-init.sql'), '--\n')
		await writeFile(
			path.join(srcDir, 'note.tsx'),
			"const visibilityMigration = '0074-platform-oauth-app-visibility.sql'\n",
		)
		const errors = await checkRepositoryMigrationFilenameReferences(tempRoot)
		expect(
			errors.filter((error) => error.includes('packages/worker/src/note.tsx')),
		).toEqual([
			'packages/worker/src/note.tsx references migration "0074-platform-oauth-app-visibility.sql", which is not in packages/worker/migrations (or jobs/audit migration directories). After a renumber, update the reference to the current filename.',
		])
	} finally {
		await rm(tempRoot, { recursive: true, force: true })
	}
})

test('checkMigrationFilenames rejects malformed names, ordinary duplicates, and non-allowlisted prefix reuse', () => {
	const cases = [
		{
			filenames: ['0002-BadName.sql', 'notes.txt'],
			errorCount: 2,
			mentions: ['0002-BadName.sql', 'notes.txt'],
		},
		{
			filenames: [
				'0024-repo-sessions-and-source-columns.sql',
				'0024-extra-change.sql',
			],
			errorCount: 1,
			mentions: [
				'0024',
				'0024-extra-change.sql',
				'0024-repo-sessions-and-source-columns.sql',
			],
		},
		// The 2026-08-04 migration squash retired the grandfathered pairs, so a
		// formerly allowlisted pair is rejected like any other duplicate prefix.
		{
			filenames: [
				'0009-secret-allowed-hosts.sql',
				'0009-ui-artifact-parameters.sql',
			],
			errorCount: 1,
			mentions: [
				'0009',
				'0009-secret-allowed-hosts.sql',
				'0009-ui-artifact-parameters.sql',
			],
		},
	]
	for (const { filenames, errorCount, mentions } of cases) {
		const result = checkMigrationFilenames([
			'0001-init.sql',
			...filenames,
			'0075-stable-user-id-not-null.sql',
		])
		expect(result).toMatchObject({ ok: false, nextPrefix: '0076' })
		expect(result.errors).toHaveLength(errorCount)
		expectErrorsMention(result.errors, mentions)
		expect(result.errors.join('\n')).not.toMatch(/grandfathered/i)
	}
})

test('the next free prefix skips open-PR claims and still allows gaps', () => {
	expect(
		suggestFreeMigrationPrefix({
			nextPrefix: '0098',
			claimedPrefixes: [],
		}),
	).toBe('0098')
	expect(
		suggestFreeMigrationPrefix({
			nextPrefix: '0098',
			claimedPrefixes: ['0097', '0098', '0100', 'not-a-prefix'],
		}),
	).toBe('0099')
	expect(
		suggestFreeMigrationPrefix({ nextPrefix: '98', claimedPrefixes: [] }),
	).toBeNull()
	expect(
		suggestFreeMigrationPrefix({
			nextPrefix: '9999',
			claimedPrefixes: ['9999'],
		}),
	).toBeNull()
	expect(
		formatOpenPullRequestMigrationAdvisory({
			migrationsDir: 'packages/worker/migrations',
			localFilenames: ['9999-final.sql'],
			localNextPrefix: '10000',
			scan: { status: 'ok', claims: [] },
		}),
	).toEqual({
		suggestedPrefix: '10000',
		lines: [],
		warning:
			'No free 4-digit migration prefix remains. The ledger result is unchanged.',
		overlaps: [],
		blockingOverlaps: [],
	})

	const migrationsDir = 'packages/worker/migrations'
	const localFilenames = ['0001-squashed-init.sql', '0097-already.sql']
	expect(
		formatOpenPullRequestMigrationAdvisory({
			migrationsDir,
			localFilenames,
			localNextPrefix: '0098',
			scan: { status: 'skipped', reason: 'no-token' },
		}),
	).toEqual({
		suggestedPrefix: '0098',
		lines: [],
		warning: null,
		overlaps: [],
		blockingOverlaps: [],
	})
	expect(
		formatOpenPullRequestMigrationAdvisory({
			migrationsDir,
			localFilenames,
			localNextPrefix: '0098',
			scan: { status: 'skipped', reason: 'no-repository' },
		}).warning,
	).toBeNull()

	const unauthorized = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames,
		localNextPrefix: '0098',
		scan: {
			status: 'skipped',
			reason: 'unauthorized',
			detail: 'GitHub API GET /repos/kody-hq/kody/pulls failed (401)',
		},
	})
	expect(unauthorized.suggestedPrefix).toBe('0098')
	expect(unauthorized.lines).toEqual([])
	expect(unauthorized.overlaps).toEqual([])
	expect(unauthorized.warning).toContain('failed (401)')

	const claimed = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames,
		localNextPrefix: '0098',
		scan: {
			status: 'ok',
			claims: [
				{
					number: 3220,
					filenames: [
						`${migrationsDir}/0098-usage.sql`,
						`${migrationsDir}/0097-Bad.sql`,
					],
				},
				{
					number: 3219,
					filenames: [`${migrationsDir}/0097-contract.sql`],
				},
				{
					number: 3242,
					filenames: [`${migrationsDir}/0097-oauth.sql`],
				},
				{
					number: 3238,
					filenames: [`${migrationsDir}/0100-daily.sql`],
				},
			],
		},
	})
	expect(claimed.warning).toBeNull()
	expect(claimed.suggestedPrefix).toBe('0099')
	expect(claimed.overlaps).toEqual([
		{ prefix: '0097', pullNumbers: [3219, 3242] },
	])
	expect(claimed.lines).toEqual([
		`Open pull requests claim migration prefixes in ${migrationsDir}:`,
		'  0097: #3219, #3242',
		'  0098: #3220',
		'  0100: #3238',
		'This checkout uses prefixes also claimed by open pull requests:',
		'  0097: #3219, #3242',
		'Rename to the next free prefix 0099 (for example, 0099-your-change.sql) before merging.',
		'Next prefix free of this checkout and those claims: 0099.',
	])
})

test('open PR claims cannot require renaming shipped migrations but still block new collisions', () => {
	const migrationsDir = 'packages/worker/migrations'
	const scan = {
		status: 'ok' as const,
		claims: [
			{
				number: 3768,
				filenames: [
					`${migrationsDir}/0142-other.sql`,
					`${migrationsDir}/0143-other.sql`,
				],
			},
		],
	}
	const input = {
		migrationsDir,
		localFilenames: ['0142-users-personal-org-id.sql', '0143-new-change.sql'],
		trustedFilenames: ['0142-users-personal-org-id.sql'],
		localNextPrefix: '0144',
		scan,
	}
	const result = formatOpenPullRequestMigrationAdvisory(input)
	expect(result.overlaps).toEqual([{ prefix: '0143', pullNumbers: [3768] }])
	expect(
		formatOpenPullRequestMigrationAdvisory({
			...input,
			localFilenames: input.trustedFilenames,
		}).overlaps,
	).toEqual([])
	// Only exact trusted filenames qualify, never every file with a shipped prefix.
	expect(
		formatOpenPullRequestMigrationAdvisory({
			...input,
			localFilenames: ['0142-different-new-file.sql'],
		}).overlaps,
	).toEqual([{ prefix: '0142', pullNumbers: [3768] }])
	// Without trusted history the check remains conservative.
	expect(
		formatOpenPullRequestMigrationAdvisory({
			...input,
			trustedFilenames: undefined,
		}).overlaps,
	).toHaveLength(2)
})

test('open-PR prefix overlaps fail only pull request checks', () => {
	expect(shouldEnforceOpenPullRequestOverlaps({})).toBe(true)
	expect(
		shouldEnforceOpenPullRequestOverlaps({ GITHUB_EVENT_NAME: 'pull_request' }),
	).toBe(true)
	expect(
		shouldEnforceOpenPullRequestOverlaps({
			GITHUB_EVENT_NAME: 'pull_request_target',
		}),
	).toBe(true)
	expect(
		shouldEnforceOpenPullRequestOverlaps({ GITHUB_EVENT_NAME: 'push' }),
	).toBe(false)
	expect(
		shouldEnforceOpenPullRequestOverlaps({
			GITHUB_EVENT_NAME: 'workflow_dispatch',
		}),
	).toBe(false)
})

test('the lowest-numbered open pull request keeps a contested prefix', () => {
	const group = { prefix: '0162', pullNumbers: [3985] }
	// #3992 collides with lower #3985: #3992 yields.
	expect(
		mustYieldMigrationPrefix({
			group,
			currentPullNumber: 3992,
			isBaseBranchCheckout: false,
		}),
	).toBe(true)
	// #3985 collides only with higher #3992: #3985 keeps the prefix.
	expect(
		mustYieldMigrationPrefix({
			group: { prefix: '0162', pullNumbers: [3992] },
			currentPullNumber: 3985,
			isBaseBranchCheckout: false,
		}),
	).toBe(false)
	// Unknown PR number stays conservative.
	expect(
		mustYieldMigrationPrefix({
			group,
			currentPullNumber: null,
			isBaseBranchCheckout: false,
		}),
	).toBe(true)
	// main already shipped it: never yields.
	expect(
		mustYieldMigrationPrefix({
			group,
			currentPullNumber: null,
			isBaseBranchCheckout: true,
		}),
	).toBe(false)
})

test('only the higher-numbered side of a prefix collision must renumber', () => {
	const migrationsDir = 'packages/worker/migrations'
	const localFilenames = ['0161-shipped.sql', '0162-mine.sql']
	const trustedFilenames = ['0161-shipped.sql']

	const higher = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames,
		trustedFilenames,
		localNextPrefix: '0163',
		currentPullNumber: 3992,
		scan: {
			status: 'ok',
			claims: [{ number: 3985, filenames: [`${migrationsDir}/0162-a.sql`] }],
		},
	})
	expect(higher.overlaps).toEqual([{ prefix: '0162', pullNumbers: [3985] }])
	expect(higher.blockingOverlaps).toEqual(higher.overlaps)
	expect(higher.suggestedPrefix).toBe('0163')
	expect(higher.lines).toContain(
		'Rename to the next free prefix 0163 (for example, 0163-your-change.sql) before merging.',
	)
	expect(higher.lines).toContain(
		'The lowest-numbered open pull request keeps a contested prefix, so #3992 renumbers.',
	)

	const lower = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames,
		trustedFilenames,
		localNextPrefix: '0163',
		currentPullNumber: 3985,
		scan: {
			status: 'ok',
			claims: [{ number: 3992, filenames: [`${migrationsDir}/0162-b.sql`] }],
		},
	})
	expect(lower.overlaps).toEqual([{ prefix: '0162', pullNumbers: [3992] }])
	expect(lower.blockingOverlaps).toEqual([])
	expect(lower.lines.join('\n')).not.toContain('Rename to the next free prefix')
	expect(lower.lines).toContain('  0162: #3992')
	expect(lower.lines.join('\n')).toContain('these pull requests must renumber')
})

test('several pull requests leaving one prefix get distinct suggestions', () => {
	const migrationsDir = 'packages/worker/migrations'
	const claims = [
		{ number: 3985, filenames: [`${migrationsDir}/0162-a.sql`] },
		{ number: 3992, filenames: [`${migrationsDir}/0162-b.sql`] },
		{ number: 3994, filenames: [`${migrationsDir}/0162-c.sql`] },
	]
	function suggestionFor(currentPullNumber: number) {
		return formatOpenPullRequestMigrationAdvisory({
			migrationsDir,
			localFilenames: ['0162-mine.sql'],
			localNextPrefix: '0163',
			currentPullNumber,
			scan: {
				status: 'ok',
				claims: claims.filter((claim) => claim.number !== currentPullNumber),
			},
		})
	}
	expect(suggestionFor(3985).blockingOverlaps).toEqual([])
	expect(suggestionFor(3992).suggestedPrefix).toBe('0163')
	expect(suggestionFor(3994).suggestedPrefix).toBe('0164')
	expect(
		suggestFreeMigrationPrefix({
			nextPrefix: '0163',
			claimedPrefixes: ['0164'],
			rank: 2,
		}),
	).toBe('0165')
})

test('a push to main reports open-PR overlaps without yielding them', () => {
	const migrationsDir = 'packages/worker/migrations'
	// The push's pre-merge base does not contain the just-merged 0167 file.
	const advisory = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames: ['0166-old.sql', '0167-password-reset-hard-bounce.sql'],
		trustedFilenames: ['0166-old.sql'],
		localNextPrefix: '0168',
		isBaseBranchCheckout: true,
		scan: {
			status: 'ok',
			claims: [
				{ number: 3998, filenames: [`${migrationsDir}/0167-signup.sql`] },
			],
		},
	})
	expect(advisory.overlaps).toEqual([{ prefix: '0167', pullNumbers: [3998] }])
	expect(advisory.blockingOverlaps).toEqual([])
	expect(advisory.lines).toContain(
		'This checkout already ships prefixes that open pull requests also claim; those pull requests must renumber:',
	)
	expect(advisory.lines.join('\n')).not.toContain(
		'Rename to the next free prefix',
	)
})

test(
	'a trusted ref with the legacy single-file ledger still validates the per-file ledger',
	{ timeout: 30_000 },
	async () => {
		const tempRoot = await mkdtemp(
			path.join(os.tmpdir(), 'kody-migration-legacy-'),
		)
		const checkerPath = fileURLToPath(
			new URL('./check-migrations.ts', import.meta.url),
		)
		const scratchGitEnv = withoutInheritedGitEnv(process.env)
		const runGit = (...args: Array<string>) =>
			execFileSync('git', args, {
				cwd: tempRoot,
				encoding: 'utf8',
				stdio: 'pipe',
				env: scratchGitEnv,
			})
		const runChecker = () =>
			spawnSync(process.execPath, [checkerPath], {
				cwd: tempRoot,
				encoding: 'utf8',
				env: {
					...scratchGitEnv,
					FORCE_COLOR: undefined,
					GITHUB_BASE_REF: '',
					MIGRATION_VALIDATION_BASE: 'main',
					GH_TOKEN: '',
					GITHUB_TOKEN: '',
					GITHUB_REPOSITORY: '',
				},
			})
		try {
			await cp(
				'packages/worker/migrations',
				path.join(tempRoot, 'packages/worker/migrations'),
				{ recursive: true },
			)
			const ledger = await readMigrationLedger()
			await mkdir(path.join(tempRoot, 'tools'), { recursive: true })
			await writeFile(
				path.join(tempRoot, 'tools/migration-ledger.json'),
				`${JSON.stringify({ version: 1, baselineCount: 1, baselineMaximumPrefix: 1, baselineSha256: expectedMigrationBaselineSha256, migrations: ledger.migrations }, null, '\t')}\n`,
			)
			runGit('init', '-b', 'main')
			runGit('config', 'maintenance.auto', 'false')
			runGit('config', 'user.name', 'Migration Test')
			runGit('config', 'user.email', 'migration-test@example.com')
			runGit('add', '.')
			runGit('commit', '-m', 'legacy ledger')
			runGit('checkout', '-b', 'feature')
			runGit('rm', '-q', 'tools/migration-ledger.json')
			await cp(
				'tools/migration-ledger',
				path.join(tempRoot, 'tools/migration-ledger'),
				{
					recursive: true,
				},
			)
			const [first] = ledger.migrations
			if (!first) throw new Error('ledger fixture is empty')
			const sql = 'SELECT 1;\n'
			await writeFile(
				path.join(tempRoot, 'packages/worker/migrations/9000-future.sql'),
				sql,
			)
			await writeFile(
				path.join(tempRoot, 'tools/migration-ledger/9000-future.sql.sha256'),
				`${hashMigrationContent(sql)}\n`,
			)
			runGit('add', '.')
			runGit('commit', '-m', 'per-file ledger')
			const accepted = runChecker()
			expect(accepted.stderr).toBe('')
			expect(accepted.status).toBe(0)

			// Dropping a historical entry is still caught against the legacy ref.
			runGit('rm', '-q', `tools/migration-ledger/${first.filename}.sha256`)
			runGit('commit', '-m', 'drop a historical entry')
			const rejected = runChecker()
			expect(rejected.status).toBe(1)
			expect(rejected.stderr).toContain(
				'Historical ledger entries cannot be edited',
			)
		} finally {
			await rm(tempRoot, { recursive: true, force: true })
		}
	},
)

test('checkNewMigrationOwnerColumnNames rejects user_id, owner_user_id, and owner_id on new migrations', () => {
	const errors = checkNewMigrationOwnerColumnNames({
		minPrefix: ownerColumnNamingEnforcementStartPrefix,
		files: [
			{
				filename: '0414-grandfathered.sql',
				content:
					'CREATE TABLE legacy (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);\n',
			},
			{
				filename: '0415-new-table-bad.sql',
				content: [
					'CREATE TABLE foo (',
					'  id TEXT PRIMARY KEY,',
					'  user_id TEXT NOT NULL,',
					'  "owner_user_id" TEXT,',
					'  `owner_id` TEXT',
					');',
				].join('\n'),
			},
			{
				filename: '0416-alter-add-bad.sql',
				content: 'ALTER TABLE foo ADD COLUMN owner_id TEXT;\n',
			},
			{
				filename: '0417-rename-to-bad.sql',
				content: 'ALTER TABLE foo RENAME COLUMN org_id TO user_id;\n',
			},
			{
				filename: '0418-good.sql',
				content: [
					'-- user_id in a comment is fine',
					"CREATE TABLE bar (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, person_id TEXT, users_rowid INTEGER, note TEXT DEFAULT 'owner_user_id');",
					'ALTER TABLE legacy RENAME COLUMN user_id TO org_id;',
				].join('\n'),
			},
			{
				filename: '0419-quoted-and-ctas-bad.sql',
				content: [
					'CREATE TABLE quoted ("a--b" TEXT, \'user_id\' TEXT);',
					'CREATE TABLE ctas AS SELECT id, org_id AS owner_id FROM bar;',
				].join('\n'),
			},
		],
	})
	expect(errors).toHaveLength(7)
	expect(errors[0]).toContain('0415-new-table-bad.sql')
	expect(errors[0]).toContain('"user_id"')
	expect(errors[1]).toContain('"owner_user_id"')
	expect(errors[2]).toContain('"owner_id"')
	expect(errors[3]).toContain('0416-alter-add-bad.sql')
	expect(errors[4]).toContain('0417-rename-to-bad.sql')
	expect(errors[5]).toContain('0419-quoted-and-ctas-bad.sql')
	expect(errors[5]).toContain('"user_id"')
	expect(errors[6]).toContain('0419-quoted-and-ctas-bad.sql')
	expect(errors[6]).toContain('"owner_id"')
	for (const error of errors) {
		expect(error).toContain('org_id')
		expect(error).toContain('person_id')
		expect(error).toContain('users_rowid')
	}
})
