import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { ensureNotificationTestSchema } from '#worker/test-support/notification-test-schema.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { packageAppHostMigrationPatternMessages } from './codemods/0019-detect-package-app-host-migration.ts'
import type { PackageCodemodRunItemRecord } from './ledger.ts'

const mocks = vi.hoisted(() => ({
	items: [] as Array<PackageCodemodRunItemRecord>,
	currentOwners: new Map<string, string>(),
	profileAppOwners: new Set<string>(),
	sendCloudflareEmail: vi.fn(),
}))

vi.mock('./ledger.ts', () => ({
	getPackageCodemodRunById: async (_db: D1Database, runId: string) =>
		runId === 'run-1' || runId === 'run-other'
			? {
					id: runId,
					codemodId:
						runId === 'run-1'
							? '0019-detect-package-app-host-migration'
							: '0010-detect-legacy-credential-patterns',
					mode: 'scan',
					status: 'completed',
				}
			: null,
	listPackageCodemodRunItems: async (
		_db: D1Database,
		input: { runId: string; afterId?: string | null; limit?: number },
	) =>
		mocks.items
			.filter((item) => item.runId === input.runId)
			.filter((item) => item.id > (input.afterId ?? ''))
			.slice(0, input.limit ?? 50),
}))

vi.mock('#app/email/cloudflare-email.ts', () => ({
	sendCloudflareEmail: (...args: Array<unknown>) =>
		mocks.sendCloudflareEmail(...args),
}))

vi.mock('#worker/package-app-profile-host.ts', () => ({
	hasProfilePackageApp: async (input: { username: string }) =>
		mocks.profileAppOwners.has(input.username),
}))

const { runPackageAppHostMigrationNotice } =
	await import('./host-migration-owner-notice.ts')
const { packageOwnerNoticeKvKey } = await import('./owner-notice.ts')

const messages = packageAppHostMigrationPatternMessages

function item(
	id: string,
	ownerId: string,
	name: string,
	findings: Array<string>,
) {
	return {
		id,
		runId: 'run-1',
		packageId: `pkg-${name}`,
		userId: ownerId,
		kodyId: name.split('/')[1],
		status: 'detected',
		findings: findings.map((message) => ({ message })),
	} as unknown as PackageCodemodRunItemRecord
}

async function createEnv() {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await ensureOrgsTestSchema(db)
	await ensureNotificationTestSchema(db)
	await db
		.prepare(
			`CREATE TABLE users (
				id INTEGER PRIMARY KEY,
				stable_user_id TEXT NOT NULL UNIQUE,
				email TEXT,
				display_name TEXT,
				username TEXT,
				email_verified_at TEXT,
				deleting_at TEXT,
				deleted_at TEXT
			)`,
		)
		.run()
	for (const [id, name] of [
		['alice', 'Alice A'],
		['bob', null],
		['carol', 'Carol'],
	] as const) {
		await db
			.prepare(
				`INSERT INTO users (stable_user_id, email, display_name, username, email_verified_at)
				 VALUES (?, ?, ?, ?, '2026-01-01')`,
			)
			.bind(id, `${id}@example.com`, name, id)
			.run()
	}
	for (const packageItem of mocks.items) {
		await db
			.prepare(
				'INSERT INTO saved_packages (id, name, user_id) VALUES (?, ?, ?)',
			)
			.bind(
				packageItem.packageId,
				packageItem.packageId.slice(4),
				mocks.currentOwners.get(packageItem.packageId) ?? packageItem.userId,
			)
			.run()
	}
	const { kv } = createMemoryKvNamespace()
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: kv,
		CLOUDFLARE_ACCOUNT_ID: 'acct',
		CLOUDFLARE_API_BASE_URL: 'https://api.cloudflare.com/client/v4',
		CLOUDFLARE_API_TOKEN: 'token',
		APP_BASE_URL: 'https://kody.test',
		PACKAGE_APP_BASE_URL: 'https://kody.run',
		SYSTEM_EMAIL_DOMAIN: 'kody.codes',
	} as unknown as Env
	return { env, kv }
}

