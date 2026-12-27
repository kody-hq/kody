import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	abortOrgTransferStaging,
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	startOrgTransferStaging,
} from '#worker/org-transfer/staging-journal.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	mcpClientHubTransferStub,
	mcpTransferStagingStorageKey,
	type McpHubServerTransfer,
} from './hub-transfer.ts'
import { mcpOAuthScopeLimitKey } from './oauth-scopes.ts'
import { mcpToolLimitKey } from './tool-limit.ts'
import { mcpOAuthRefreshTokenStorageKey } from './oauth-token-recovery.ts'
import {
	openMcpOAuthStorageValue,
	sealMcpOAuthStorageValue,
} from './sealed-oauth-storage.ts'

function hubFor(userId: ReturnType<typeof ownerIdFromStored>) {
	return env.MCP_CLIENT_HUB.get(
		env.MCP_CLIENT_HUB.idFromName(mcpClientHubDurableObjectName(userId)),
	)
}

async function startHubTransfer(to: string) {
	const journal = {
		transferId: crypto.randomUUID(),
		from: 'hub-source',
		to,
		fingerprint: 'hub-transfer',
		storageIds: [],
	}
	await startOrgTransferStaging(env.APP_DB, journal)
	return journal
}

function stagedServer(serverId: string): McpHubServerTransfer {
	return {
		row: {
			id: serverId,
			name: 'Staged server',
			server_url: 'https://example.test/mcp',
			callback_url: 'https://example.test/callback',
			client_id: null,
			auth_url: 'https://example.test/authorize',
			server_options: null,
		},
		entries: [],
		permissions: { oauthScopes: null, allowedTools: null },
	}
}

test('only the winning MCP transfer stage can be rolled back, including across legacy clients', async () => {
	const userId = ownerIdFromStored(`hub-stage-${crypto.randomUUID()}`)
	const hub = mcpClientHubTransferStub({ env, userId })
	const serverId = 'stage-server'
	const transfer = stagedServer(serverId)
	const { transferId } = await startHubTransfer(userId)
	const stages = ['first', 'second'].map((stageId) => ({
		transferId,
		stageId,
		transfer,
	}))
	const results = await Promise.all(
		stages.map((stage) => hub.stageServerForTransfer(stage)),
	)
	expect(results.filter((result) => result.ok)).toHaveLength(1)
	const winner = stages[results.findIndex((result) => result.ok)]!
	const loser = stages[results.findIndex((result) => !result.ok)]!
	expect(await hub.stageServerForTransfer(winner)).toEqual({ ok: true })
	await hub.discardServerTransferStage({ serverId, stageId: loser.stageId })
	await hub.discardTransferredServer({ serverId })
	expect(await hub.listServerIdsForTransfer()).toEqual([serverId])
	await hub.discardServerTransferStage({ serverId, stageId: winner.stageId })
	expect(await hub.listServerIdsForTransfer()).toEqual([])

	// A delayed duplicate discard cannot remove an older client's new import.
	expect(await hub.importServerForTransfer(transfer)).toEqual({ ok: true })
	await hub.discardServerTransferStage({ serverId, stageId: winner.stageId })
	expect(await hub.listServerIdsForTransfer()).toEqual([serverId])
	await hub.discardTransferredServer({ serverId })
	expect(await hub.listServerIdsForTransfer()).toEqual([])
})

test.each(['list', 'import'])(
	'an abandoned MCP import can be retried after abort and eviction via %s',
	async (recovery) => {
		const userId = ownerIdFromStored(`hub-retry-${crypto.randomUUID()}`)
		const hub = mcpClientHubTransferStub({ env, userId })
		const serverId = 'abandoned-server'
		const oldKey = mcpOAuthRefreshTokenStorageKey(serverId)
		const abandoned = await startHubTransfer(userId)
		const first = {
			transferId: abandoned.transferId,
			stageId: crypto.randomUUID(),
			transfer: stagedServer(serverId),
		}
		first.transfer.entries.push([oldKey, { refresh_token: 'stale' }])
		expect(await hub.stageServerForTransfer(first)).toEqual({ ok: true })
		// The worker dies before sending the discard. The journal outlives it.
		await abortOrgTransferStaging(env.APP_DB, abandoned.transferId)
		await evictDurableObject(hubFor(userId))
		if (recovery === 'list')
			expect(await hub.listServerIdsForTransfer()).toEqual([])
		const retry = await startHubTransfer(userId)
		const stageId = crypto.randomUUID()
		expect(
			await hub.stageServerForTransfer({
				transferId: retry.transferId,
				stageId,
				transfer: stagedServer(serverId),
			}),
		).toEqual({ ok: true })
		await runInDurableObject(hubFor(userId), async (_instance, state) => {
			expect(await state.storage.get(oldKey)).toBeUndefined()
		})
		await hub.discardServerTransferStage({ serverId, stageId: first.stageId })
		await runInDurableObject(hubFor(userId), async (instance) => {
			await expect(instance.stageServerForTransfer(first)).rejects.toThrow(
				/no longer active/,
			)
			await expect(
				instance.connectTransferredServer({ serverId }),
			).rejects.toThrow(/not committed/)
		})
		await markOrgTransferStagingVerified(env.APP_DB, retry)
		await env.APP_DB.batch(
			commitOrgTransferStagingStatements(env.APP_DB, retry),
		)
		await evictDurableObject(hubFor(userId))
		await hub.discardServerTransferStage({ serverId, stageId })
		expect(await hub.listServerIdsForTransfer()).toEqual([serverId])
		await expect(
			hub.connectTransferredServer({ serverId }),
		).resolves.toMatchObject({ serverId, state: 'authenticating' })
	},
)

