import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import { packageSecurityAuditCriterionIds } from '#universal/package-security-audit-rubric.ts'
import { packageSecurityAuditGrades } from '#worker/package-capabilities/security-audit.test-support.ts'

const mockModule = vi.hoisted(() => ({
	getSavedPackageById: vi.fn(),
	resolvePackageOwnerContext: vi.fn(),
	loadCapabilityApprovalSummary: vi.fn(),
	approvePackageCapabilitySet: vi.fn(),
	insertPackageSecurityAudit: vi.fn(),
	getPendingWentPublicApproval: vi.fn(),
	attemptSelfPublish: vi.fn(),
	getCommunityListingByOwnerAndPackage: vi.fn(),
}))

vi.mock('#worker/community/repo.ts', () => ({
	getCommunityListingByOwnerAndPackage: (...args: Array<unknown>) =>
		mockModule.getCommunityListingByOwnerAndPackage(...args),
}))

vi.mock('#worker/package-capabilities/went-public-approval.ts', () => ({
	getPendingWentPublicApproval: (...args: Array<unknown>) =>
		mockModule.getPendingWentPublicApproval(...args),
}))

vi.mock('#worker/package-capabilities/self-publish.ts', () => ({
	attemptSelfPublish: (...args: Array<unknown>) =>
		mockModule.attemptSelfPublish(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/package-registry/package-owner.ts', () => ({
	resolvePackageOwnerContext: (...args: Array<unknown>) =>
		mockModule.resolvePackageOwnerContext(...args),
}))

vi.mock('#worker/package-capabilities/capability-approval-service.ts', () => ({
	loadCapabilityApprovalSummary: (...args: Array<unknown>) =>
		mockModule.loadCapabilityApprovalSummary(...args),
	approvePackageCapabilitySet: (...args: Array<unknown>) =>
		mockModule.approvePackageCapabilitySet(...args),
}))

vi.mock(
	'#worker/package-capabilities/security-audits-repo.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		insertPackageSecurityAudit: (...args: Array<unknown>) =>
			mockModule.insertPackageSecurityAudit(...args),
	}),
)

const {
	packageSecurityAuditRecordCapability,
	packageSecurityAuditRecordInputSchema,
} = await import('./security-audit-record.ts')

const publishedCommit = '34f338c19f91c698c3a28edd2992e0ab87dcb4e0'
const fingerprint = 'fp-current'

function createCtx(userId = 'user-1') {
	mockModule.resolvePackageOwnerContext.mockResolvedValue({
		ownerUserId: userId,
		ownerScope: 'user',
		ownerEmail: 'user@example.com',
		actorUserId: userId,
	})
	return {
		env: { APP_DB: {} } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			oauthClientId: 'client-1',
			user: {
				userId: personIdFromStored(userId),
				email: 'user@example.com',
				displayName: 'User',
			},
		}),
	}
}

function createSavedPackage() {
	return {
		id: 'pkg-1',
		userId: ownerIdFromStored('user-1'),
		kodyId: 'notes',
		name: '@user/notes',
		description: 'Personal notes',
		tags: ['notes'],
		searchText: null,
		hasApp: true,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: null,
		sourceId: 'source-1',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-07-14T00:00:00.000Z',
	}
}

function mockCurrentVersion(commit: string | null = publishedCommit) {
	mockModule.getSavedPackageById.mockResolvedValue(createSavedPackage())
	mockModule.loadCapabilityApprovalSummary.mockResolvedValue({
		publishedCommit: commit,
		capabilitySet: { entries: [], fingerprint },
	})
	mockModule.getCommunityListingByOwnerAndPackage.mockResolvedValue(null)
	mockModule.insertPackageSecurityAudit.mockImplementation(
		async (_db: unknown, record: Record<string, unknown>) => ({
			...record,
			createdAt: record['recordedAt'],
		}),
	)
}

const validArgs = {
	package_id: 'pkg-1',
	published_commit: publishedCommit,
	fingerprint,
	summary: 'Only FATHOM_API_KEY, only sent to api.usefathom.com.',
	criteria: packageSecurityAuditGrades(),
}