const base = {
	runId: 'run-1',
	noticeId: '2026-12-app-hosts',
	kind: 'announce' as const,
	cutoverDate: 'January 15, 2027',
	reminderDate: 'January 8, 2027',
}

beforeEach(() => {
	mocks.currentOwners.clear()
	mocks.profileAppOwners.clear()
	mocks.sendCloudflareEmail.mockReset()
	mocks.sendCloudflareEmail.mockResolvedValue({ ok: true })
	mocks.items = [
		item('01', 'alice', '@alice/notes', [messages.localStorage]),
		item('02', 'bob', '@bob/shop', [
			messages['hardcoded mount path'],
			messages['oauth redirect uri'],
		]),
		item('03', 'bob', '@bob/mailer', [messages['list-unsubscribe']]),
		item('04', 'bob', '@bob/hooks', [
			messages['webhook receiver'],
			messages['declared kody webhook'],
		]),
		item('05', 'bob', '@bob/bob', [messages.indexedDB]),
		item('06', 'carol', '@carol/relay', [messages['webhook receiver']]),
		item('07', 'carol', '@carol/plain', [messages.sessionStorage]),
	]
})

test('dry run counts owners and apps by category and previews the first email without sending', async () => {
	const { env, kv } = await createEnv()

	const result = await runPackageAppHostMigrationNotice({
		env,
		...base,
		dryRun: true,
	})

	expect(result.totals).toEqual({
		recipients: { owners: 2, apps: 3 },
		byCategory: {
			browserData: { owners: 1, apps: 1 },
			addressCode: { owners: 1, apps: 1 },
			outsideRequests: { owners: 1, apps: 2 },
		},
		outsideOnly: { owners: 1, apps: 1 },
		appsWithoutNewHost: 1,
	})
	expect(result.summary).toEqual({ would_send: 2 })
	expect(result.owners.map((owner) => owner.ownerId)).toEqual(['alice', 'bob'])
	// The total counts the same apps the owners' arrays hold.
	expect(result.owners.flatMap((owner) => owner.apps)).toHaveLength(
		result.totals.recipients.apps,
	)
	expect(result.owners[0]!.apps).toEqual([
		{
			packageId: 'pkg-@alice/notes',
			name: '@alice/notes',
			oldUrl: 'https://alice.kody.run/notes/',
			newUrl: 'https://notes--alice.kody.run/',
			categories: ['browserData'],
			outside: [],
		},
	])
	const text = result.preview!.text
	expect(text).toContain('Hi Alice A,')
	expect(text).toContain(
		'@alice/notes: old https://alice.kody.run/notes/, new https://notes--alice.kody.run/',
	)
	expect(text).toContain('On January 15, 2027 the old address stops serving')
	expect(text).toContain('We will send one reminder on January 8, 2027.')
	expect(text).toContain('create a package named @alice/alice')
	expect(text).toContain(
		'My Kody package app @alice/notes is moving to a new browser origin.',
	)
	expect(text).toContain('  OLD: https://alice.kody.run/notes/\n')
	expect(text).not.toContain('@{owner}')
	expect(text).not.toContain('{cutover date}')
	expect(text).not.toContain('--app-base-path /{app}')
	expect(text).not.toContain('outside services at the old address')
	expect(text).not.toContain('\u2014')
	expect(mocks.sendCloudflareEmail).not.toHaveBeenCalled()
	expect(
		await kv.get(
			packageOwnerNoticeKvKey({
				noticeId: base.noticeId,
				ownerId: 'alice',
				recipientUserId: 'alice',
			}),
		),
	).toBeNull()
})

