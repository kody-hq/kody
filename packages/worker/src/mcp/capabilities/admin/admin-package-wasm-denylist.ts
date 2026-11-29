import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { emptyCapabilityInputSchema } from '#mcp/capabilities/types.ts'
import {
	allowPackageWasmSha256s,
	denyPackageWasmSha256s,
	listPackageWasmDenylist,
} from '#worker/package-runtime/package-wasm-denylist.ts'
import {
	adminCapabilityAccess,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const sha256sSchema = z
	.array(z.string().regex(/^[0-9a-f]{64}$/, 'lowercase hex SHA-256'))
	.min(1)
	.max(100)
	.describe('Lowercase hex SHA-256 values of package Wasm binaries.')

const denylistSchema = z.array(
	z.object({
		sha256: z.string(),
		reason: z.string(),
		deniedAt: z.string(),
		deniedBy: z.string(),
	}),
)

const outputSchema = z.object({ denylist: denylistSchema })

export const adminPackageWasmDenylistCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPackageWasmDenylist',
		contextRuns: 'deny',
		description:
			'List package WebAssembly binaries blocked by SHA-256, with reason, time, and the admin who blocked them. Admin-only.',
		keywords: ['admin', 'wasm', 'webassembly', 'denylist', 'takedown'],
		inputSchema: emptyCapabilityInputSchema,
		outputSchema,
		async handler(_args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageWasmDenylist',
				async () => ({ denylist: await listPackageWasmDenylist(ctx.env) }),
				{ successReason: ({ denylist }) => `entries=${denylist.length}` },
			)
		},
	},
)

export const adminPackageWasmDenyCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageWasmDeny',
		contextRuns: 'deny',
		description:
			'Take down package WebAssembly binaries by SHA-256 everywhere: publishes that contain them fail, and package apps, exports, and jobs that load them stop within about a minute. Admin-only.',
		keywords: ['admin', 'wasm', 'webassembly', 'denylist', 'takedown', 'block'],
		inputSchema: z.object({
			sha256s: sha256sSchema,
			reason: z
				.string()
				.trim()
				.min(1)
				.max(500)
				.describe('Why the binaries are blocked, kept for the audit trail.'),
		}),
		outputSchema: outputSchema.extend({ added: z.array(z.string()) }),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageWasmDeny',
				async () => {
					const admin = await resolveActingAdminPerson(ctx)
					const { added } = await denyPackageWasmSha256s({
						env: ctx.env,
						sha256s: args.sha256s,
						reason: args.reason,
						deniedBy: admin.stableUserId,
					})
					return { added, denylist: await listPackageWasmDenylist(ctx.env) }
				},
				{
					successReason: ({ added }) =>
						`added=${added.join(',')};reason=${args.reason}`,
				},
			)
		},
	},
)

export const adminPackageWasmAllowCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageWasmAllow',
		contextRuns: 'deny',
		description:
			'Remove package WebAssembly binaries from the SHA-256 denylist so they publish and load again. Admin-only.',
		keywords: ['admin', 'wasm', 'webassembly', 'denylist', 'allow', 'restore'],
		inputSchema: z.object({ sha256s: sha256sSchema }),
		outputSchema: outputSchema.extend({
			removed: z.array(z.string()),
			restored: denylistSchema,
		}),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageWasmAllow',
				async () => {
					await resolveActingAdminPerson(ctx)
					const { removed } = await allowPackageWasmSha256s({
						env: ctx.env,
						sha256s: args.sha256s,
					})
					return {
						removed: removed.map((entry) => entry.sha256),
						restored: removed,
						denylist: await listPackageWasmDenylist(ctx.env),
					}
				},
				{
					// Keep each restored hash and why it was blocked: the entry is gone.
					successReason: ({ restored }) =>
						`removed=${restored
							.map((entry) => `${entry.sha256}(${entry.reason})`)
							.join(',')}`,
				},
			)
		},
	},
)
