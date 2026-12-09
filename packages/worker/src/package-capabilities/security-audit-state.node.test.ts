import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	gradedPackageSecurityAudit,
	legacyPackageSecurityAudit,
	packageSecurityAuditGrades,
} from './security-audit.test-support.ts'
import { insertPackageSecurityAudit } from './security-audits-repo.ts'

const approvals = vi.hoisted(() => ({
	getServedPackageCapabilityApproval: vi.fn(),
}))
vi.mock('./capability-approvals-repo.ts', () => approvals)

const { loadPackageSecurityAuditState, loadPublicPackageSecurityAudit } =
	await import('./security-audit-state.ts')

const publishedCommit = '34f338c19f91c698c3a28edd2992e0ab87dcb4e0'
const fingerprint = 'fp-current'

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE saved_packages (id TEXT PRIMARY KEY NOT NULL);
		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			stable_user_id TEXT,
			username TEXT,
			deleted_at TEXT
		);
		INSERT INTO saved_packages (id) VALUES ('pkg-1');
		INSERT INTO users (id, stable_user_id, username) VALUES (1, 'person-1', 'kody');
	`)
	for (const migration of [
		'0146-package-security-audits.sql',
		'0316-package-security-audit-rubric.sql',
	]) {
		sqlite.exec(
			readFileSync(
				new URL(`../../migrations/${migration}`, import.meta.url),
				'utf8',
			),
		)
	}
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function loadState(
	db: D1Database,
	version: { publishedCommit: string | null; fingerprint: string },
) {
	return loadPackageSecurityAuditState({
		db,
		ownerUserId: 'owner-1',
		packageId: 'pkg-1',
		packageName: '@kody/mau-chart',
		approvalUrl: 'https://kody.codes/@kody/mau-chart/approve-capabilities',
		...version,
	})
}

const ids = {
	packageId: 'pkg-1',
	ownerUserId: 'owner-1',
	publishedCommit,
	fingerprint,
}

async function recordAudit(
	db: D1Database,
	overrides: { auditorLabel?: string | null; recordedByUserId?: string } = {},
) {
	await insertPackageSecurityAudit(
		db,
		legacyPackageSecurityAudit({ ...ids, ...overrides }),
	)
}

test('an audit counts only for the exact published commit and capability fingerprint', async () => {
	const { db } = createDb()
	await recordAudit(db)

	await expect(
		loadState(db, { publishedCommit, fingerprint }),
	).resolves.toMatchObject({
		status: 'audited',
		verdict: 'pass',
		summary: 'Nothing concerning.',
		auditor: 'Audit Agent',
		recordedBy: '@kody',
		recordedAt: '2026-10-14T15:30:00.000Z',
	})

	const newPublish = await loadState(db, {
		publishedCommit: 'ffffffffffffffffffffffffffffffffffffffff',
		fingerprint,
	})
	expect(newPublish.status).toBe('not_audited')

	const changedCapabilities = await loadState(db, {
		publishedCommit,
		fingerprint: 'fp-changed',
	})
	expect(changedCapabilities).toMatchObject({
		status: 'not_audited',
		prompt: expect.stringContaining('capability fingerprint: fp-changed'),
	})
})

test('an unnamed auditor is credited to the recorder, and unpublished packages cannot be audited', async () => {
	const { db } = createDb()
	await recordAudit(db, { auditorLabel: null })

	await expect(
		loadState(db, { publishedCommit, fingerprint }),
	).resolves.toMatchObject({ auditor: '@kody', recordedBy: null })

	await expect(
		loadState(db, { publishedCommit: null, fingerprint }),
	).resolves.toEqual({ status: 'unpublished' })
})

test('a pre-rubric audit stays the audit for its version, with no invented grades and a re-audit prompt', async () => {
	const { db } = createDb()
	await recordAudit(db)

	const state = await loadState(db, { publishedCommit, fingerprint })
	expect(state).toMatchObject({
		status: 'audited',
		verdict: 'pass',
		rubricVersion: null,
		criteria: null,
		metadata: { model: 'unknown', sourceCoverage: 'unknown' },
		reauditPrompt: expect.stringContaining(
			`published_commit: ${publishedCommit}`,
		),
	})
})

test('a graded audit carries its grades and metadata, and the next publish prompt names it as the prior audit', async () => {
	const { db } = createDb()
	await insertPackageSecurityAudit(
		db,
		gradedPackageSecurityAudit({
			...ids,
			model: 'claude-opus-4',
			harnessName: 'Cursor',
			grades: packageSecurityAuditGrades({
				hosts: { grade: 'fail', evidence: 'src/a.ts:1', fix: 'Allowlist it.' },
			}),
		}),
	)

	const state = await loadState(db, { publishedCommit, fingerprint })
	expect(state).toMatchObject({
		status: 'audited',
		verdict: 'fix_first',
		rubricVersion: expect.stringMatching(/^kody-package-audit-/),
		reauditPrompt: null,
		auditor: 'claude-opus-4 · Cursor',
		metadata: { model: 'claude-opus-4', harnessName: 'Cursor' },
	})
	if (state.status !== 'audited') throw new Error('expected audited')
	expect(state.criteria).toHaveLength(13)
	expect(state.criteria?.find((c) => c.id === 'hosts')).toMatchObject({
		severity: 'high',
		grade: 'fail',
		evidence: 'src/a.ts:1',
		fix: 'Allowlist it.',
	})

	const next = await loadState(db, {
		publishedCommit: 'ffffffffffffffffffffffffffffffffffffffff',
		fingerprint,
	})
	expect(next).toMatchObject({
		status: 'not_audited',
		prompt: expect.stringContaining(publishedCommit),
	})
})

test('the migration keeps legacy rows and turns concerns into fix first', () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE saved_packages (id TEXT PRIMARY KEY NOT NULL);
		INSERT INTO saved_packages (id) VALUES ('pkg-1');
	`)
	const migration = (name: string) =>
		readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')
	sqlite.exec(migration('0146-package-security-audits.sql'))
	sqlite.exec(`
		INSERT INTO package_security_audits
			(id, package_id, owner_user_id, published_commit, fingerprint, verdict, summary, auditor_label, recorded_by_user_id, recorded_at, created_at)
		VALUES
			('a1', 'pkg-1', 'owner-1', 'c1', 'fp1', 'concerns', 'Broad host.', 'Agent', 'person-1', '2026-10-14T00:00:00.000Z', '2026-10-14T00:00:00.000Z'),
			('a2', 'pkg-1', 'owner-1', 'c2', 'fp2', 'pass', 'Fine.', NULL, 'person-1', '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z');
	`)
	sqlite.exec(migration('0316-package-security-audit-rubric.sql'))

	expect(
		sqlite
			.prepare(
				'SELECT id, published_commit, fingerprint, verdict, summary, auditor_label, rubric_version, grades_json FROM package_security_audits ORDER BY id',
			)
			.all(),
	).toEqual([
		{
			id: 'a1',
			published_commit: 'c1',
			fingerprint: 'fp1',
			verdict: 'fix_first',
			summary: 'Broad host.',
			auditor_label: 'Agent',
			rubric_version: null,
			grades_json: null,
		},
		{
			id: 'a2',
			published_commit: 'c2',
			fingerprint: 'fp2',
			verdict: 'pass',
			summary: 'Fine.',
			auditor_label: null,
			rubric_version: null,
			grades_json: null,
		},
	])
	expect(() =>
		sqlite.exec(
			`UPDATE package_security_audits SET verdict = 'concerns' WHERE id = 'a2'`,
		),
	).toThrow(/CHECK/)
})

