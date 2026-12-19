import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	emailKindNotificationKinds,
	isOptionalNotificationCell,
	notificationCategories,
	notificationCellDefault,
	notificationChannels,
	optionalCategoryCells,
} from '#universal/notification-catalog.ts'
import {
	essentialTransactionalEmailKinds,
	holdableTransactionalEmailKinds,
} from '#worker/email/transactional-send-policy.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { planLimitAgentHeadsUpEnabled } from './plan-limit-heads-up.ts'
import {
	enabledNotificationChannels,
	findNotificationRecipientUserId,
	isNotificationEnabled,
	loadNotificationSettings,
	setNotificationCategory,
	setNotificationPreferences,
} from './preferences.ts'

const userId = 'user-prefs'

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id) VALUES ('prefs', 'prefs@example.com', 'x', ?)`,
		)
		.run(userId)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

test('the official email kinds include guest claim mail as essential, and every kind maps to a preference', () => {
	expect(essentialTransactionalEmailKinds).toContain('guest_claim_code')
	expect(essentialTransactionalEmailKinds).toContain('guest_claim_merged')
	for (const kind of [
		...essentialTransactionalEmailKinds,
		...holdableTransactionalEmailKinds,
	]) {
		expect(emailKindNotificationKinds, kind).toHaveProperty(kind)
	}
	expect(emailKindNotificationKinds.marketing).toBe('newsletter')
	expect(emailKindNotificationKinds.marketing_confirm).toBe('required')
	for (const kind of ['guest_claim_code', 'guest_claim_merged'] as const) {
		expect(notificationCellDefault(kind, 'email')).toBe('locked')
		for (const channel of ['app', 'browser', 'agent'] as const) {
			expect(notificationCellDefault(kind, channel)).toBe('na')
		}
	}
})

test('account and security kinds never offer the Agent channel', () => {
	const security = notificationCategories.find(
		(category) => category.id === 'security',
	)!
	for (const kind of security.kinds) {
		expect(notificationCellDefault(kind.id, 'agent'), kind.id).toBe('na')
		expect(notificationCellDefault(kind.id, 'email'), kind.id).toBe('locked')
	}
	expect(notificationCellDefault('device_sign_in', 'app')).toBe('locked')
	expect(notificationCellDefault('device_sign_in', 'browser')).toBe('locked')
})

test('approved defaults apply when no row is stored', () => {
	const defaults = (kind: Parameters<typeof notificationCellDefault>[0]) =>
		Object.fromEntries(
			notificationChannels.map((channel) => [
				channel,
				notificationCellDefault(kind, channel),
			]),
		)
	expect(defaults('payment_problems')).toEqual({
		email: 'locked',
		app: 'locked',
		browser: 'off',
		agent: 'na',
	})
	expect(defaults('payment_receipts')).toMatchObject({
		email: 'off',
		app: 'off',
	})
	expect(defaults('plan_limits')).toEqual({
		email: 'on',
		app: 'on',
		browser: 'off',
		agent: 'on',
	})
	expect(defaults('package_owner_notice')).toEqual({
		email: 'locked',
		app: 'locked',
		browser: 'off',
		agent: 'on',
	})
	expect(defaults('custom_domain')).toMatchObject({ agent: 'off' })
	expect(defaults('error_rate')).toMatchObject({ app: 'off', email: 'on' })
	expect(defaults('feedback_ack')).toMatchObject({
		email: 'locked',
		agent: 'na',
	})
	expect(defaults('founder_welcome')).toEqual({
		email: 'locked',
		app: 'na',
		browser: 'na',
		agent: 'na',
	})
	expect(defaults('newsletter')).toMatchObject({ email: 'off' })
	expect(defaults('onboarding_agent')).toEqual({
		email: 'off',
		app: 'off',
		browser: 'off',
		agent: 'on',
	})
	expect(defaults('context_elevation')).toEqual({
		email: 'off',
		app: 'on',
		browser: 'off',
		agent: 'locked',
	})
	expect(defaults('context_open_shell')).toEqual({
		email: 'off',
		app: 'off',
		browser: 'off',
		agent: 'locked',
	})
})

test('locked cells always send, unavailable cells never do, and optional cells follow the stored choice', async () => {
	const { db } = createDb()
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'password_reset',
			channel: 'email',
		}),
	).toBe(true)
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'password_reset',
			channel: 'agent',
		}),
	).toBe(false)
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'connect_agent',
			channel: 'email',
		}),
	).toBe(true)
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'connect_agent', channel: 'email', enabled: false }],
		source: 'settings',
	})
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'connect_agent',
			channel: 'email',
		}),
	).toBe(false)
	await expect(
		setNotificationPreferences(db, {
			userId,
			changes: [{ kind: 'password_reset', channel: 'email', enabled: false }],
			source: 'settings',
		}),
	).rejects.toThrow('cannot be changed')
	await expect(
		setNotificationPreferences(db, {
			userId,
			changes: [{ kind: 'password_reset', channel: 'agent', enabled: true }],
			source: 'settings',
		}),
	).rejects.toThrow('cannot be changed')
	expect(
		await enabledNotificationChannels(db, { userId, kind: 'credit_activity' }),
	).toEqual(new Set(['email', 'app']))
})

test('turning off Tips & news updates its linked newsletter signup atomically', async () => {
	const { sqlite, db } = createDb()
	const stableId = 'b'.repeat(64)
	sqlite
		.prepare(
			`INSERT INTO newsletter_signups (stable_id, email, status, requested_at, confirmed_at, updated_at)
		 VALUES (?, 'prefs@example.com', 'confirmed', '2026-11-01', '2026-11-01', '2026-11-01')`,
		)
		.run(stableId)
	sqlite.exec(`
		UPDATE users SET email_verified_at = '2026-11-01';
		CREATE TRIGGER reject_signup_update BEFORE UPDATE ON newsletter_signups
		BEGIN SELECT RAISE(ABORT, 'signup update interrupted'); END;
	`)
	const now = new Date('2026-11-02T00:00:00.000Z')
	const disable = () =>
		setNotificationCategory(db, {
			userId,
			categoryId: 'tips',
			enabled: false,
			now,
		})
	await expect(disable()).rejects.toThrow('signup update interrupted')
	expect(
		sqlite.prepare('SELECT * FROM notification_preferences').all(),
	).toEqual([])
	sqlite.exec('DROP TRIGGER reject_signup_update')
	await disable()
	expect(
		sqlite.prepare('SELECT status, updated_at FROM newsletter_signups').get(),
	).toEqual({
		status: 'unsubscribed',
		updated_at: now.toISOString(),
	})
	expect((await loadNotificationSettings(db, userId)).newsletter?.email).toBe(
		'off',
	)
})

test('a preference read failure keeps locked cells on and turns optional cells off', async () => {
	consoleWarn.mockImplementation(() => {})
	const { sqlite, db } = createDb()
	sqlite.exec('DROP TABLE notification_preferences')
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'connect_agent',
			channel: 'email',
		}),
	).toBe(false)
	expect(
		await isNotificationEnabled(db, {
			userId,
			kind: 'password_reset',
			channel: 'email',
		}),
	).toBe(true)
	expect(
		await enabledNotificationChannels(db, {
			userId,
			kind: 'payment_problems',
		}),
	).toEqual(new Set(['email', 'app']))
	expect(consoleWarn).toHaveBeenCalledWith(
		'notification-preference-read-failed',
		expect.any(Error),
	)
})

test('a category switch sets only optional cells and locked rows stay on', async () => {
	const { db } = createDb()
	await setNotificationCategory(db, {
		userId,
		categoryId: 'billing',
		enabled: false,
	})
	const off = await loadNotificationSettings(db, userId)
	expect(off.payment_problems).toEqual({
		email: 'locked',
		app: 'locked',
		browser: 'off',
		agent: 'na',
	})
	expect(off.credit_activity).toEqual({
		email: 'off',
		app: 'off',
		browser: 'off',
		agent: 'off',
	})
	await setNotificationCategory(db, {
		userId,
		categoryId: 'billing',
		enabled: true,
	})
	const on = await loadNotificationSettings(db, userId)
	expect(on.org_billing).toMatchObject({ email: 'locked', browser: 'on' })
	expect(on.plan_limits).toEqual({
		email: 'on',
		app: 'on',
		browser: 'on',
		agent: 'on',
	})
	for (const cell of optionalCategoryCells('billing')) {
		expect(isOptionalNotificationCell(cell.kind, cell.channel)).toBe(true)
	}
	expect(optionalCategoryCells('security')).toEqual([])
})

test('recipient lookup matches the account address case-insensitively', async () => {
	const { db } = createDb()
	expect(await findNotificationRecipientUserId(db, ' Prefs@Example.com ')).toBe(
		userId,
	)
	expect(
		await findNotificationRecipientUserId(db, 'nobody@example.com'),
	).toBeNull()
})

test('the execute plan-limit heads-up needs the org usage warnings switch and the Agent preference', async () => {
	const { sqlite, db } = createDb()
	const now = '2026-12-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at) VALUES ('org-1', 'acme', NULL, ?, ?)`,
		)
		.run(now, now)
	const enabled = () =>
		planLimitAgentHeadsUpEnabled(db, { orgId: 'org-1', userId })
	expect(await enabled()).toBe(true)
	expect(
		await planLimitAgentHeadsUpEnabled(db, { orgId: 'org-1', userId: null }),
	).toBe(false)
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'plan_limits', channel: 'agent', enabled: false }],
		source: 'settings',
	})
	expect(await enabled()).toBe(false)
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'plan_limits', channel: 'agent', enabled: true }],
		source: 'settings',
	})
	sqlite.exec(`UPDATE orgs SET usage_warnings_enabled = 0 WHERE id = 'org-1'`)
	expect(await enabled()).toBe(false)
})

test('machine notices have holdable email kinds mapped to their notification kinds', async () => {
	const { buildMachineNoticeEmail } = await import('#app/email/messages.ts')
	const kinds = {
		machine_access_warning: 'context_elevation',
		machine_misconfigured: 'context_misconfigured',
		machine_open_shell: 'context_open_shell',
	} as const
	for (const [emailKind, kind] of Object.entries(kinds)) {
		expect(holdableTransactionalEmailKinds).toContain(emailKind)
		expect(emailKindNotificationKinds[emailKind as keyof typeof kinds]).toBe(
			kind,
		)
	}
	const email = buildMachineNoticeEmail({
		appBaseUrl: 'https://kody.example',
		kind: 'misconfigured',
		machineName: 'build-box',
		machineUrl: 'https://kody.example/@team/-/execution-contexts/ctx-1',
		settingsUrl: 'https://kody.example/account/notifications',
	})
	expect(email.subject).toBe('build-box cannot take runs')
	expect(email.text).toContain('/account/notifications')
})
