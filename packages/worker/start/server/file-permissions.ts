// effect-edge: TanStack Start server functions and file metadata callback
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { assetCacheControls } from '#universal/file-assets.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
import { filePermissionOptions } from '#universal/file-permissions.ts'

const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	fileId: fileIdSchema,
})
export const readFilePermissions = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ fileCollaborationAccess },
					{ fileStoreRpc },
					{ loadFileAncestors, filePublicParentAllows },
					{ listResourceCollaborators },
					{ isPersonalOrg },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/files/collaboration-access.ts',
							() => import('../../src/files/collaboration-access.ts'),
						),
						loadServerModule(
							'../../src/files/client.ts',
							() => import('../../src/files/client.ts'),
						),
						loadServerModule(
							'../../src/files/tree-access.ts',
							() => import('../../src/files/tree-access.ts'),
						),
						loadServerModule(
							'../../src/orgs/package-collaborators.ts',
							() => import('../../src/orgs/package-collaborators.ts'),
						),
						loadServerModule(
							'../../src/orgs/is-personal-org.ts',
							() => import('../../src/orgs/is-personal-org.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					({ env, user }) =>
						Effect.gen(function* () {
							const { request, access } = yield* legacy(
								'fileCollaborationAccess',
								() => fileCollaborationAccess(env, user.request, data.fileId),
							)
							if (!access.read)
								return yield* Effect.fail(new Error('File not found.'))
							const store = fileStoreRpc(env, request.org.id)
							const chain = yield* legacy('loadFileAncestors', () =>
								loadFileAncestors(
									(id) =>
										runEdge(
											outbound(
												'file-permissions.metadata',
												() => store.metadata(request.org.id, id),
												{ timeout: 'Infinity' },
											),
										),
									data.fileId,
								),
							)
							const file = chain.get(data.fileId)!
							const direct = access.manage
								? yield* legacy('listResourceCollaborators', () =>
										listResourceCollaborators({
											db: env.APP_DB,
											orgId: request.org.id,
											resourceType: 'file',
											resourceId: file.id,
										}),
									)
								: null
							const ancestors = access.manage
								? yield* Effect.forEach(
										[...chain.values()].filter((item) => item.id !== file.id),
										(item) =>
											Effect.gen(function* () {
												return {
													id: item.id,
													name: item.name,
													restricted: item.accessMode === 'restricted',
													grants: (yield* legacy(
														'listResourceCollaborators',
														() =>
															listResourceCollaborators({
																db: env.APP_DB,
																orgId: request.org.id,
																resourceType: 'file',
																resourceId: item.id,
															}),
													)).collaborators,
												}
											}),
										{ concurrency: 'unbounded' },
									)
								: []
							const invites = access.manage
								? yield* Effect.gen(function* () {
										const effectValue1 = yield* Clock.currentTimeMillis
										return yield* Effect.mapError(
											outbound(
												'file-permissions.listPendingInvites',
												() =>
													env.APP_DB.prepare(
														`SELECT id, invitee_email, invitee_username, preset, expires_at FROM invites WHERE org_id = ? AND resource_type = 'file' AND resource_id = ? AND kind = 'grant' AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC`,
													)
														.bind(
															request.org.id,
															file.id,
															new Date(effectValue1).toISOString(),
														)
														.all<{
															id: string
															invitee_email: string | null
															invitee_username: string | null
															preset: string | null
															expires_at: string
														}>(),
												{ timeout: 'Infinity' },
											),
											outboundCause,
										)
									})
								: null
							let publicVia: { id: string; name: string } | null = null
							if (access.manage && file.accessMode !== 'restricted') {
								for (const parent of ancestors) {
									if (
										filePublicParentAllows(chain, parent.id) &&
										(yield* Effect.mapError(
											outbound(
												'file-permissions.hasPublicLink',
												() => store.hasPublicLink(request.org.id, parent.id),
												{ timeout: 'Infinity' },
											),
											outboundCause,
										))
									) {
										publicVia = { id: parent.id, name: parent.name }
										break
									}
									if (parent.restricted) break
								}
							}
							return {
								file,
								access,
								direct,
								ancestors,
								invites: invites?.results ?? [],
								personal: yield* legacy('isPersonalOrg', () =>
									isPersonalOrg(env.APP_DB, request.org.id),
								),
								publicVia,
								publicLink: access.manage
									? yield* Effect.gen(function* () {
											const effectValue2 = yield* loadServerModule(
												'../../src/files/public-links.ts',
												() => import('../../src/files/public-links.ts'),
											)
											return yield* legacy('readManagedPublicLink', () =>
												effectValue2.readManagedPublicLink(
													env,
													request.org.id,
													data.orgSlug,
													file.id,
												),
											)
										})
									: null,
								assetSettings: access.manage
									? yield* Effect.mapError(
											outbound(
												'file-permissions.assetSettings',
												() => store.assetSettings(request.org.id, file.id),
												{ timeout: 'Infinity' },
											),
											outboundCause,
										)
									: null,
								publicLinkEnabled:
									access.manage &&
									(yield* Effect.mapError(
										outbound(
											'file-permissions.hasPublicLink',
											() => store.hasPublicLink(request.org.id, file.id),
											{ timeout: 'Infinity' },
										),
										outboundCause,
									)),
							}
						}),
				)
			}),
		),
	)

