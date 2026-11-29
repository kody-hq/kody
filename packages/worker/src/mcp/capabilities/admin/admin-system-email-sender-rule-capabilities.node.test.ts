import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import type * as EmailSenderRules from '#worker/email/sender-rules.ts'
import { systemEmailOwnerId } from '#worker/email/system-email.ts'
import {
	auditEventSummaries,
	logAuditEventSpy,
} from '#worker/test-support/audit-log-spy.ts'

const mocks = vi.hoisted(() => ({
	listEmailSenderRules: vi.fn<typeof EmailSenderRules.listEmailSenderRules>(),
	upsertEmailSenderRule: vi.fn<typeof EmailSenderRules.upsertEmailSenderRule>(),
	deleteEmailSenderRule: vi.fn<typeof EmailSenderRules.deleteEmailSenderRule>(),
}))

vi.mock('#worker/email/sender-rules.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EmailSenderRules>()
	return {
		...actual,
		listEmailSenderRules: mocks.listEmailSenderRules,
		upsertEmailSenderRule: mocks.upsertEmailSenderRule,
		deleteEmailSenderRule: mocks.deleteEmailSenderRule,
	}
})

const { adminSystemEmailSenderRuleListCapability } =
	await import('./admin-system-email-sender-rule-list.ts')
const { adminSystemEmailSenderRuleSetCapability } =
	await import('./admin-system-email-sender-rule-set.ts')
const { adminSystemEmailSenderRuleDeleteCapability } =
	await import('./admin-system-email-sender-rule-delete.ts')

function createContext(roles: Array<string>) {
	return {
		env: { APP_DB: {} as D1Database } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('admin-user'),
				username: 'admin',
				email: 'admin@example.com',
				displayName: 'Admin',
				roles,
			},
		}),
	}
}

test('admin system email sender rules require admin and operate on systemEmailOwnerId', async () => {
	await expect(
		runCapabilityEffect(
			adminSystemEmailSenderRuleListCapability.handler(
				{},
				createContext(['user']),
			),
		),
	).rejects.toThrow('lacks required role "admin"')
	await expect(
		runCapabilityEffect(
			adminSystemEmailSenderRuleSetCapability.handler(
				{ kind: 'domain', value: 'spam.example', effect: 'block' },
				createContext(['user']),
			),
		),
	).rejects.toThrow('lacks required role "admin"')
	await expect(
		runCapabilityEffect(
			adminSystemEmailSenderRuleDeleteCapability.handler(
				{ rule_id: 'rule-1' },
				createContext(['user']),
			),
		),
	).rejects.toThrow('lacks required role "admin"')
	expect(mocks.listEmailSenderRules).not.toHaveBeenCalled()
	expect(mocks.upsertEmailSenderRule).not.toHaveBeenCalled()
	expect(mocks.deleteEmailSenderRule).not.toHaveBeenCalled()
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			category: 'auth',
			action: 'mcp_capability_denied',
			result: 'failure',
			reason: 'role',
		}),
	)

	const rule = {
		id: 'system-rule-1',
		userId: systemEmailOwnerId,
		kind: 'address' as const,
		value: 'spammer@example.com',
		effect: 'quarantine' as const,
		note: '',
		createdAt: '2026-07-01T00:00:00.000Z',
		updatedAt: '2026-07-01T00:00:00.000Z',
	}
	mocks.listEmailSenderRules.mockReturnValueOnce(Effect.succeed([rule]))
	mocks.upsertEmailSenderRule.mockReturnValueOnce(Effect.succeed(rule))
	mocks.deleteEmailSenderRule.mockReturnValueOnce(Effect.succeed(true))

	const ctx = createContext(['admin'])
	const list = await runCapabilityEffect(
		adminSystemEmailSenderRuleListCapability.handler({}, ctx),
	)
	expect(mocks.listEmailSenderRules).toHaveBeenCalledWith({
		db: ctx.env.APP_DB,
		userId: systemEmailOwnerId,
	})
	expect(list).toEqual({
		ownerId: systemEmailOwnerId,
		rules: [
			{
				id: 'system-rule-1',
				kind: 'address',
				value: 'spammer@example.com',
				effect: 'quarantine',
				note: '',
				created_at: '2026-07-01T00:00:00.000Z',
				updated_at: '2026-07-01T00:00:00.000Z',
			},
		],
	})

	const set = await runCapabilityEffect(
		adminSystemEmailSenderRuleSetCapability.handler(
			{
				kind: 'address',
				value: 'spammer@example.com',
				effect: 'quarantine',
			},
			ctx,
		),
	)
	expect(mocks.upsertEmailSenderRule).toHaveBeenCalledWith({
		db: ctx.env.APP_DB,
		userId: systemEmailOwnerId,
		kind: 'address',
		value: 'spammer@example.com',
		effect: 'quarantine',
		note: undefined,
	})
	expect(set.ownerId).toBe(systemEmailOwnerId)
	expect(set.rule.id).toBe('system-rule-1')

	const deleted = await runCapabilityEffect(
		adminSystemEmailSenderRuleDeleteCapability.handler(
			{ rule_id: 'system-rule-1' },
			ctx,
		),
	)
	expect(mocks.deleteEmailSenderRule).toHaveBeenCalledWith({
		db: ctx.env.APP_DB,
		userId: systemEmailOwnerId,
		ruleId: 'system-rule-1',
	})
	expect(deleted).toEqual({
		ownerId: systemEmailOwnerId,
		deleted: true,
	})

	expect(auditEventSummaries()).toEqual(
		expect.arrayContaining([
			'adminSystemEmailSenderRuleList:success',
			'adminSystemEmailSenderRuleSet:success',
			'adminSystemEmailSenderRuleDelete:success',
		]),
	)
})
