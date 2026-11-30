import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { z } from 'zod'
import { waitUntil } from 'cloudflare:workers'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { resolveCommunityInstallOwner } from '#app/community-install-org.ts'
import {
	buildInstallAdaptPrompt,
	buildInstallSuccessPrompt,
} from '#app/community-public.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import {
	CommunityForkResourceLimitError,
	communityForkResourceLimitLogFields,
	isCommunityForkResourceLimitCause,
} from '#worker/community/fork-resource-limit.ts'
import {
	installCommunityListing,
	installPrivatePackageFork,
} from '#worker/community/install.ts'
import { resolvePackageForkSource } from '#worker/community/package-fork-source.ts'
import {
	loadReadablePrivateForkSource,
	privatePackageForkNotFoundMessage,
} from '#worker/community/service.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import { EntitlementLimitError } from '#worker/entitlements/errors.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { getPackageScopeByUserId } from '#worker/package-registry/user-scope.ts'
import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { isAppStarterPackage } from '#worker/app-starters/repo.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const communityInstallPostSchema = z.object({
	acknowledged: z.boolean().optional(),
	kody_id: z.string().trim().min(1).optional(),
	/** Org slug to fork into. Omitted keeps the personal org. */
	org: z.string().trim().min(1).optional(),
})

const thirdPartyInstallConfirmError =
	'This listing is from another account. Confirm to install it.'

function alreadyInstalledFields(result: {
	alreadyInstalled?: boolean
	message?: string
}) {
	return result.alreadyInstalled
		? { alreadyInstalled: true, message: result.message ?? null }
		: {}
}

function installResult<T>(data: T, status = 200) {
	return { data, status }
}
export async function installWebsiteCommunityPackage(input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	listingId: string
	body: unknown
}) {
	const { env, request, user, listingId } = input
	const parsed = communityInstallPostSchema.safeParse(input.body)
	if (!parsed.success)
		return installResult({ ok: false, error: 'Invalid request body.' }, 400)
	const listing = await getCommunityListingById(env.APP_DB, {
		listingId: listingId,
		includeDelisted: false,
	})
	if (!listing) {
		return installResult({ ok: false, error: 'Catalog entry not found.' }, 404)
	}
	// Every listing requires acknowledged: true. The listing page sends
	// that flag when the viewer presses Fork (or confirms the Fork into dialog).
	if (parsed.data.acknowledged !== true) {
		return installResult(
			{
				ok: false,
				requiresAcknowledgement: true,
				error: thirdPartyInstallConfirmError,
			},
			409,
		)
	}

	try {
		const installOwner = await resolveCommunityInstallOwner({
			env,
			request,
			user,
			orgSlug: parsed.data.org,
		})
		if (!installOwner.ok) {
			return installResult(
				{ ok: false, error: installOwner.error },
				installOwner.status,
			)
		}
		// Only the body `org` picks another org; URL params and the last-org
		// cookie never redirect an install away from the personal org.
		const installOwnerId = installOwner.ownerId
		const expectedPackageScope = await getPackageScopeByUserId(
			env.APP_DB,
			installOwnerId,
		)
		let expectedPinnedCommit = listing.pinnedCommit
		if (listing.sourceId) {
			const [source, isStarter] = await Promise.all([
				getEntitySourceById(env.APP_DB, listing.sourceId),
				isAppStarterPackage(env.APP_DB, listing.packageId),
			])
			if (source && isStarter) {
				// Starter forks copy the published revision that passed the checks.
				expectedPinnedCommit = source.published_commit || listing.pinnedCommit
			} else if (source?.repo_id) {
				try {
					const head = await withDeadline(
						{
							label: 'artifacts.source_head',
							timeoutMs: outboundTimeoutMs.artifacts,
						},
						() => resolveArtifactSourceHead(env, source.repo_id),
					)
					if (head.commit) expectedPinnedCommit = head.commit
				} catch (error) {
					reportHandledError(
						'install-website-community-package-head-read',
						error,
					)

					// Fall back to the listing pin when HEAD cannot be read.
				}
			}
		}
		const result = await installCommunityListing({
			env,
			baseUrl: getAppBaseUrl({ env, requestUrl: request.url }),
			userId: installOwnerId,
			followerOrgId: installOwnerId,
			creatorUserId: user.mcpUser.userId,
			userEmail: entitlementEmailForOwner(
				{ user: { ...user.mcpUser, email: user.email } },
				installOwnerId,
			),
			expectedPackageScope,
			listingId: listing.id,
			kodyId: parsed.data.kody_id,
			// Bind the install to origin HEAD (the commit the fork copies)
			// so a concurrent push cannot activate content the user never saw.
			expectedPinnedCommit,
			// Search-index upsert can run after the install response; without
			// waitUntil it stretches one-click / onboarding latency.
			waitUntil,
		})
		return installResultPayload(result)
	} catch (error) {
		return installErrorResponse(error)
	}
}