test('a transfer needs the original permissions even when retried across hub versions', async () => {
	const userId = ownerIdFromStored(`hub-limits-${crypto.randomUUID()}`)
	const hub = mcpClientHubTransferStub({ env, userId })
	const serverId = 'limited-server'
	const transfer = stagedServer(serverId)
	const { transferId } = await startHubTransfer(userId)
	const stageId = crypto.randomUUID()
	const stage = async () =>
		hub.stageServerForTransfer({ transferId, stageId, transfer })
	delete transfer.permissions
	await expect(stage()).rejects.toThrow(/permissions/)
	await expect(
		Promise.resolve(hub.importServerForTransfer(transfer)),
	).rejects.toThrow(/permissions/)
	transfer.permissions = { oauthScopes: ['read'], allowedTools: ['read_task'] }
	await expect(stage()).rejects.toThrow(/permissions/)
	transfer.entries.push([mcpOAuthScopeLimitKey(serverId), ['read']])
	await expect(stage()).rejects.toThrow(/permissions/)
	expect(await hub.listServerIdsForTransfer()).toEqual([])
	transfer.entries.push([mcpToolLimitKey(serverId), ['read_task']])
	expect(await stage()).toEqual({ ok: true })
	expect(await stage()).toEqual({ ok: true })
	await runInDurableObject(hubFor(userId), async (_instance, state) => {
		await state.storage.delete(mcpOAuthScopeLimitKey(serverId))
	})
	await expect(stage()).rejects.toThrow(/permissions/)
	await hub.discardServerTransferStage({ serverId, stageId })
	expect(await hub.listServerIdsForTransfer()).toEqual([])
})

test('staging refuses duplicate, malformed or leftover limits before writing any state', async () => {
	const userId = ownerIdFromStored(`hub-verify-${crypto.randomUUID()}`)
	const serverId = 'limited-import'
	const transfer = stagedServer(serverId)
	const key = mcpToolLimitKey(serverId)
	await runInDurableObject(hubFor(userId), async (instance, state) => {
		transfer.entries = [
			[key, ['read']],
			[key, ['read']],
		]
		await expect(instance.importServerForTransfer(transfer)).rejects.toThrow(
			/Duplicate/,
		)
		transfer.entries = [[key, ['*']]]
		await expect(instance.importServerForTransfer(transfer)).rejects.toThrow(
			/invalid MCP permissions/,
		)
		transfer.entries = []
		await state.storage.put(key, ['read'])
		await expect(instance.importServerForTransfer(transfer)).rejects.toThrow(
			/already exist/,
		)
		expect(
			await state.storage.get(mcpTransferStagingStorageKey(serverId)),
		).toBeUndefined()
		expect(await state.storage.get(key)).toEqual(['read'])
	})
})

test('direct registration cannot replace a staged server or inherit its credentials', async () => {
	const userId = ownerIdFromStored('stage-add-' + crypto.randomUUID())
	const serverId = 'stage-add'
	const hub = hubFor(userId)
	await hub.getSnapshot()
	const transfer = stagedServer(serverId)
	await expect(
		mcpClientHubTransferStub({ env, userId }).importServerForTransfer(transfer),
	).resolves.toEqual({ ok: true })
	await runInDurableObject(hub, async (instance, state) => {
		const input = {
			serverId,
			name: 'existing',
			url: 'https://example.invalid/mcp',
			callbackUrl: transfer.row.callback_url,
		}
		await expect(
			instance.addToolLimitedServer({ ...input, allowedTools: ['list'] }),
		).rejects.toThrow(/new server/)
		await expect(instance.addServer(input)).rejects.toThrow(/new server/)
		expect(await state.storage.get(mcpToolLimitKey(serverId))).toBeUndefined()
		expect(
			await state.storage.get(mcpTransferStagingStorageKey(serverId)),
		).toMatchObject({ row: transfer.row })
	})
})

