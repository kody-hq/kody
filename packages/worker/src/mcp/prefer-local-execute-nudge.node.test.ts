import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { preferLocalExecuteNudgeWarning } from '#universal/prefer-local-cli-execute.ts'
import { claimPreferLocalExecuteNudge } from './prefer-local-execute-nudge.ts'

function setup(clientName: string, db: DatabaseSync) {
	const env = {
		APP_DB: createD1FromSqlite(db),
		OAUTH_PROVIDER: { lookupClient: async () => ({ clientName }) },
	} as unknown as Env
	return {
		env,
		callerContext: createMcpCallerContext({
			baseUrl: 'https://example.com',
			source: { kind: 'mcp-oauth' },
			oauthClientId: `claim-${clientName}`,
			user: {
				userId: personIdFromStored('user-example'),
				email: 'example@example.com',
				displayName: 'Example',
			},
		}),
		conversationId: 'conversation',
		callerSuppliedConversationId: true,
		durationMs: 1,
	}
}

test.each(['stateful', 'stateless'] as const)(
	'dedupes across requests and lanes, starting in %s',
	async (lane) => {
		using db = new DatabaseSync(':memory:')
		db.exec(
			readFileSync(
				new URL(
					'../../migrations/0488-mcp-cli-execute-nudge-claims.sql',
					import.meta.url,
				),
				'utf8',
			),
		)
		using info = vi.spyOn(console, 'info').mockImplementation(() => {})
		const input = setup('Grok Bot', db)
		const duplicateLane = lane === 'stateful' ? 'stateless' : 'stateful'
		expect(await claimPreferLocalExecuteNudge({ ...input, lane })).toBe(
			preferLocalExecuteNudgeWarning,
		)
		expect(await claimPreferLocalExecuteNudge({ ...input, lane })).toBeNull()
		expect(
			await claimPreferLocalExecuteNudge({
				...setup('Grok Bot', db),
				lane: duplicateLane,
			}),
		).toBeNull()
		expect(
			await claimPreferLocalExecuteNudge({
				...input,
				lane,
				conversationId: ' ',
			}),
		).toBeNull()
		expect(info).toHaveBeenCalledTimes(1)
		expect(info.mock.calls[0]?.[0]).toBe('mcp-event')
		expect(JSON.parse(String(info.mock.calls[0]?.[1]))).toMatchObject({
			message: 'cli-execute-nudge-delivered',
			context: { mcpClientKind: 'grok-bot', lane },
		})
		expect(
			await claimPreferLocalExecuteNudge({
				...input,
				lane,
				conversationId: 'new',
			}),
		).toBe(preferLocalExecuteNudgeWarning)
	},
)

test('skips dynamically registered web and unknown clients, and fails open on storage errors', async () => {
	using db = new DatabaseSync(':memory:')
	using info = vi.spyOn(console, 'info').mockImplementation(() => {})
	for (const clientName of ['ChatGPT', 'Example Client', 'Claude Code']) {
		expect(
			await claimPreferLocalExecuteNudge({
				...setup(clientName, db),
				lane: 'stateless',
			}),
		).toBeNull()
	}
	expect(info).toHaveBeenCalledTimes(1)
	expect(info.mock.calls[0]?.[0]).toContain(
		'"label":"mcp-cli-execute-nudge-claim"',
	)
})
