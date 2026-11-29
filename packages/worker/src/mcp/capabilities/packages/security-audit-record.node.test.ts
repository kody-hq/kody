import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'

const mockModule = vi.hoisted(() => ({
	getSavedPackageById: vi.fn(),
	resolvePackageOwnerContext: vi.fn(),
	loadCapabilityApprovalSummary: vi.fn(),
	approvePackageCapabilitySet: vi.fn(),
	insertPackageSecurityAudit: vi.fn(),
	getPendingWentPublicApproval: vi.fn(),
	attemptSelfPublish: vi.fn(),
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

const { packageSecurityAuditRecordCapability } =
	await import('./security-audit-record.ts')

const publishedCommit = '34f338c19f91c698c3a28edd2992e0ab87dcb4e0'
const fingerprint = 'fp-current'

beforeEach(() => {
	logAuditEventSpy.mockReturnValue(
		Effect.succeed({ persisted: false, failedSinks: [] }),
	)
	mockModule.getPendingWentPublicApproval.mockReturnValue(Effect.succeed(null))
})

function createCtx(userId = 'user-1') {
	mockModule.resolvePackageOwnerContext.mockReturnValue(
		Effect.succeed({
			ownerUserId: userId,
			ownerScope: 'user',
			ownerEmail: 'user@example.com',
			actorUserId: userId,
		}),
	)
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
	mockModule.getSavedPackageById.mockReturnValue(
		Effect.succeed(createSavedPackage()),
	)
	mockModule.loadCapabilityApprovalSummary.mockReturnValue(
		Effect.succeed({
			publishedCommit: commit,
			capabilitySet: { entries: [], fingerprint },
		}),
	)
	mockModule.insertPackageSecurityAudit.mockImplementation(
		(_db: unknown, record: Record<string, unknown>) =>
			Effect.sync(() => ({
				...record,
				createdAt: record['recordedAt'],
			})),
	)
}

const validArgs = {
	package_id: 'pkg-1',
	published_commit: publishedCommit,
	fingerprint,
	verdict: 'pass' as const,
	summary: 'Only FATHOM_API_KEY, only sent to api.usefathom.com.',
	auditor: 'Audit Agent',
}

test('packageSecurityAuditRecord stores the audit for the current version, audit-logs it, and approves nothing', async () => {
	mockCurrentVersion()

	const result = await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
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
	mockModule.getPendingWentPublicApproval.mockReturnValue(
		Effect.succeed({
			id: 'request-1',
			baseCommit: publishedCommit,
		}),
	)
	mockModule.attemptSelfPublish.mockReturnValueOnce(
		Effect.succeed({
			status: 'self_published',
		}),
	)

	const published = await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
	)
	expect(published).toMatchObject({ self_published: true })
	expect(published.next_step).toContain('self-published')
	expect(mockModule.attemptSelfPublish).toHaveBeenCalledWith(
		expect.objectContaining({
			ownerUserId: 'user-1',
			pendingRequestId: 'request-1',
		}),
	)

	mockModule.attemptSelfPublish.mockReturnValueOnce(
		Effect.succeed({
			status: 'blocked',
			blocker: 'declares_credentials',
			reasons: [{ kind: 'credential_entry', via: ['notes'] }],
			detail: {
				blocker: 'declares_credentials',
				reasons: [{ kind: 'credential_entry', via: ['notes'] }],
				message:
					'Capability set lists credential a credential. Owner approves at https://heykody.dev/@user/notes/approve-capabilities.',
			},
		}),
	)
	const blocked = await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
	)
	expect(blocked).toMatchObject({
		self_publish_blocker: 'declares_credentials',
	})
	expect(blocked).not.toHaveProperty('self_published')

	mockModule.attemptSelfPublish.mockClear()
	await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(
			{ ...validArgs, verdict: 'concerns' },
			createCtx(),
		),
	)
	mockModule.getPendingWentPublicApproval.mockReturnValue(Effect.succeed(null))
	await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
	)
	expect(mockModule.attemptSelfPublish).not.toHaveBeenCalled()
	mockModule.getPendingWentPublicApproval.mockReset()
})

test('packageSecurityAuditRecord does not bind self-publish to a pending request for an older publish', async () => {
	mockCurrentVersion()
	mockModule.getPendingWentPublicApproval.mockReturnValue(
		Effect.succeed({
			id: 'stale-request',
			baseCommit: 'commit-older',
		}),
	)
	mockModule.attemptSelfPublish.mockReset()
	mockModule.attemptSelfPublish.mockReturnValueOnce(
		Effect.succeed({
			status: 'self_published',
		}),
	)
	try {
		await runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
		)
		expect(mockModule.attemptSelfPublish).toHaveBeenCalledWith(
			expect.objectContaining({ pendingRequestId: undefined }),
		)
	} finally {
		mockModule.getPendingWentPublicApproval.mockReset()
	}
})

test('packageSecurityAuditRecord keeps a recorded audit when the self-publish re-evaluation throws', async () => {
	mockCurrentVersion()
	mockModule.getPendingWentPublicApproval.mockReturnValue(
		Effect.succeed({
			id: 'request-1',
			baseCommit: publishedCommit,
		}),
	)
	mockModule.attemptSelfPublish.mockReturnValueOnce(
		Effect.fail(new Error('D1 down')),
	)
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const result = await runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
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

test('packageSecurityAuditRecord leaves the auditor blank so the page credits the recorder', async () => {
	mockCurrentVersion()

	await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(
			{ ...validArgs, auditor: '  ' },
			createCtx(),
		),
	)

	expect(mockModule.insertPackageSecurityAudit).toHaveBeenCalledWith(
		{},
		expect.objectContaining({ auditorLabel: null }),
	)
})

test('packageSecurityAuditRecord rejects an audit of a stale commit or capability set', async () => {
	mockCurrentVersion()

	for (const args of [
		{ ...validArgs, published_commit: 'old-commit' },
		{ ...validArgs, fingerprint: 'fp-old' },
	]) {
		const error = await runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(args, createCtx()),
		).catch((caught: unknown) => caught)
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
		runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
		),
	).rejects.toThrow(/has no published version to audit/)

	mockModule.getSavedPackageById.mockReturnValueOnce(Effect.succeed(null))
	await expect(
		runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(validArgs, createCtx()),
		),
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
		runCapabilityEffect(
			packageSecurityAuditRecordCapability.handler(validArgs, writeOnly),
		),
	).rejects.toThrow(/package:read/)
	expect(mockModule.insertPackageSecurityAudit).not.toHaveBeenCalled()
})

test('packageSecurityAuditRecord redacts token-shaped strings from the summary', async () => {
	mockCurrentVersion()

	await runCapabilityEffect(
		packageSecurityAuditRecordCapability.handler(
			{
				...validArgs,
				summary:
					'Found a hardcoded key sk_live_abcdefghijklmnop1234 in config.ts.',
			},
			createCtx(),
		),
	)

	const [, record] = mockModule.insertPackageSecurityAudit.mock.calls[0]!
	expect(record.summary).toBe('Found a hardcoded key [REDACTED] in config.ts.')
})