const fixFirstArgs = {
	...validArgs,
	criteria: packageSecurityAuditGrades({
		hosts: {
			grade: 'fail',
			evidence: 'src/index.ts:12',
			fix: 'Allowlist api.usefathom.com before fetching.',
		},
	}),
}

test('packageSecurityAuditRecord stores the audit for the current version, audit-logs it, and approves nothing', async () => {
	mockCurrentVersion()

	const result = await packageSecurityAuditRecordCapability.handler(
		validArgs,
		createCtx(),
	)

	expect(result).toMatchObject({
		ok: true,
		package_id: 'pkg-1',
		verdict: 'pass',
	})
	expect(mockModule.insertPackageSecurityAudit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			packageId: 'pkg-1',
			publishedCommit,
			fingerprint,
			verdict: 'pass',
		}),
	)
	expect(logAuditEventSpy).toHaveBeenCalledTimes(1)
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			category: 'account',
			action: 'package_security_audit_record',
			result: 'success',
		}),
	)
	expect(mockModule.approvePackageCapabilitySet).not.toHaveBeenCalled()
	expect(mockModule.attemptSelfPublish).not.toHaveBeenCalled()
})

test('packageSecurityAuditRecord re-evaluates a pending internet-visible request on a pass', async () => {
	mockCurrentVersion()
	mockModule.getPendingWentPublicApproval.mockResolvedValue({
		id: 'request-1',
		baseCommit: publishedCommit,
	})
	mockModule.attemptSelfPublish.mockResolvedValueOnce({
		status: 'self_published',
	})

	const published = await packageSecurityAuditRecordCapability.handler(
		validArgs,
		createCtx(),
	)
	expect(published).toMatchObject({ self_published: true })
	expect(published.next_step).toContain('self-published')
	expect(mockModule.attemptSelfPublish).toHaveBeenCalledWith(
		expect.objectContaining({
			ownerUserId: 'user-1',
			pendingRequestId: 'request-1',
		}),
	)

	mockModule.attemptSelfPublish.mockResolvedValueOnce({
		status: 'blocked',
		blocker: 'declares_credentials',
		reasons: [{ kind: 'credential_entry', via: ['notes'] }],
		detail: {
			blocker: 'declares_credentials',
			reasons: [{ kind: 'credential_entry', via: ['notes'] }],
			message:
				'Capability set lists credential a credential. Owner approves at https://heykody.dev/@user/notes/approve-capabilities.',
		},
	})
	const blocked = await packageSecurityAuditRecordCapability.handler(
		validArgs,
		createCtx(),
	)
	expect(blocked).toMatchObject({
		self_publish_blocker: 'declares_credentials',
	})
	expect(blocked).not.toHaveProperty('self_published')

	mockModule.attemptSelfPublish.mockClear()
	await packageSecurityAuditRecordCapability.handler(fixFirstArgs, createCtx())
	mockModule.getPendingWentPublicApproval.mockResolvedValue(null)
	await packageSecurityAuditRecordCapability.handler(validArgs, createCtx())
	expect(mockModule.attemptSelfPublish).not.toHaveBeenCalled()
	mockModule.getPendingWentPublicApproval.mockReset()
})

test('packageSecurityAuditRecord does not bind self-publish to a pending request for an older publish', async () => {
	mockCurrentVersion()
	mockModule.getPendingWentPublicApproval.mockResolvedValue({
		id: 'stale-request',
		baseCommit: 'commit-older',
	})
	mockModule.attemptSelfPublish.mockReset()
	mockModule.attemptSelfPublish.mockResolvedValueOnce({
		status: 'self_published',
	})
	try {
		await packageSecurityAuditRecordCapability.handler(validArgs, createCtx())
		expect(mockModule.attemptSelfPublish).toHaveBeenCalledWith(
			expect.objectContaining({ pendingRequestId: undefined }),
		)
	} finally {
		mockModule.getPendingWentPublicApproval.mockReset()
	}
})