test('an owner with several apps gets the outside-requests paragraph and one filled-in prompt per app', async () => {
	mocks.items.push(item('08', 'bob', '@bob/board', [messages['cookie path']]))
	const { env } = await createEnv()

	const result = await runPackageAppHostMigrationNotice({
		env,
		...base,
		dryRun: true,
		cursor: 'alice',
	})

	const text = result.preview!.text
	expect(text).toContain('Hi bob,')
	expect(text).toContain('@bob/board: old https://bob.kody.run/board/')
	expect(text).toContain('@bob/shop: old https://bob.kody.run/shop/')
	expect(text).not.toContain('@bob/hooks')
	expect(text).toContain(
		'@bob/mailer (unsubscribe links in email it sends); @bob/shop (an OAuth sign-in callback)',
	)
	expect(text.slice(text.indexOf('Prompt for @bob/board'))).not.toContain(
		'{app}',
	)
	expect(text).toContain(
		'Prompt for @bob/board\n\nMy Kody package app @bob/board is moving',
	)
	expect(text).toContain(
		'Prompt for @bob/shop\n\nMy Kody package app @bob/shop is moving',
	)
	// The subject is not repeated as the first line of the text body.
	expect(text.startsWith('Hi bob,')).toBe(true)
	// No prompt line is longer than the wrapped width.
	const promptLines = text
		.slice(text.indexOf('Prompt for @bob/board'))
		.split('\n')
	expect(
		promptLines.filter(
			(line) => line.length > 80 && !line.startsWith("You're receiving"),
		),
	).toEqual([])
})

test('the reminder repeats the visit line and the cutover date', async () => {
	const { env } = await createEnv()

	const result = await runPackageAppHostMigrationNotice({
		env,
		...base,
		noticeId: '2027-01-app-hosts-reminder',
		kind: 'reminder',
		dryRun: true,
	})

	expect(result.preview!.subject).toBe(
		'Two weeks left: your Kody apps move on January 15, 2027',
	)
	expect(result.preview!.text).toContain(
		'has to open your app at the old address at least once after the update ships, before January 15, 2027',
	)
})

test('the username filter limits both previews and sends and reports owners absent from the scan', async () => {
	const { env } = await createEnv()
	const input = { env, ...base, usernames: ['bob', 'carol', 'missing'] }
	const dryRun = await runPackageAppHostMigrationNotice({
		...input,
		dryRun: true,
	})
	expect(dryRun.missingOwners).toEqual(['missing'])
	expect(dryRun.totals.recipients).toEqual({ owners: 1, apps: 2 })
	expect(dryRun.owners.map((owner) => owner.ownerId)).toEqual(['bob'])
	expect(dryRun.summary).toEqual({ would_send: 1 })
	expect(mocks.sendCloudflareEmail).not.toHaveBeenCalled()

	const sent = await runPackageAppHostMigrationNotice({
		...input,
		dryRun: false,
	})
	expect(sent.missingOwners).toEqual(['missing'])
	expect(sent.owners.map((owner) => owner.ownerId)).toEqual(['bob'])
	expect(sent.summary).toEqual({ sent: 1 })
	expect(mocks.sendCloudflareEmail).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		expect.objectContaining({ to: 'bob@example.com' }),
	)
})