test('activation verifies the stored limits and accepts an unscoped legacy stage', async () => {
	const userId = ownerIdFromStored(`hub-activate-${crypto.randomUUID()}`)
	const serverId = 'verify-stage'
	const transfer = stagedServer(serverId)
	const key = mcpToolLimitKey(serverId)
	transfer.permissions = { oauthScopes: null, allowedTools: ['read'] }
	transfer.entries = [[key, ['read']]]
	const hub = mcpClientHubTransferStub({ env, userId })
	expect(await hub.importServerForTransfer(transfer)).toEqual({ ok: true })
	await runInDurableObject(hubFor(userId), async (instance, state) => {
		await state.storage.put(key, ['write'])
		await expect(
			instance.connectTransferredServer({ serverId }),
		).rejects.toThrow(/permissions/)
		expect(
			state.storage.sql.exec('SELECT id FROM cf_agents_mcp_servers').toArray(),
		).toEqual([])
		await state.storage.put(mcpTransferStagingStorageKey(serverId), {
			row: transfer.row,
			keys: [],
		})
		await expect(
			instance.connectTransferredServer({ serverId }),
		).rejects.toThrow(/permissions/)
		await state.storage.delete(key)
	})
	await evictDurableObject(hubFor(userId))
	await expect(
		hub.connectTransferredServer({ serverId }),
	).resolves.toMatchObject({ serverId, state: 'authenticating' })
})

