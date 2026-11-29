import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { unmappableCredentialGrantWarnings } from '#mcp/capabilities/access/unmappable-credential-warnings.ts'
import { resolveGrantPermissions } from '@kody-internal/shared/grant-presets.ts'
import { loadCollaboratorsScope } from '#app/handlers/package-collaborators.ts'
import {
	inviteLinkUrl,
	readInviteLinkOptions,
} from '#app/invite-link-options.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	createOrgInviteLink,
	generateInviteLinkToken,
	hashInviteLinkToken,
	isInviteLinkResourcePreset,
	listActiveOrgInviteLinks,
	revokeOrgInviteLink,
	type InviteLinkScope,
	type ListedInviteLink,
} from '#worker/orgs/invite-links.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import type {
	PackageInviteLinksView,
	ScopedInviteLinkView,
} from '#universal/loader-data.ts'
import { packageCollaboratorPresetLabel } from '#universal/package-collaborators.ts'

function toView(link: ListedInviteLink): Array<ScopedInviteLinkView> {
	if (link.target.kind !== 'resource') return []
	return [
		{
			id: link.id,
			label: packageCollaboratorPresetLabel(link.target.preset),
			teamId: null,
			maxUses: link.maxUses,
			useCount: link.useCount,
			expiresAt: link.expiresAt,
			createdByUsername: link.createdByUsername,
			createdByDisplayName: link.createdByDisplayName,
		},
	]
}

const listView = Effect.fn('package-invite-links.listView')(function* (
	db: D1Database,
	orgId: string,
	scope: InviteLinkScope,
): Effect.fn.Return<PackageInviteLinksView, unknown> {
	const links = yield* Effect.gen(function* () {
		const argument1 = new Date(yield* Clock.currentTimeMillis)
		return yield* legacy(
			'package-invite-links.listView.listActiveOrgInviteLinks',
			() => listActiveOrgInviteLinks(db, orgId, argument1.toISOString(), scope),
		)
	})
	return { ok: true as const, links: links.flatMap(toView) }
})

type PackageInviteScope = InviteOperationContext & {
	username: string
	kodyId: string
}

/** Every operation independently verifies package:manage_access. */
const loadPackageInviteScope = Effect.fn(
	'package-invite-links.loadPackageInviteScope',
)(function* ({ env, request, user, username, kodyId }: PackageInviteScope) {
	const loaded = yield* loadCollaboratorsScope({
		env,
		request,
		user,
		username: username,
		kodyId: kodyId,
	})
	if (loaded.kind === 'not_found') {
		return {
			ok: false as const,
			result: operationResult(
				{ ok: false as const, error: 'Package not found.' as const },
				404,
			),
		}
	}
	if (loaded.kind === 'forbidden') {
		return {
			ok: false as const,
			result: operationResult(
				{
					ok: false as const,
					error:
						'You need Manage on this package to share it with a link.' as const,
				},
				403,
			),
		}
	}
	const { scope } = loaded
	const linkScope: InviteLinkScope = {
		kind: 'resource',
		resourceType: 'package',
		resourceId: scope.savedPackage.id,
	}
	return { ok: true as const, scope, linkScope }
})

export const readPackageInviteLinks = Effect.fn(
	'package-invite-links.readPackageInviteLinks',
)(function* (input: PackageInviteScope) {
	const loaded = yield* loadPackageInviteScope(input)
	if (!loaded.ok) return loaded.result
	return operationResult(
		yield* listView(input.env.APP_DB, loaded.scope.org.id, loaded.linkScope),
	)
})

export const revokePackageInviteLink = Effect.fn(
	'package-invite-links.revokePackageInviteLink',
)(function* (input: PackageInviteScope & { linkId: string }) {
	const loaded = yield* loadPackageInviteScope(input)
	if (!loaded.ok) return loaded.result
	const { scope, linkScope } = loaded
	const { env, user } = input
	const db = env.APP_DB
	const body = input
	const linkId = typeof body?.linkId === 'string' ? body.linkId.trim() : ''
	if (!linkId) {
		return operationResult(
			{ ok: false as const, error: 'An invite link is required.' as const },
			400,
		)
	}
	const outcome1 = yield* Effect.gen(function* () {
		yield* legacy(
			'package-invite-links.revokePackageInviteLink.revokeOrgInviteLink',
			() =>
				revokeOrgInviteLink({
					db,
					orgId: scope.org.id,
					linkId,
					scope: linkScope,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return {
					value: operationResult(
						{
							ok: false as const,
							error:
								error instanceof Error
									? error.message
									: 'Unable to revoke that invite link.',
						},
						400,
					),
				}
			}),
		),
	)
	if (outcome1) return outcome1.value
	return operationResult({ ok: true as const, linkId })
})

export const createPackageInviteLink = Effect.fn(
	'package-invite-links.createPackageInviteLink',
)(function* (
	input: PackageInviteScope & {
		preset: string
		maxUses?: string | number | null
		expiresInDays?: string | number | null
		allowedEmailDomains?: string | string[]
	},
) {
	const loaded = yield* loadPackageInviteScope(input)
	if (!loaded.ok) return loaded.result
	const { scope } = loaded
	const { env, request, user } = input
	const db = env.APP_DB
	const body = input
	if (!isInviteLinkResourcePreset(body?.preset)) {
		return operationResult(
			{
				ok: false as const,
				error: 'Choose Use, Contribute, or Manage.' as const,
			},
			400,
		)
	}
	const preset = body.preset
	const parsedOptions = readInviteLinkOptions(body)
	if (!parsedOptions.ok) {
		return operationResult(
			{ ok: false as const, error: parsedOptions.error },
			400,
		)
	}
	const { allowedEmailDomains, maxUses, expiresAt } = parsedOptions.options
	const token = generateInviteLinkToken()
	const tokenHash = yield* legacy(
		'package-invite-links.createPackageInviteLink.hashInviteLinkToken',
		() => hashInviteLinkToken(token),
	)
	return yield* Effect.gen(function* () {
		const created = yield* legacy(
			'package-invite-links.createPackageInviteLink.createOrgInviteLink',
			() =>
				createOrgInviteLink({
					db,
					orgId: scope.org.id,
					target: {
						kind: 'resource',
						resourceType: 'package',
						resourceId: scope.savedPackage.id,
						preset,
					},
					createdByUserId: user.mcpUser.userId,
					tokenHash,
					allowedEmailDomains,
					maxUses,
					expiresAt,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		const warnings = yield* legacy(
			'package-invite-links.createPackageInviteLink.unmappableCredentialGrantWarnings',
			() =>
				unmappableCredentialGrantWarnings({
					env,
					orgId: scope.org.id,
					resourceType: 'package',
					resourceId: scope.savedPackage.id,
					permissions: resolveGrantPermissions({
						family: 'package',
						preset,
						permissions: null,
					}),
					changesAllowed: false,
				}),
		)
		return operationResult({
			ok: true as const,
			inviteLink: {
				id: created.id,
				expiresAt: created.expiresAt,
				maxUses: created.maxUses,
				preset,
				url: inviteLinkUrl(request, token),
			},
			...(warnings.length ? { warnings } : {}),
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
						error:
							error instanceof Error
								? error.message
								: 'Unable to create that invite link.',
					},
					400,
				)
			}),
		),
	)
})

type InviteOperationContext = {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