test('only the final reminder includes explicitly selected apps with old URL findings alone and previews each owner', async () => {
	mocks.items.push(
		item('08', 'bob', '@bob/arcade', [messages['old app url']]),
		item('09', 'bob', '@bob/board', [messages['cookie path']]),
	)
	const { env } = await createEnv()
	const reminder = await runPackageAppHostMigrationNotice({
		env,
		...base,
		kind: 'reminder',
		dryRun: true,
	})
	expect(reminder).not.toHaveProperty('missingOwners')
	expect(
		reminder.owners
			.find((owner) => owner.ownerId === 'bob')
			?.apps.map((app) => app.name),
	).toEqual(['@bob/board', '@bob/mailer', '@bob/shop'])

	const result = await runPackageAppHostMigrationNotice({
		env,
		...base,
		kind: 'final-reminder',
		usernames: ['bob', 'carol'],
		appsByUsername: { bob: ['shop', 'arcade'], carol: ['relay'] },
		dryRun: true,
	})
	expect(result.missingOwners).toEqual([])
	expect(result.totals.recipients).toEqual({ owners: 2, apps: 3 })
	expect(
		result.owners.map(({ ownerId, apps, recipientCount }) => ({
			ownerId,
			apps: apps.map((app) => app.name),
			recipientCount,
		})),
	).toEqual([
		{ ownerId: 'bob', apps: ['@bob/arcade', '@bob/shop'], recipientCount: 1 },
		{ ownerId: 'carol', apps: ['@carol/relay'], recipientCount: 1 },
	])
	expect(result.owners[0]?.apps[0]?.categories).toEqual([])
	expect(result.owners[0]?.preview).toEqual(result.preview)
	expect(result.owners[1]?.preview?.text).toContain(
		'- @carol/relay: old https://carol.kody.run/relay/ now goes to https://relay--carol.kody.run/',
	)
	expect(result.preview).toEqual({
		subject:
			'Tomorrow at 20:45 UTC: your old Kody app addresses start redirecting',
		text: `Hi bob,

A last reminder: tomorrow, December 17, 2026 at 20:45 UTC, the old addresses of your Kody apps stop serving and only redirect to each app's new address.

These apps of yours still got visits at the old address in the past week:
- @bob/arcade: old https://bob.kody.run/arcade/ now goes to https://arcade--bob.kody.run/
- @bob/shop: old https://bob.kody.run/shop/ now goes to https://shop--bob.kody.run/

Old links opened in a browser will keep working through the redirect. A few things will not carry over:
- Callers that do not follow redirects, such as webhooks, scripts, API clients and one-click unsubscribe requests, will stop reaching your app at the old address.
- Anything your app saved in the browser under the old address (localStorage, IndexedDB, cookies, caches, service workers) cannot be read on the new address. Data stored on Kody's servers is not affected.
- Hardcoded absolute URLs or paths built for the old address can break links, assets or sign-in on the new address.

What to do before tomorrow at 20:45 UTC:
- Update webhook URLs, OAuth redirect URIs, scripts and any links you send out to the new address.
- Open each new address and check that the app works there.
- If your app keeps browser data people would miss and you have not added the one-time move from our earlier emails, there may not be time left for it.

If you have already moved everything, there is nothing to do. Questions: reply to this email.

The Kody team`,
	})
	expect(mocks.sendCloudflareEmail).not.toHaveBeenCalled()
})

test('the final reminder refuses incomplete or invalid app selections before any send', async () => {
	const { env } = await createEnv()
	const input = { env, ...base, kind: 'final-reminder' as const, dryRun: false }
	await expect(runPackageAppHostMigrationNotice(input)).rejects.toThrow(
		'final-reminder requires a usernames filter',
	)
	await expect(
		runPackageAppHostMigrationNotice({
			...input,
			usernames: ['bob'],
			appsByUsername: { bob: ['shop'], alice: ['notes'] },
		}),
	).rejects.toThrow('exactly those usernames')
	await expect(
		runPackageAppHostMigrationNotice({
			...input,
			usernames: ['bob', 'missing'],
			appsByUsername: { bob: ['shop'], missing: ['arcade'] },
		}),
	).rejects.toThrow('Requested owners not found in the scan: missing.')
	await expect(
		runPackageAppHostMigrationNotice({
			...input,
			usernames: ['bob'],
			appsByUsername: { bob: ['shop', 'notes'] },
		}),
	).rejects.toThrow(
		'Requested apps not found in the scan under their current owners: @bob/notes.',
	)
	await expect(
		runPackageAppHostMigrationNotice({
			...input,
			usernames: ['bob'],
			appsByUsername: { bob: ['shop', 'bob'] },
		}),
	).rejects.toThrow('Requested app "@bob/bob" has no valid per-app host.')
	expect(mocks.sendCloudflareEmail).not.toHaveBeenCalled()
})

test.each([true, false])(
	'the final reminder rejects a profile-owned old host before sending (dryRun: %s)',
	async (dryRun) => {
		mocks.profileAppOwners.add('bob')
		const { env } = await createEnv()
		await expect(
			runPackageAppHostMigrationNotice({
				env,
				...base,
				kind: 'final-reminder',
				usernames: ['alice', 'bob'],
				appsByUsername: { alice: ['notes'], bob: ['shop'] },
				dryRun,
			}),
		).rejects.toThrow('its profile app owns the old host')
		expect(mocks.sendCloudflareEmail).not.toHaveBeenCalled()
	},
)