test('only an internet-visible package shows its audit publicly, for the version its app serves', async () => {
	const { db } = createDb()
	await insertPackageSecurityAudit(db, gradedPackageSecurityAudit(ids))
	approvals.getServedPackageCapabilityApproval.mockResolvedValue({
		publishedCommit,
		fingerprint,
	})
	const savedPackage = {
		id: 'pkg-1',
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'source-1',
		isInternetVisible: true,
	}

	const view = await loadPublicPackageSecurityAudit(db, savedPackage)
	expect(view).toMatchObject({
		verdict: 'pass',
		publishedCommit,
		criteria: expect.arrayContaining([
			expect.objectContaining({ id: 'credentials', grade: 'pass' }),
		]),
	})
	expect(Object.keys(view?.metadata ?? {}).sort()).toEqual([
		'harnessName',
		'harnessVersion',
		'model',
		'publishedCommit',
		'recordedAt',
		'sourceCoverage',
	])
	expect(view).not.toHaveProperty('summary')
	expect(view).not.toHaveProperty('recordedBy')
	expect(view).not.toHaveProperty('prompt')
	expect(approvals.getServedPackageCapabilityApproval).toHaveBeenCalledWith(
		db,
		{ packageId: 'pkg-1', ownerUserId: 'owner-1', sourceId: 'source-1' },
	)

	await expect(
		loadPublicPackageSecurityAudit(db, {
			...savedPackage,
			isInternetVisible: false,
		}),
	).resolves.toBeNull()

	approvals.getServedPackageCapabilityApproval.mockResolvedValue({
		publishedCommit,
		fingerprint: 'fp-widened',
	})
	await expect(
		loadPublicPackageSecurityAudit(db, savedPackage),
	).resolves.toBeNull()

	approvals.getServedPackageCapabilityApproval.mockResolvedValue(null)
	await expect(
		loadPublicPackageSecurityAudit(db, savedPackage),
	).resolves.toBeNull()
})