/**
 * Website Fork for a package the viewer may read that has no listing
 * (private or never listed). Same install flow and responses as a listing;
 * a viewer without package:read gets the same 404 as a missing package.
 */
export async function installWebsitePrivatePackageFork(input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	ownerHandle: string
	kodyId: string
	body: unknown
}) {
	const { env, request, user } = input
	const parsed = communityInstallPostSchema.safeParse(input.body)
	if (!parsed.success)
		return installResult({ ok: false, error: 'Invalid request body.' }, 400)
	const notFound = installResult(
		{ ok: false, error: privatePackageForkNotFoundMessage },
		404,
	)
	const sourcePackage = await resolvePackageForkSource(env, {
		ownerHandle: input.ownerHandle,
		kodyId: input.kodyId,
	})
	if (!sourcePackage) return notFound
	const readable = await loadReadablePrivateForkSource({
		env,
		reader: user.mcpUser,
		sourcePackage,
	})
	if (!readable) return notFound
	try {
		const installOwner = await resolveCommunityInstallOwner({
			env,
			request,
			user,
			orgSlug: parsed.data.org,
		})
		if (!installOwner.ok) {
			return installResult(
				{ ok: false, error: installOwner.error },
				installOwner.status,
			)
		}
		const installOwnerId = installOwner.ownerId
		const expectedPackageScope = await getPackageScopeByUserId(
			env.APP_DB,
			installOwnerId,
		)
		const result = await installPrivatePackageFork({
			env,
			baseUrl: getAppBaseUrl({ env, requestUrl: request.url }),
			userId: installOwnerId,
			followerOrgId: installOwnerId,
			creatorUserId: user.mcpUser.userId,
			userEmail: entitlementEmailForOwner(
				{ user: { ...user.mcpUser, email: user.email } },
				installOwnerId,
			),
			expectedPackageScope,
			sourcePackage,
			reader: user.mcpUser,
			kodyId: parsed.data.kody_id,
			waitUntil,
		})
		return installResultPayload(result)
	} catch (error) {
		if (
			error instanceof CommunityActionError &&
			error.message === privatePackageForkNotFoundMessage
		) {
			return notFound
		}
		return installErrorResponse(error)
	}
}

function installResultPayload(
	result: Awaited<ReturnType<typeof installCommunityListing>>,
) {
	if (result.status === 'adaptation_required') {
		return installResult({
			ok: true,
			status: result.status,
			packageId: result.packageId,
			sourceId: result.sourceId,
			targetName: result.targetName,
			...alreadyInstalledFields(result),
			failedChecks: result.failedChecks.map((check) => ({
				kind: check.kind,
				message: check.message,
			})),
			leftoverOriginReferences: result.leftoverOriginReferences,
			agentPrompt: buildInstallAdaptPrompt({
				targetName: result.targetName,
				sourceId: result.sourceId,
				leftoverOriginReferences: result.leftoverOriginReferences,
			}),
		})
	}
	return installResult({
		ok: true,
		status: result.status,
		packageId: result.packageId,
		sourceId: result.sourceId,
		targetName: result.targetName,
		...alreadyInstalledFields(result),
		leftoverOriginReferences: result.leftoverOriginReferences,
		agentPrompt: buildInstallSuccessPrompt({
			targetName: result.targetName,
			leftoverOriginReferences: result.leftoverOriginReferences,
		}),
	})
}

function installErrorResponse(error: unknown) {
	if (
		error instanceof CommunityActionError ||
		error instanceof EntitlementLimitError
	) {
		return installResult({ ok: false, error: error.message }, 400)
	}
	if (
		error instanceof CommunityForkResourceLimitError ||
		isCommunityForkResourceLimitCause(error)
	) {
		const mapped =
			error instanceof CommunityForkResourceLimitError
				? error
				: new CommunityForkResourceLimitError(error)
		console.error(
			'Community install failed:',
			communityForkResourceLimitLogFields(error),
		)
		return installResult({ ok: false, error: mapped.message }, 503)
	}
	// Same Open API remap as communityFork: Artifacts git transients
	// become 503 with a retry next step; other unknowns keep the
	// generic internal message that says retry or report.
	const apiError = toApiError(error)
	console.error('Community install failed:', error)
	return installResult({ ok: false, error: apiError.message }, apiError.status)
}