test('sending emails each recipient once per notice id', async () => {
	const { env } = await createEnv()

	const first = await runPackageAppHostMigrationNotice({
		env,
		...base,
		dryRun: false,
	})
	const second = await runPackageAppHostMigrationNotice({
		env,
		...base,
		dryRun: false,
	})

	expect(first.summary).toEqual({ sent: 2 })
	expect(second.summary).toEqual({ already_sent: 2 })
	expect(mocks.sendCloudflareEmail).toHaveBeenCalledTimes(2)
})

test('a scan of another codemod is refused', async () => {
	const { env } = await createEnv()

	await expect(
		runPackageAppHostMigrationNotice({
			env,
			...base,
			runId: 'run-other',
			dryRun: true,
		}),
	).rejects.toThrow(
		'This notice needs a scan run of 0019-detect-package-app-host-migration.',
	)
})

test('an app transferred after the scan goes to its current owner at its current address', async () => {
	mocks.items = [item('01', 'alice', '@alice/notes', [messages.localStorage])]
	mocks.currentOwners.set('pkg-@alice/notes', 'carol')
	const { env } = await createEnv()
	const result = await runPackageAppHostMigrationNotice({
		...base,
		env,
		dryRun: true,
	})
	expect(result.owners.map((owner) => owner.ownerId)).toEqual(['carol'])
	expect(result.owners[0]?.apps[0]).toMatchObject({
		name: '@carol/notes',
		oldUrl: 'https://carol.kody.run/notes/',
		newUrl: 'https://notes--carol.kody.run/',
	})
	expect(result.preview?.text).not.toContain('alice')
})

test('an app whose stored findings were cut short still reaches its owner', async () => {
	mocks.items = [
		item('01', 'alice', '@alice/notes', [
			messages['list-unsubscribe'],
			'…truncated 12 more findings',
		]),
	]
	const { env } = await createEnv()
	const result = await runPackageAppHostMigrationNotice({
		...base,
		env,
		dryRun: true,
	})
	expect(result.owners).toEqual([
		expect.objectContaining({
			ownerId: 'alice',
			apps: [
				expect.objectContaining({
					name: '@alice/notes',
					categories: ['addressCode', 'outsideRequests'],
					outside: ['unsubscribe links in email it sends'],
				}),
			],
		}),
	])
	expect(result.preview!.text).toContain('@alice/notes')
	expect(result.preview!.text).toContain('unsubscribe links in email it sends')
	expect(result.totals.outsideOnly.owners).toBe(0)
})

test('a reminder on a fresh scan skips owners whose apps are clean and is separate from the announcement', async () => {
	const { env } = await createEnv()
	await runPackageAppHostMigrationNotice({ env, ...base, dryRun: false })
	expect(mocks.sendCloudflareEmail).toHaveBeenCalledTimes(2)
	mocks.sendCloudflareEmail.mockClear()

	// Alice fixed her app: the fresh scan has no finding for it.
	mocks.items = mocks.items.map((entry) =>
		entry.userId === 'alice' ? { ...entry, findings: [] } : entry,
	)
	const reminder = {
		...base,
		noticeId: 'host-migration-reminder',
		kind: 'reminder' as const,
		dryRun: false,
	}
	const result = await runPackageAppHostMigrationNotice({ env, ...reminder })
	expect(result.owners.map((owner) => owner.ownerId)).toEqual(['bob'])
	expect(result.summary).toEqual({ sent: 1 })
	expect(mocks.sendCloudflareEmail).toHaveBeenCalledTimes(1)

	const again = await runPackageAppHostMigrationNotice({ env, ...reminder })
	expect(again.summary).toEqual({ already_sent: 1 })
	expect(mocks.sendCloudflareEmail).toHaveBeenCalledTimes(1)
})