test('owner and public audit views re-redact Slack and AWS secrets stored before the redactor caught them', async () => {
	const { db } = createDb()
	const awsSecret = 'Ab3dEf6Gh9Ik2Lm5No8Pq1Rs4Tu7Vw0Xy/123456'
	const slackToken = 'xoxb-123456789012-123456789012-rtauditcanary12345678901'
	const control = 'sk_live_abcdefghijklmnop1234'
	const text = `aws ${awsSecret} slack ${slackToken} key ${control}`
	const redacted = 'aws [REDACTED] slack [REDACTED] key [REDACTED]'
	await insertPackageSecurityAudit(
		db,
		gradedPackageSecurityAudit({
			...ids,
			summary: text,
			model: text,
			harnessName: text,
			harnessVersion: text,
			grades: packageSecurityAuditGrades({
				secrets: { grade: 'fail', evidence: text, fix: text, note: text },
			}),
		}),
	)
	approvals.getServedPackageCapabilityApproval.mockResolvedValue({
		publishedCommit,
		fingerprint,
	})

	const owner = await loadState(db, { publishedCommit, fingerprint })
	if (owner.status !== 'audited') throw new Error('expected audited')
	expect(owner.summary).toBe(redacted)
	expect(owner.metadata).toMatchObject({
		model: redacted,
		harnessName: redacted,
		harnessVersion: redacted,
	})
	expect(owner.criteria?.find((c) => c.id === 'secrets')).toMatchObject({
		grade: 'fail',
		evidence: redacted,
		fix: redacted,
		note: redacted,
	})

	const publicView = await loadPublicPackageSecurityAudit(db, {
		id: 'pkg-1',
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'source-1',
		isInternetVisible: true,
	})
	expect(publicView?.criteria?.find((c) => c.id === 'secrets')).toMatchObject({
		evidence: redacted,
		fix: redacted,
		note: redacted,
	})
	expect(publicView?.metadata).toMatchObject({ model: redacted })

	for (const view of [owner, publicView]) {
		const serialized = JSON.stringify(view)
		for (const secret of [awsSecret, slackToken, control]) {
			expect(serialized).not.toContain(secret)
		}
	}
})

test('public audit evidence redacts ambiguous path-shaped text', async () => {
	const { db } = createDb()
	const evidence =
		'See src/Routes1/Settings2/Account3/Configuration4/View5.ts:10'
	await insertPackageSecurityAudit(
		db,
		gradedPackageSecurityAudit({
			...ids,
			grades: packageSecurityAuditGrades({
				secrets: { grade: 'fail', evidence },
			}),
		}),
	)
	approvals.getServedPackageCapabilityApproval.mockResolvedValue({
		publishedCommit,
		fingerprint,
	})

	const owner = await loadState(db, { publishedCommit, fingerprint })
	if (owner.status !== 'audited') throw new Error('expected audited')
	expect(owner.criteria?.find((c) => c.id === 'secrets')?.evidence).toBe(
		evidence,
	)

	const publicView = await loadPublicPackageSecurityAudit(db, {
		id: 'pkg-1',
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'source-1',
		isInternetVisible: true,
	})
	expect(publicView?.criteria?.find((c) => c.id === 'secrets')?.evidence).toBe(
		'See [REDACTED].ts:10',
	)
})
