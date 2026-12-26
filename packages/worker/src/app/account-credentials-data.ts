import {
	canWritePinnedCredential,
	loadPinnedCredentialEditTarget,
} from '#worker/credentials/credential-edit-target.ts'
import * as Sentry from '@sentry/cloudflare'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	credentialPlaceholder,
	loadCredentialDetail,
} from '#worker/credentials/credential-detail.ts'
import {
	canSeeResource,
	computeEffectivePermissions,
	isAuthorizedOwner,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { listLocalReadSettings } from '#worker/credentials/local-read-store.ts'
import { loadCredentialLocalReadsView } from '#app/credential-local-reads.ts'
import { loadCredentialRawSigningView } from '#app/credential-raw-signing.ts'
import { loadCredentialDirectGrants } from '#worker/credentials/credential-direct-grants.ts'
import { listCredentialsForViewer } from '#worker/credentials/credential-list.ts'
import { listCredentialProviderBindings } from '#worker/credentials/credential-provider-bindings.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import type { CredentialListFilters } from '#universal/credential-contracts.ts'
import {
	type AccountCredentialsResponse,
	filterCredentialList,
} from '#universal/credentials-list.ts'

export async function loadCredentialPackageChoices(input: {
	env: Env
	user: AuthenticatedAppUser
}) {
	const userId = input.user.request.org.id
	const packages = await visiblePackages(
		input,
		await listSavedPackagesByUserId(input.env.APP_DB, { userId }),
	)
	return packages.map(({ id, kodyId, name }) => ({ id, kodyId, name }))
}

/** Drop packages the caller cannot see, as package lists do. */
async function visiblePackages<T extends { id: string; userId: string }>(
	input: { env: Env; user: AuthenticatedAppUser },
	packages: Array<T>,
): Promise<Array<T>> {
	if (packages.length === 0) return packages
	const access = await computeEffectivePermissions({
		env: input.env,
		request: input.user.request,
	})
	return packages.filter((pkg) => canSeeResource(access, packageResource(pkg)))
}

async function loadLocalReadBadges(
	db: D1Database,
	orgId: string,
	credentialIds: Array<string>,
): Promise<AccountCredentialsResponse['localReadBadges']> {
	try {
		// Soft-fail only here: listLocalReadSettings must still throw for CLI
		// local reads (missing map entry means off, not "query failed").
		const settings = await listLocalReadSettings(db, credentialIds)
		const badges: AccountCredentialsResponse['localReadBadges'] = {}
		for (const [credentialId, setting] of settings) {
			if (setting.enabled) {
				badges[credentialId] = { lastReadAt: setting.lastReadAt }
			}
		}
		return badges
	} catch (error) {
		Sentry.captureException(error, {
			tags: { scope: 'credentials.detail.local_reads' },
			extra: { orgId },
		})
		return {}
	}
}

/**
 * Load Credentials for the bound org, with detail for a selected credential.
 * Use {@link loadCredentialPackageChoices} for the on-demand package picker.
 */
export async function loadAccountCredentialsData(input: {
	env: Env
	user: AuthenticatedAppUser
	filters?: CredentialListFilters
	/** A credential id to load the detail pane for. */
	selectedId?: string | null
	listPackageLabelsOnly?: boolean
	/** Labels named in the create link. Other package choices load on demand. */
	creationPackageLabelIds?: Array<string>
}): Promise<AccountCredentialsResponse> {
	const orgId = input.user.request.org.id
	const viewer = input.user.mcpUser.userId
	const personalId = personalOrgIdForPerson(input.user.mcpUser)
	const teamOrg = orgId !== personalId
	const orgSlug = input.user.request.org.slug ?? input.user.username
	const creation = input.creationPackageLabelIds !== undefined
	const [personalBinding, listed, providers, allPackages] = await Promise.all([
		teamOrg && !creation
			? loadOrgBindingForOrg(input.env.APP_DB, viewer, personalId)
			: null,
		listCredentialsForViewer({
			env: input.env,
			request: input.user.request,
			actorPersonalOrgId: input.user.mcpUser.personalOrgId,
		}),
		creation ? [] : listCredentialProviderBindings(input.env.APP_DB, orgId),
		input.creationPackageLabelIds
			? listSavedPackagesByIds(input.env.APP_DB, {
					userId: orgId,
					packageIds: input.creationPackageLabelIds,
				})
			: input.listPackageLabelsOnly
				? null
				: listSavedPackagesByUserId(input.env.APP_DB, { userId: orgId }),
	])
	// Never rejects, so it can load beside the package labels below.
	const localReadBadgesLoad = creation
		? {}
		: loadLocalReadBadges(input.env.APP_DB, orgId, [
				...listed
					.filter((item) => item.kind === 'secret' && item.packageId === null)
					.map((item) => item.id),
				...providers.map((binding) => binding.id),
			])
	const personalOrgSlug =
		teamOrg && !creation ? (personalBinding?.org.slug ?? null) : orgSlug
	const packages = await visiblePackages(
		input,
		allPackages ??
			(await listSavedPackagesByIds(input.env.APP_DB, {
				userId: orgId,
				packageIds: [
					...listed.map((item) => item.packageId),
					...providers.map((binding) => binding.packageId),
				].filter((id): id is string => Boolean(id)),
			})),
	)
	// `selected` does not depend on the filters.
	const selectedItem = input.selectedId
		? listed.find((item) => item.id === input.selectedId)
		: undefined
	const pinnedContext = { env: input.env, request: input.user.request }
	const pinnedLookup =
		selectedItem?.kind === 'oauth' && selectedItem.scope === 'personal'
			? await loadPinnedCredentialEditTarget({
					...pinnedContext,
					credentialId: selectedItem.id,
				}).then(
					(target) => ({ ok: true, target }) as const,
					(error: unknown) => ({ ok: false, error }) as const,
				)
			: ({ ok: true, target: null } as const)
	// The selected credential's panels load together. They share no results and
	// each catches its own failure, so none waits for or affects another.
	const selectedLoad = selectedItem
		? (async () => {
				if (!pinnedLookup.ok) throw pinnedLookup.error
				const pinned = pinnedLookup.target
				const [detail, memberApp] = await Promise.all([
					loadCredentialDetail({
						...pinnedContext,
						orgId,
						ownedByViewer: !teamOrg || selectedItem.scope === 'personal',
						credential: selectedItem,
						packages,
						...(pinned
							? {
									pinned: {
										appSlug: pinned.appSlug,
										ownerOrgId: pinned.orgId,
										canWrite: await canWritePinnedCredential(
											pinnedContext,
											pinned,
										),
									},
								}
							: {}),
					}),
					selectedItem.kind === 'oauth' && selectedItem.scope === 'org'
						? input.env.APP_DB.prepare(
								`SELECT i.app_slug FROM user_integrations i
								JOIN user_oauth_apps a ON a.user_id = i.app_owner_id AND a.slug = i.app_slug
								WHERE i.user_id = ? AND i.id = ? AND i.member_connection = 1
									AND i.deleted_at IS NULL AND a.deleted_at IS NULL`,
							)
								.bind(orgId, selectedItem.id)
								.first<{ app_slug: string }>()
						: null,
				])
				return memberApp
					? { ...detail, memberOAuthAppSlug: memberApp.app_slug }
					: detail
			})()
				.then(async (detail) =>
					detail &&
					selectedItem.kind === 'secret' &&
					selectedItem.scope === 'org' &&
					(await isAuthorizedOwner(
						{ env: input.env, request: input.user.request },
						'secret:write',
					))
						? { ...detail, canApproveRequestProfile: true }
						: detail,
				)
				.catch((error: unknown) => {
					// A null selected with a listed row looks like "Loading…" forever
					// in the expand pane. Degrade to unavailable detail sections instead.
					Sentry.captureException(error, {
						tags: { scope: 'credentials.detail' },
						extra: { credentialId: selectedItem.id, orgId, teamOrg },
					})
					return {
						id: selectedItem.id,
						placeholder: credentialPlaceholder(selectedItem),
						grants: [],
						grantsUnavailable: true,
						usage: [],
						usageTruncated: false,
						// Match listUsage soft-fail: show Used by gap copy instead of
						// claiming a finished scan found no packages.
						usageUnreadable: packages.length,
						hostSettings: null,
						fillPlacementObservation: null,
						...(teamOrg &&
						selectedItem.kind === 'oauth' &&
						selectedItem.scope === 'personal'
							? { renameUnavailable: true as const }
							: {}),
					}
				})
		: null
	const selectedProvider = selectedItem
		? undefined
		: providers.find((binding) => binding.id === input.selectedId)
	const directGrantsId = selectedItem?.id ?? selectedProvider?.id
	const pinned = pinnedLookup.ok ? pinnedLookup.target : null
	const accessRequest =
		teamOrg && selectedItem?.scope === 'personal' && !pinned
			? personalBinding
				? deriveRequestContext({
						user: input.user.mcpUser,
						source: { kind: 'session' },
						orgBinding: personalBinding,
					})
				: null
			: input.user.request
	const selectedDirectGrantsLoad =
		directGrantsId && accessRequest && pinnedLookup.ok
			? loadCredentialDirectGrants({
					env: input.env,
					request: accessRequest,
					credentialId: directGrantsId,
					pinnedTarget: pinned,
				}).catch((error: unknown) => {
					Sentry.captureException(error, {
						tags: { scope: 'credentials.detail.direct_grants' },
						extra: { credentialId: directGrantsId },
					})
					return null
				})
			: null
	const viewerPersonalOrgSlug =
		teamOrg && selectedItem?.scope === 'personal' ? { personalOrgSlug } : {}
	const localReadsId =
		selectedItem &&
		selectedItem.kind === 'secret' &&
		selectedItem.packageId === null
			? selectedItem.id
			: (selectedProvider?.id ?? null)
	let selectedLocalReadsUnavailableFor: string | null = null
	const selectedLocalReadsLoad = localReadsId
		? loadCredentialLocalReadsView({
				env: input.env,
				request: input.user.request,
				credentialId: localReadsId,
				...viewerPersonalOrgSlug,
			}).catch((error: unknown) => {
				Sentry.captureException(error, {
					tags: { scope: 'credentials.detail.local_reads' },
					extra: { credentialId: localReadsId },
				})
				selectedLocalReadsUnavailableFor = localReadsId
				return null
			})
		: null
	const rawSigningId =
		selectedItem &&
		selectedItem.kind === 'signing' &&
		selectedItem.packageId === null
			? selectedItem.id
			: null
	let selectedRawSigningUnavailableFor: string | null = null
	const selectedRawSigningLoad = rawSigningId
		? loadCredentialRawSigningView({
				env: input.env,
				request: input.user.request,
				credentialId: rawSigningId,
				...viewerPersonalOrgSlug,
			}).catch((error: unknown) => {
				Sentry.captureException(error, {
					tags: { scope: 'credentials.detail.raw_signing' },
					extra: { credentialId: rawSigningId },
				})
				selectedRawSigningUnavailableFor = rawSigningId
				return null
			})
		: null
	const [
		selected,
		selectedDirectGrants,
		selectedLocalReads,
		selectedRawSigning,
		localReadBadges,
	] = await Promise.all([
		selectedLoad,
		selectedDirectGrantsLoad,
		selectedLocalReadsLoad,
		selectedRawSigningLoad,
		localReadBadgesLoad,
	])
	return {
		ok: true,
		selected,
		selectedDirectGrants,
		selectedLocalReads,
		selectedLocalReadsUnavailableFor,
		selectedRawSigning,
		selectedRawSigningUnavailableFor,
		localReadBadges,
		credentials: input.filters
			? filterCredentialList(listed, input.filters)
			: listed,
		orgSlug,
		personalOrgSlug,
		teamOrg,
		providers,
		packages: packages.map((row) => ({
			id: row.id,
			kodyId: row.kodyId,
			name: row.name,
		})),
	}
}