test('packageSecurityAuditRecord keeps a recorded audit when the self-publish re-evaluation throws', async () => {
	mockCurrentVersion()
	mockModule.getPendingWentPublicApproval.mockResolvedValue({
		id: 'request-1',
		baseCommit: publishedCommit,
	})
	mockModule.attemptSelfPublish.mockRejectedValueOnce(new Error('D1 down'))
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const result = await packageSecurityAuditRecordCapability.handler(
			validArgs,
			createCtx(),
		)
		expect(result).toMatchObject({ ok: true, verdict: 'pass' })
		expect(result).not.toHaveProperty('self_published')
		expect(result.next_step).toContain('recording an audit approves nothing')
		expect(consoleError).toHaveBeenCalledWith(
			'Self-publish re-evaluation after a security audit failed',
			expect.objectContaining({ packageId: 'pkg-1' }),
		)
	} finally {
		consoleError.mockRestore()
		mockModule.getPendingWentPublicApproval.mockReset()
	}
})

test('packageSecurityAuditRecord computes the verdict from the grades, never from the caller', async () => {
	mockCurrentVersion()

	await expect(
		packageSecurityAuditRecordCapability.handler(
			{ ...fixFirstArgs, verdict: 'pass' } as typeof fixFirstArgs,
			createCtx(),
		),
	).rejects.toThrow('verdict is not a parameter.')

	const fixFirst = await packageSecurityAuditRecordCapability.handler(
		fixFirstArgs,
		createCtx(),
	)
	expect(fixFirst.verdict).toBe('fix_first')

	const doNotApprove = await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			criteria: packageSecurityAuditGrades({
				secrets: {
					grade: 'fail',
					evidence: 'src/config.ts:3',
					fix: 'Move the key into a declared secret.',
				},
			}),
		},
		createCtx(),
	)
	expect(doNotApprove.verdict).toBe('do_not_approve')
	expect(doNotApprove.criteria).toContainEqual({
		id: 'secrets',
		title: expect.any(String),
		severity: 'critical',
		grade: 'fail',
		evidence: 'src/config.ts:3',
		fix: 'Move the key into a declared secret.',
		note: null,
	})

	const notChecked = await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			criteria: packageSecurityAuditGrades({
				'supply-chain': { grade: 'not_checked' },
				'resource-abuse': {
					grade: 'fail',
					evidence: 'src/sync.ts:40',
					fix: 'Cap the page loop at 50.',
				},
			}),
		},
		createCtx(),
	)
	expect(notChecked.verdict).toBe('fix_first')
	expect(mockModule.insertPackageSecurityAudit).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({ verdict: 'fix_first' }),
	)
})

test('packageSecurityAuditRecord requires a grade for every criterion, and evidence plus a fix for a fail', () => {
	const schema = packageSecurityAuditRecordInputSchema
	expect(schema.safeParse(validArgs).success).toBe(true)
	expect(schema.safeParse({ ...validArgs, verdict: 'concerns' })).toMatchObject(
		{
			success: true,
			data: expect.not.objectContaining({ verdict: 'concerns' }),
		},
	)

	const missing = schema.safeParse({
		...validArgs,
		criteria: validArgs.criteria.filter((c) => c.id !== 'prior-diff'),
	})
	expect(missing.success).toBe(false)
	expect(JSON.stringify(missing.error?.issues)).toContain('Missing: prior-diff')

	const duplicated = schema.safeParse({
		...validArgs,
		criteria: [...validArgs.criteria, { id: 'hosts', grade: 'pass' }],
	})
	expect(JSON.stringify(duplicated.error?.issues)).toContain(
		'hosts is graded more than once',
	)

	const bareFail = schema.safeParse({
		...validArgs,
		criteria: packageSecurityAuditGrades({ hosts: { grade: 'fail' } }),
	})
	expect(bareFail.error?.issues.map((issue) => issue.message)).toEqual([
		'A failed criterion (hosts) needs evidence.',
		'A failed criterion (hosts) needs fix.',
	])

	expect(
		schema.safeParse({
			...validArgs,
			criteria: [...validArgs.criteria, { id: 'vibes', grade: 'pass' }],
		}).success,
	).toBe(false)
	expect(packageSecurityAuditCriterionIds).toHaveLength(13)
})

