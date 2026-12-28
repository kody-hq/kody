import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpServerRef } from '@kody-internal/shared/mcp-servers.ts'
import { getCachedMcpClientHubSnapshot } from '#worker/mcp-client/hub-client.ts'
import { listEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import type { McpServerSnapshot } from '#worker/mcp-client/types.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export async function loadEnabledMcpServerRefs(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
}): Promise<ReadonlyArray<McpServerRef>> {
	try {
		// Per-owner 30s cache (bound org id): registry assembly runs on every
		// execute / package invocation, so this must not cost a D1 read per
		// call. Include package-locked servers so an approved package export
		// imported into execute can still dispatch kody.mcp["server"].$tools.tool —
		// assertCanUseMcpServer enforces the grant at call time via the
		// bundler stamp (secret-authority ALS), not via this listing filter.
		const refs = await listEnabledMcpServerRefsCached({
			env: input.env,
			userId: input.userId,
		})
		return refs.map((ref) => ({
			serverId: ref.serverId,
			name: ref.name,
		}))
	} catch (error) {
		reportHandledError('load-enabled-mcp-server-refs', error)
		// A missing/unavailable settings table must not break builtin
		// capabilities; the caller just sees no MCP server domains.
		// Hot: every registry build reads this, so a failure logs once per build.
		return []
	}
}

export async function loadMcpServerSnapshots(input: {
	env: Env
	userId: OwnerId
	refs: ReadonlyArray<McpServerRef>
}): Promise<Array<McpServerSnapshot | null>> {
	if (input.refs.length === 0) return []
	try {
		const hubSnapshot = await getCachedMcpClientHubSnapshot({
			env: input.env,
			userId: input.userId,
		})
		return input.refs.map(
			(ref) =>
				hubSnapshot.servers.find(
					(server) => server.serverId === ref.serverId,
				) ?? null,
		)
	} catch (error) {
		reportHandledError('load-mcp-server-snapshots', error)
		// A hub that cannot be reached must not break builtin capabilities.
		// Hot: every registry build reads this, so a failure logs once per build.
		return input.refs.map(() => null)
	}
}
