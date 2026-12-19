import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { assertCredentialUsesDeclared } from '#worker/credentials/credential-need-enforcement.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { mcpResultSliceMaxChars } from '#worker/mcp-client/large-result.ts'
import { resolveMcpServerSetting } from './shared.ts'

export const mcpServerResultReadCapability = defineDomainCapability(
	capabilityDomainNames.mcpServers,
	{
		name: 'mcpServerResultRead',
		contextRuns: 'allow',
		orgPermission: 'integration:use',
		description:
			'Read a bounded slice of a saved large MCP tool result without replaying the tool. Use server and handle from _kodyLargeResult, then follow nextOffset. Offsets and lengths are UTF-16 code units; concatenate text slices to recover the original JSON. Handles expire after one hour and may be evicted by newer results.',
		keywords: ['mcp', 'result', 'large', 'saved', 'slice', 'read', 'handle'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			server: z.string().min(1),
			handle: z.string().uuid(),
			offset: z.number().int().nonnegative().default(0),
			length: z
				.number()
				.int()
				.min(1)
				.max(mcpResultSliceMaxChars)
				.default(mcpResultSliceMaxChars),
		}),
		outputSchema: z.object({
			text: z.string(),
			offset: z.number(),
			nextOffset: z.number().nullable(),
			totalChars: z.number(),
			bytes: z.number(),
			expiresAt: z.number(),
		}),
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const orgId = ownerIdFromCaller(ctx.callerContext)
			const setting = await resolveMcpServerSetting({
				env: ctx.env,
				userId: orgId,
				server: args.server,
			})
			if (!setting.enabled)
				throw new McpCallerError(
					'This MCP server is disabled. Enable it before reading saved results.',
				)
			const packageStamp =
				ctx.localPackageStamp ??
				attestedPackageStampFromCaller({
					storageContext: ctx.callerContext.storageContext,
				}).packageStamp
			if (packageStamp?.packageId) {
				await assertCredentialUsesDeclared({
					env: ctx.env,
					request: ctx.callerContext.request,
					orgId,
					packageId: packageStamp.packageId,
					references: [{ use: 'key', key: setting.name }],
				})
			}
			const connection = await resolveCredential({
				env: ctx.env,
				orgId,
				actor: ctx.callerContext.request,
				packageStamp,
				baseUrl: ctx.callerContext.baseUrl,
				credential: {
					use: 'mcp-connection',
					serverId: setting.id,
					serverName: setting.name,
					waitUntil: ctx.waitUntil,
				},
			})
			try {
				return await connection.readResult({
					handle: args.handle,
					offset: args.offset,
					length: args.length,
				})
			} catch (cause) {
				throw new McpCallerError(
					cause instanceof Error
						? cause.message
						: 'Saved MCP result could not be read.',
					{ cause },
				)
			}
		},
	},
)