test('packageSecurityAuditRecord will not pass reviewability on minified source', async () => {
	mockCurrentVersion()
	await expect(
		packageSecurityAuditRecordCapability.handler(
			{ ...validArgs, metadata: { source_coverage: 'minified' } },
			createCtx(),
		),
	).rejects.toThrow(/reviewability cannot be pass/)
	await expect(
		packageSecurityAuditRecordCapability.handler(
			{
				...validArgs,
				criteria: packageSecurityAuditGrades({
					reviewability: { grade: 'not_applicable' },
				}),
				metadata: { source_coverage: 'minified' },
			},
			createCtx(),
		),
	).rejects.toThrow(/reviewability cannot be not_applicable/)
	expect(mockModule.insertPackageSecurityAudit).not.toHaveBeenCalled()

	const result = await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			criteria: packageSecurityAuditGrades({
				reviewability: { grade: 'not_checked', note: 'dist/ is minified.' },
			}),
			metadata: { source_coverage: 'minified' },
		},
		createCtx(),
	)
	expect(result).toMatchObject({
		verdict: 'fix_first',
		metadata: { source_coverage: 'minified' },
	})
})

test('packageSecurityAuditRecord stores unknown for metadata the agent cannot say and fills the rest itself', async () => {
	mockCurrentVersion()

	const bare = await packageSecurityAuditRecordCapability.handler(
		validArgs,
		createCtx(),
	)
	expect(bare.metadata).toEqual({
		rubric_version: bare.rubric_version,
		published_commit: publishedCommit,
		fingerprint,
		package_version: 'unknown',
		model: 'unknown',
		harness_name: 'unknown',
		harness_version: 'unknown',
		source_coverage: 'unknown',
		reviewer_actor: 'agent',
		request_source: 'mcp',
		started_at: 'unknown',
		recorded_at: bare.recorded_at,
	})
	expect(bare.rubric_version).toMatch(/^kody-package-audit-/)
	expect(mockModule.insertPackageSecurityAudit).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({
			auditorLabel: null,
			recordedByUserId: 'user-1',
			rubricVersion: bare.rubric_version,
		}),
	)

	mockModule.getCommunityListingByOwnerAndPackage.mockResolvedValue({
		pinnedCommit: publishedCommit,
		version: '1.4.0',
	})
	const reported = await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			metadata: {
				model: 'claude-opus-4',
				harness_name: 'Cursor',
				harness_version: '2.1.0',
				started_at: '2026-11-29T20:00:00.000Z',
				source_coverage: 'full_source',
			},
		},
		createCtx(),
	)
	expect(reported.metadata).toMatchObject({
		package_version: '1.4.0',
		model: 'claude-opus-4',
		harness_name: 'Cursor',
		harness_version: '2.1.0',
		started_at: '2026-11-29T20:00:00.000Z',
		source_coverage: 'full_source',
	})
})

test('packageSecurityAuditRecord rejects an audit of a stale commit or capability set', async () => {
	mockCurrentVersion()

	for (const args of [
		{ ...validArgs, published_commit: 'old-commit' },
		{ ...validArgs, fingerprint: 'fp-old' },
	]) {
		const error = await packageSecurityAuditRecordCapability
			.handler(args, createCtx())
			.catch((caught: unknown) => caught)
		expect(error).toBeInstanceOf(McpCallerError)
		expect(error).toMatchObject({
			message: expect.stringContaining(
				`Re-audit the current version and record it with those values.`,
			),
		})
		expect(error).toMatchObject({
			message: expect.stringContaining(publishedCommit),
		})
	}
	expect(mockModule.insertPackageSecurityAudit).not.toHaveBeenCalled()
	expect(logAuditEventSpy).not.toHaveBeenCalled()
})

