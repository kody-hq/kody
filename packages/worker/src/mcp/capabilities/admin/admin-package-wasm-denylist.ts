// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
		handler(_args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminPackageWasmDenylist',
					Effect.gen(function* () {
						return {
							denylist: yield* legacy('listPackageWasmDenylist', () =>
								listPackageWasmDenylist(ctx.env),
							),
						}
					}),
					{ successReason: ({ denylist }) => `entries=${denylist.length}` },
				),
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
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminPackageWasmDeny',
					Effect.gen(function* () {
						const admin = yield* resolveActingAdminPerson(ctx)
						const { added } = yield* legacy('denyPackageWasmSha256s', () =>
							denyPackageWasmSha256s({
								env: ctx.env,
								sha256s: args.sha256s,
								reason: args.reason,
								deniedBy: admin.stableUserId,
							}),
						)
						return {
							added,
							denylist: yield* legacy('listPackageWasmDenylist', () =>
								listPackageWasmDenylist(ctx.env),
							),
						}
					}),
					{
						successReason: ({ added }) =>
							`added=${added.join(',')};reason=${args.reason}`,
					},
				),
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
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminPackageWasmAllow',
					Effect.gen(function* () {
						yield* resolveActingAdminPerson(ctx)
						const { removed } = yield* legacy('allowPackageWasmSha256s', () =>
							allowPackageWasmSha256s({
								env: ctx.env,
								sha256s: args.sha256s,
							}),
						)
						return {
							removed: removed.map((entry) => entry.sha256),
							restored: removed,
							denylist: yield* legacy('listPackageWasmDenylist', () =>
								listPackageWasmDenylist(ctx.env),
							),
						}
					}),
					{
						// Keep each restored hash and why it was blocked: the entry is gone.
						successReason: ({ restored }) =>
							`removed=${restored
								.map((entry) => `${entry.sha256}(${entry.reason})`)
								.join(',')}`,
					},
				),
			)
		},
	},
)