test('a server moves between hubs with its stored OAuth state', async () => {
	const fromUserId = ownerIdFromStored(`hub-from-${crypto.randomUUID()}`)
	const toUserId = ownerIdFromStored(`hub-to-${crypto.randomUUID()}`)
	const serverId = 'transfer-server'
	const limitKey = mcpOAuthScopeLimitKey(serverId)
	const toolKey = mcpToolLimitKey(serverId)
	const tokenKey = `/Kody/${serverId}/client-1/token`
	// Seed an authorization still pending (auth_url set) so the import does not
	// dial a real MCP server.
	await hubFor(fromUserId).getSnapshot()
	await runInDurableObject(hubFor(fromUserId), async (_instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO cf_agents_mcp_servers
				(id, name, server_url, callback_url, client_id, auth_url, server_options)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			serverId,
			'Transfer Server',
			'https://mcp.example.com/mcp',
			'https://kody.example.com/mcp-oauth/callback',
			'client-1',
			'https://auth.example.com/authorize',
			JSON.stringify({ transport: { type: 'streamable-http' } }),
		)
		const seeded: Record<string, unknown> = {
			[tokenKey]: { access_token: 'tok', token_type: 'Bearer', scope: 'read' },
			[limitKey]: ['read'],
			[toolKey]: ['show_tasks'],
			[mcpOAuthRefreshTokenStorageKey(serverId)]: { refresh_token: 'r' },
			'/Kody/other-server/client-2/token': { access_token: 'other' },
		}
		for (const [key, value] of Object.entries(seeded)) {
			seeded[key] = await sealMcpOAuthStorageValue({
				env,
				ownerId: state.id.name!,
				key,
				value,
			})
		}
		await state.storage.put(seeded)
	})

	const from = mcpClientHubTransferStub({ env, userId: fromUserId })
	const to = mcpClientHubTransferStub({ env, userId: toUserId })
	const exported = await from.exportServerForTransfer({ serverId })
	expect(exported?.row.id).toBe(serverId)
	expect(exported?.permissions).toEqual({
		oauthScopes: ['read'],
		allowedTools: ['show_tasks'],
	})
	expect(exported?.entries.map(([key]) => key).sort()).toEqual(
		[
			tokenKey,
			limitKey,
			toolKey,
			mcpOAuthRefreshTokenStorageKey(serverId),
		].sort(),
	)

	expect(await to.listServerIdsForTransfer()).toEqual([])
	expect(await to.importServerForTransfer(exported!)).toEqual({ ok: true })
	expect(await to.listServerIdsForTransfer()).toEqual([serverId])
	// Staged, not registered: a restore before commit cannot dial it.
	await runInDurableObject(hubFor(toUserId), async (_instance, state) => {
		expect(
			state.storage.sql.exec('SELECT id FROM cf_agents_mcp_servers').toArray(),
		).toEqual([])
		// Resealed for the destination owner: ciphertext at rest, never the
		// source hub's ciphertext.
		expect(await state.storage.get(limitKey)).toEqual(['read'])
		expect(await state.storage.get(toolKey)).toEqual(['show_tasks'])
		const raw = await state.storage.get(tokenKey)
		expect(raw).toMatch(/^v2\./)
		expect(JSON.stringify(raw)).not.toContain('tok')
		expect(
			await openMcpOAuthStorageValue({
				env,
				ownerId: state.id.name!,
				key: tokenKey,
				value: raw,
			}),
		).toEqual({ access_token: 'tok', token_type: 'Bearer', scope: 'read' })
		expect(
			await state.storage.get(mcpOAuthRefreshTokenStorageKey(serverId)),
		).toMatch(/^v2\./)
	})
	expect(await to.importServerForTransfer(exported!)).toEqual({
		ok: false,
		reason: 'already_registered',
	})

	const rollbackUserId = ownerIdFromStored(
		`hub-rollback-${crypto.randomUUID()}`,
	)
	const rolledBack = mcpClientHubTransferStub({ env, userId: rollbackUserId })
	await rolledBack.importServerForTransfer(exported!)
	await rolledBack.discardTransferredServer({ serverId })
	expect(await rolledBack.listServerIdsForTransfer()).toEqual([])
	await runInDurableObject(hubFor(rollbackUserId), async (_instance, state) => {
		expect([...(await state.storage.list()).keys()]).toEqual([])
	})

	await expect(
		to.connectTransferredServer({ serverId }),
	).resolves.toMatchObject({ serverId, state: 'authenticating' })
	expect(await to.listServerIdsForTransfer()).toEqual([serverId])
	await runInDurableObject(hubFor(toUserId), async (instance, state) => {
		await expect(
			instance.callTool({ serverId, toolName: 'delete_task', args: {} }),
		).rejects.toThrow(/does not allow/)
		expect(
			await openMcpOAuthStorageValue({
				env,
				ownerId: state.id.name!,
				key: tokenKey,
				value: await state.storage.get(tokenKey),
			}),
		).toEqual({ access_token: 'tok', token_type: 'Bearer', scope: 'read' })
		expect(
			state.storage.sql
				.exec('SELECT id, client_id FROM cf_agents_mcp_servers')
				.toArray(),
		).toEqual([{ id: serverId, client_id: 'client-1' }])
	})

	expect(await to.importServerForTransfer(exported!)).toEqual({
		ok: false,
		reason: 'already_registered',
	})
	const third = mcpClientHubTransferStub({
		env,
		userId: ownerIdFromStored(`hub-third-${crypto.randomUUID()}`),
	})
	expect(
		await third.importServerForTransfer({
			...exported!,
			entries: [['/Kody/other-server/client-2/token', {}]],
		}),
	).toEqual({ ok: false, reason: 'foreign_storage_key' })

	await from.removeServerForTransfer({ serverId })
	expect(await from.exportServerForTransfer({ serverId })).toBeNull()
	await runInDurableObject(hubFor(fromUserId), async (_instance, state) => {
		expect(await state.storage.get(tokenKey)).toBeUndefined()
		expect(await state.storage.get(limitKey)).toBeUndefined()
		expect(await state.storage.get(toolKey)).toBeUndefined()
		expect(
			await state.storage.get(mcpOAuthRefreshTokenStorageKey(serverId)),
		).toBeUndefined()
		expect(
			await openMcpOAuthStorageValue({
				env,
				ownerId: state.id.name!,
				key: '/Kody/other-server/client-2/token',
				value: await state.storage.get('/Kody/other-server/client-2/token'),
			}),
		).toEqual({ access_token: 'other' })
	})
})

test('transfer carries sealed static headers as a sidecar, never in the row', async () => {
	const userId = ownerIdFromStored(`hub-headers-${crypto.randomUUID()}`)
	const serverId = 'bearer-server'
	const bearer = 'Bearer static-secret-value'
	await hubFor(userId).getSnapshot()
	await runInDurableObject(hubFor(userId), async (_instance, state) => {
		state.storage.sql.exec(
			`INSERT INTO cf_agents_mcp_servers
				(id, name, server_url, callback_url, client_id, auth_url, server_options)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			serverId,
			'Bearer Server',
			'https://mcp.example.com/mcp',
			'https://kody.example.com/mcp-oauth/callback',
			null,
			'https://auth.example.com/authorize',
			JSON.stringify({ transport: { type: 'streamable-http' } }),
		)
		const key = `mcp-static-transport-headers/${serverId}`
		await state.storage.put(
			key,
			await sealMcpOAuthStorageValue({
				env,
				ownerId: state.id.name!,
				key,
				value: { authorization: bearer },
			}),
		)
	})
	// Transfer carries the sealed headers as a sidecar, never in the row.
	const exported = await mcpClientHubTransferStub({
		env,
		userId,
	}).exportServerForTransfer({ serverId })
	expect(exported?.row.server_options).not.toContain('static-secret-value')
	expect(exported?.entries).toContainEqual([
		`mcp-static-transport-headers/${serverId}`,
		{ authorization: bearer },
	])
})