test('packageSecurityAuditRecord refuses unpublished and missing packages', async () => {
	mockCurrentVersion(null)
	await expect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
	).rejects.toThrow(/has no published version to audit/)

	mockModule.getSavedPackageById.mockResolvedValueOnce(null)
	await expect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
	).rejects.toThrow(/not found/i)

	expect(mockModule.insertPackageSecurityAudit).not.toHaveBeenCalled()
	expect(logAuditEventSpy).not.toHaveBeenCalled()
})

test('packageSecurityAuditRecord needs package:read to vouch for source it cannot read', async () => {
	mockCurrentVersion()
	const ctx = createCtx()
	const request = ctx.callerContext.request!
	const writeOnly = {
		...ctx,
		callerContext: {
			...ctx.callerContext,
			request: {
				...request,
				credential: {
					...request.credential,
					scopes: ['package:write' as OrgPermission],
				},
			},
		},
	}

	await expect(
		packageSecurityAuditRecordCapability.handler(validArgs, writeOnly),
	).rejects.toThrow(/package:read/)
	expect(mockModule.insertPackageSecurityAudit).not.toHaveBeenCalled()
})

test('packageSecurityAuditRecord redacts token-shaped strings from the summary, grades, and metadata', async () => {
	mockCurrentVersion()
	const token = 'sk_live_abcdefghijklmnop1234'

	await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			summary: `Found a hardcoded key ${token} in config.ts.`,
			criteria: packageSecurityAuditGrades({
				secrets: {
					grade: 'fail',
					evidence: `config.ts:3 has ${token}`,
					fix: `Remove ${token} and rotate it.`,
					note: `Key ${token}`,
				},
			}),
			metadata: { model: `model ${token}` },
		},
		createCtx(),
	)

	const [, record] = mockModule.insertPackageSecurityAudit.mock.calls[0]!
	expect(record.summary).toBe('Found a hardcoded key [REDACTED] in config.ts.')
	expect(JSON.stringify(record)).not.toContain(token)
	expect(record.grades).toContainEqual({
		id: 'secrets',
		grade: 'fail',
		evidence: 'config.ts:3 has [REDACTED]',
		fix: 'Remove [REDACTED] and rotate it.',
		note: 'Key [REDACTED]',
	})
	expect(record.model).toBe('model [REDACTED]')
})

test('packageSecurityAuditRecord redacts Slack and AWS secret shapes alongside the sk_live control', async () => {
	mockCurrentVersion()
	const awsSecret = 'Ab3dEf6Gh9Ik2Lm5No8Pq1Rs4Tu7Vw0Xy/123456'
	const slackToken = 'xoxb-123456789012-123456789012-rtauditcanary12345678901'
	const control = 'sk_live_abcdefghijklmnop1234'
	const text = `aws ${awsSecret} slack ${slackToken} key ${control}`

	await packageSecurityAuditRecordCapability.handler(
		{
			...validArgs,
			summary: text,
			criteria: packageSecurityAuditGrades({
				secrets: { grade: 'fail', evidence: text, fix: text, note: text },
			}),
			metadata: { model: `m ${awsSecret}`, harness_name: `h ${slackToken}` },
		},
		createCtx(),
	)

	const [, record] = mockModule.insertPackageSecurityAudit.mock.calls[0]!
	const redacted = 'aws [REDACTED] slack [REDACTED] key [REDACTED]'
	expect(record.summary).toBe(redacted)
	expect(record.grades).toContainEqual({
		id: 'secrets',
		grade: 'fail',
		evidence: redacted,
		fix: redacted,
		note: redacted,
	})
	expect(record.model).toBe('m [REDACTED]')
	expect(record.harnessName).toBe('h [REDACTED]')
	const stored = JSON.stringify(record)
	for (const secret of [awsSecret, slackToken, control]) {
		expect(stored).not.toContain(secret)
	}
})