export const changeFileCollaborator = createServerFn({ method: 'POST' })
	.validator(
		scope
			.extend({
				subjectType: z.enum(['user', 'team', 'org']),
				subjectId: z.string().min(1),
				preset: z.enum(['read', 'contribute', 'manage']).optional(),
				permissions: z
					.array(
						z.enum(filePermissionOptions.map((option) => option.permission)),
					)
					.min(1)
					.optional(),
				grantId: z.string().optional(),
				remove: z.boolean().optional(),
			})
			.refine(
				(value) => value.remove || !!value.preset !== !!value.permissions,
				'Choose a preset or custom permissions.',
			),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ callCapabilityAsWebsite },
					{ getStaticRegistry },
					{ fileCollaborationAccess },
					{ getGrantById },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/mcp/capabilities/registry.ts',
							() => import('../../src/mcp/capabilities/registry.ts'),
						),
						loadServerModule(
							'../../src/files/collaboration-access.ts',
							() => import('../../src/files/collaboration-access.ts'),
						),
						loadServerModule(
							'../../src/orgs/access-writes.ts',
							() => import('../../src/orgs/access-writes.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							const request = context.user.request
							if (
								!(yield* legacy('fileCollaborationAccess', () =>
									fileCollaborationAccess(context.env, request, data.fileId),
								)).access.manage
							)
								return yield* Effect.fail(
									new Error('File access management is required.'),
								)
							if (data.remove) {
								const { grantId } = data
								if (!grantId)
									return yield* Effect.fail(
										new Error('Choose a grant to remove.'),
									)
								const grant = yield* legacy('getGrantById', () =>
									getGrantById({
										db: context.env.APP_DB,
										orgId: request.org.id,
										grantId,
									}),
								)
								if (
									grant?.resourceType !== 'file' ||
									grant.resourceId !== data.fileId
								)
									return yield* Effect.fail(
										new Error('Grant not found on this file.'),
									)
							}
							const registry = yield* legacy('getStaticRegistry', () =>
								getStaticRegistry(),
							)
							yield* legacy('callCapabilityAsWebsite', () =>
								callCapabilityAsWebsite(
									context,
									registry.capabilityMap[
										data.remove ? 'accessRevoke' : 'accessGrant'
									]!,
									data.remove
										? { grant_id: data.grantId }
										: {
												resource_type: 'file',
												resource_id: data.fileId,
												subject_type: data.subjectType,
												subject_id: data.subjectId,
												...(data.permissions
													? { permissions: data.permissions }
													: { preset: data.preset }),
											},
								),
							)
							return { ok: true as const }
						}),
				)
			}),
		),
	)

export const revokeFileInvitation = createServerFn({ method: 'POST' })
	.validator(scope.extend({ inviteId: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ callCapabilityAsWebsite },
					{ getStaticRegistry },
					{ fileCollaborationAccess },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
						loadServerModule(
							'../../src/mcp/capabilities/registry.ts',
							() => import('../../src/mcp/capabilities/registry.ts'),
						),
						loadServerModule(
							'../../src/files/collaboration-access.ts',
							() => import('../../src/files/collaboration-access.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							if (
								!(yield* legacy('fileCollaborationAccess', () =>
									fileCollaborationAccess(
										context.env,
										context.user.request,
										data.fileId,
									),
								)).access.manage
							)
								return yield* Effect.fail(
									new Error('File access management is required.'),
								)
							const invite = yield* Effect.mapError(
								outbound(
									'file-permissions.findPendingInvite',
									() =>
										context.env.APP_DB.prepare(
											`SELECT id FROM invites WHERE id = ? AND org_id = ? AND resource_type = 'file' AND resource_id = ? AND kind = 'grant'`,
										)
											.bind(
												data.inviteId,
												context.user.request.org.id,
												data.fileId,
											)
											.first(),
									{ timeout: 'Infinity' },
								),
								outboundCause,
							)
							if (!invite)
								return yield* Effect.fail(
									new Error('Invitation not found on this file.'),
								)
							yield* Effect.gen(function* () {
								const effectValue3 = yield* legacy('getStaticRegistry', () =>
									getStaticRegistry(),
								)
								return yield* legacy('callCapabilityAsWebsite', () =>
									callCapabilityAsWebsite(
										context,
										effectValue3.capabilityMap.inviteRevoke!,
										{ invite_id: data.inviteId },
									),
								)
							})
							return { ok: true as const }
						}),
				)
			}),
		),
	)

export const configureFileAsset = createServerFn({ method: 'POST' })
	.validator(
		scope.extend({
			cacheControl: z.enum(assetCacheControls),
			disposition: z.enum(['inline', 'attachment']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { websiteCapabilityContext } = yield* loadServerModule(
					'../../src/app/website-capability.ts',
					() => import('../../src/app/website-capability.ts'),
				)
				const { setFileAssetSettings } = yield* loadServerModule(
					'../../src/files/public-links.ts',
					() => import('../../src/files/public-links.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('setFileAssetSettings', () =>
								setFileAssetSettings(
									websiteCapabilityContext(context),
									data.fileId,
									{
										cacheControl: data.cacheControl,
										disposition: data.disposition,
									},
								),
							)
						}),
				)
			}),
		),
	)

export const createSignedFileAsset = createServerFn({ method: 'POST' })
	.validator(scope.extend({ minutes: z.number().int().min(1).max(1440) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { websiteCapabilityContext } = yield* loadServerModule(
					'../../src/app/website-capability.ts',
					() => import('../../src/app/website-capability.ts'),
				)
				const { mintFileAssetUrl } = yield* loadServerModule(
					'../../src/files/public-links.ts',
					() => import('../../src/files/public-links.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							return yield* legacy('mintFileAssetUrl', () =>
								mintFileAssetUrl(
									websiteCapabilityContext(context),
									data.fileId,
									data.minutes,
								),
							)
						}),
				)
			}),
		),
	)
