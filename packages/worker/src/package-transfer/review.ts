import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import { isInboundEmailApprovalTopic } from '#universal/credential-contracts.ts'
import { isLiveRow, type OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import { summarizeTransferEnablement } from '#worker/org-transfer/report.ts'
import type { OrgTransferSnapshot } from '#worker/org-transfer/snapshot.ts'
import type { PackageCredentialUse } from './credential-use.ts'
import type { CredentialTransferDetails } from './credentials.ts'
import type { VerifiedDependencyRewrite } from './dependency-rewrites.ts'
import type { VerifiedSubscriptionRepoint } from './subscription-repoints.ts'

export type PackageOwnerRedirectRow = {
	old_owner_id: string
	old_slug: string
	package_id: string
}

type PackageTransferRedirect = {
	old_owner_id: string
	old_slug: string
	package_id: string
}

/** Everything the review reads beyond the org transfer snapshot. */
export type PackageTransferReviewInput = {
	/**
	 * The package-scoped snapshot before narrowing: the moved rows plus the
	 * old-org importers and subscribers that touch them.
	 */
	snapshot: OrgTransferSnapshot
	plan: OrgTransferPlan
	packageIds: ReadonlySet<string>
	/** `kody.emits` topics of each selected package's serving manifest. */
	emittedTopics: ReadonlyMap<string, ReadonlyArray<string>>
	/** Verified source emitter names, when identifiable from the topic. */
	sourceEmitters?: ReadonlyMap<string, ReadonlyArray<string>>
	subscriptionRepoints?: ReadonlyArray<VerifiedSubscriptionRepoint>
	/** Whether each org is in FIRST_PARTY_ORG_IDS. */
	firstParty: { from: boolean; to: boolean }
	/** Source `credential_mappings` rows of the selected packages. */
	credentialMappings: ReadonlyArray<Record<string, unknown>>
	/** Ids of secrets moving in the same batch (adminCredentialTransfer). */
	movedCredentialIds?: ReadonlySet<string>
	/** `package_owner_redirects` rows held by either org's handle. */
	ownerRedirects: ReadonlyArray<PackageOwnerRedirectRow>
	/** Live follows per selected package id. */
	followCounts: ReadonlyMap<string, number>
	/** Account-page base URL, for set/connect links. */
	baseUrl: string
}

export type PackageTransferDetails = {
	transfer: 'packages'
	package_ids: Array<string>
	enablements_mode: OrgTransferPlan['enablementMode']
	enablements: Array<ReturnType<typeof reviewTransferEnablements>[number]>
	redirects_added: Array<PackageTransferRedirect>
	redirects_restored: Array<PackageTransferRedirect>
	redirects_ended: Array<PackageTransferRedirect>
	package_secrets: Array<{ package: string; name: string; set_url: string }>
	credentials: Array<{ package: string; need: string; connect_url: string }>
	app_hosts: Array<{ package: string; old_label: string; new_label: string }>
	follows: Array<{ package: string; count: number }>
	forks: number
	webhooks_kept: Array<{
		package: string
		name: string
		old_path_prefix: string
	}>
	/**
	 * Credentials each moved package uses in the source, through mappings,
	 * auto-resolving needs, or `{{secret:name}}` in its own or an imported
	 * package's code. `unknown` when that could not be read.
	 */
	credential_use?: Array<PackageCredentialUse>
	/** Set when the batch also moves credentials. */
	credential_transfer?: CredentialTransferDetails
	dependency_rewrites?: ReadonlyArray<VerifiedDependencyRewrite>
	subscription_repoints?: ReadonlyArray<VerifiedSubscriptionRepoint>
}

function text(row: Record<string, unknown>, column: string) {
	return String(row[column] ?? '')
}

function slugOf(name: string) {
	return name.slice(name.indexOf('/') + 1).toLowerCase()
}

function reviewTransferEnablements(
	plan: OrgTransferPlan,
	label: (packageId: string) => string,
	credentialMappings: PackageTransferReviewInput['credentialMappings'],
) {
	const needsByEnablement = new Map<string, Set<string>>()
	for (const mapping of credentialMappings) {
		const id = text(mapping, 'enablement_id')
		if (!id) continue
		const needs = needsByEnablement.get(id) ?? new Set<string>()
		needs.add(text(mapping, 'need_key'))
		needsByEnablement.set(id, needs)
	}
	return [...plan.moves.enablements, ...plan.retainedEnablements].map((row) => {
		const { enabler_user_id: enabler, ...summary } =
			summarizeTransferEnablement(row, label, plan.targetMemberIds)
		const disposition = plan.enablementMode === 'move' ? 'move' : 'stay'
		if (disposition === 'stay') return { ...summary, enabler, disposition }

		const webhook = summary.trigger_kind === 'webhook'
		const inboundEmail =
			summary.trigger_kind === 'subscription' &&
			isInboundEmailApprovalTopic(summary.trigger_name)
		return {
			...summary,
			enabler,
			disposition,
			reverify_after_apply: {
				mapped_credential_needs: [
					...(needsByEnablement.get(text(row, 'id')) ?? []),
				].toSorted(),
				credentials:
					'As the enabler, verify target credential Use access and that enablement and package mappings or auto-resolution select the intended credentials.' +
					(webhook ? ' Check the endpoint signing credential too.' : ''),
				approvals:
					'Review carried or reset package capability approvals and confirm the enabler can execute the package in the target.' +
					(webhook
						? ' Recheck the webhook URL and apply-destination approvals before re-enabling an off endpoint.'
						: inboundEmail
							? ' Recheck the inbound email sender approval before turning an off enablement back on.'
							: ''),
				event_routing: webhook
					? 'Check that the webhook endpoint routes to the target package and that ingress verification works.'
					: summary.trigger_kind === 'cron'
						? 'Check the moved job schedule and that the trigger runs the target package.'
						: inboundEmail
							? 'Check that inbound email reaches the target org and matches the intended sender rule.'
							: 'Check that the target package subscribes to the intended topic and that its emitter still delivers there, including any topic rename or repoint.',
			},
		}
	})
}

/**
 * Package-transfer findings the whole-org planner cannot see: old-org
 * importers and event edges a partial move breaks, webhook signing material,
 * secrets and credentials that stay behind, and the redirect rows to write.
 */
export function reviewPackageTransfer(input: PackageTransferReviewInput): {
	clashes: Array<OrgTransferFinding>
	blockers: Array<OrgTransferFinding>
	warnings: Array<OrgTransferFinding>
	details: PackageTransferDetails
} {
	const { snapshot, plan, packageIds } = input
	const { from, to } = plan
	const source = snapshot.source
	const blockers: Array<OrgTransferFinding> = []
	const warnings: Array<OrgTransferFinding> = []
	const movedPackages = plan.moves.saved_packages
	const nameById = new Map(
		source.saved_packages.map((row) => [text(row, 'id'), text(row, 'name')]),
	)
	const label = (packageId: string) => nameById.get(packageId) ?? packageId

	for (const packageId of [...packageIds].toSorted()) {
		if (!movedPackages.some((row) => text(row, 'id') === packageId)) {
			blockers.push({
				code: 'package_not_in_source',
				message: `Package ${packageId} is not a live package of @${from.slug}.`,
				table: 'saved_packages',
				subject: packageId,
			})
		}
	}

	// K1: a package left behind cannot import across orgs.
	const movedSourceIds = new Set(
		plan.moves.entity_sources.map((row) => text(row, 'id')),
	)
	const sourcePackageBySourceId = new Map(
		source.entity_sources
			.filter((row) => text(row, 'entity_kind') === 'package')
			.map((row) => [text(row, 'id'), text(row, 'entity_id')]),
	)
	const importerEdges = new Set<string>()
	for (const artifact of source.published_bundle_artifacts) {
		const importerSourceId = text(artifact, 'source_id')
		if (movedSourceIds.has(importerSourceId)) continue
		const importerId = sourcePackageBySourceId.get(importerSourceId)
		if (!importerId || !nameById.has(importerId)) continue
		let dependencies: Array<Record<string, unknown>> = []
		try {
			const parsed: unknown = JSON.parse(
				text(artifact, 'dependencies_json') || '[]',
			)
			if (Array.isArray(parsed)) dependencies = parsed
		} catch {
			continue
		}
		for (const dependency of dependencies) {
			const depPackageId =
				typeof dependency['packageId'] === 'string'
					? dependency['packageId']
					: sourcePackageBySourceId.get(String(dependency['sourceId'] ?? ''))
			if (!depPackageId || !packageIds.has(depPackageId)) continue
			const key = `${importerId}\u0000${depPackageId}`
			if (importerEdges.has(key)) continue
			importerEdges.add(key)
			blockers.push({
				code: 'old_org_importer',
				message: `${label(importerId)} stays in @${from.slug} and imports ${label(depPackageId)}; packages cannot import across orgs, so move it too or remove the import.`,
				table: 'published_bundle_artifacts',
				subject: `${label(importerId)} -> ${label(depPackageId)}`,
			})
		}
	}

	// K5: event edges a partial move breaks block the move.
	const movedTopics = new Set<string>()
	for (const topics of input.emittedTopics.values()) {
		for (const topic of topics) movedTopics.add(topic)
	}
	for (const row of source.enablements) {
		if (text(row, 'trigger_kind') !== 'subscription') continue
		if (text(row, 'state') === 'off') continue
		const topic = text(row, 'trigger_name')
		const packageId = text(row, 'package_id')
		const moved = packageIds.has(packageId)
		if (moved && plan.enablementMode === 'leave') continue
		if (
			input.subscriptionRepoints?.some(
				(row) => row.packageId === packageId && row.fromTopic === topic,
			)
		)
			continue
		if (!moved && movedTopics.has(topic)) {
			blockers.push({
				code: 'event_edge_broken',
				message: `${label(packageId)} stays in @${from.slug} and subscribes to ${topic}, which a moved package emits; events do not cross orgs, so move them together.`,
				table: 'enablements',
				subject: `${topic} -> ${label(packageId)}`,
			})
		} else if (
			moved &&
			topic.startsWith(`@${from.slug}/`) &&
			!movedTopics.has(topic)
		) {
			const emitters = input.sourceEmitters?.get(topic)
			blockers.push({
				code: 'event_edge_broken',
				message: `${label(packageId)} subscribes to ${topic}, which no moved package emits.${
					emitters?.length
						? ` Source emitter${emitters.length === 1 ? '' : 's'} staying in @${from.slug}: ${emitters.join(', ')}.`
						: ''
				} Repoint the subscription to the equivalent topic emitted by a package owned by @${to.slug}, or include the emitter in the transfer batch.`,
				table: 'enablements',
				subject: `${topic} -> ${label(packageId)}`,
			})
		} else if (
			moved &&
			!topic.startsWith('@') &&
			input.firstParty.from &&
			!input.firstParty.to
		) {
			blockers.push({
				code: 'event_edge_broken',
				message: `${label(packageId)} subscribes to platform topic ${topic}; @${from.slug} is a first-party org and @${to.slug} is not, so first-party deliveries would stop. Add @${to.slug} to FIRST_PARTY_ORG_IDS first.`,
				table: 'enablements',
				subject: `${topic} -> ${label(packageId)}`,
			})
		}
	}

	// K4: webhook signing material. The endpoint's sealed verification
	// key is resealed in place; without one, verification needs the named
	// secret, which must already exist in the target.
	const targetSecretNames = new Set<string>()
	const movedSecretNames = new Set(
		plan.moves.secret_entries.map((row) => text(row, 'name')),
	)
	const targetUserBucketIds = new Set(
		snapshot.target.secret_buckets
			.filter((row) => isLiveRow(row) && text(row, 'scope') === 'user')
			.map((row) => text(row, 'id')),
	)
	for (const row of snapshot.target.secret_entries) {
		if (targetUserBucketIds.has(text(row, 'bucket_id')) && isLiveRow(row)) {
			targetSecretNames.add(text(row, 'name'))
		}
	}
	const webhooksKept: PackageTransferDetails['webhooks_kept'] = []
	for (const row of plan.moves.webhook_endpoints) {
		const packageLabel = label(text(row, 'package_id'))
		const name = text(row, 'webhook_name')
		webhooksKept.push({
			package: packageLabel,
			name,
			old_path_prefix: `/@${from.slug}/webhooks/`,
		})
		const secretName = row['hmac_secret_name']
		const credentialId = row['hmac_credential_id']
		const tracked = secretName != null || credentialId != null
		// Ingress falls back to the resealed stored key, never the snapshot.
		if (!tracked || row['hmac_secret_encrypted'] != null) continue
		if (typeof secretName === 'string' && targetSecretNames.has(secretName)) {
			continue
		}
		if (
			typeof credentialId === 'string' &&
			input.movedCredentialIds?.has(credentialId)
		) {
			continue
		}
		if (typeof secretName === 'string' && movedSecretNames.has(secretName)) {
			continue
		}
		blockers.push({
			code: 'webhook_signing_secret_missing',
			message: `Webhook ${packageLabel} ${name} verifies with ${typeof secretName === 'string' ? `secret ${secretName}` : 'a connected credential'} that @${to.slug} does not have. Set it in @${to.slug} (${input.baseUrl}/@${to.slug}/settings/secrets) or rotate the webhook signing secret first.`,
			table: 'webhook_endpoints',
			subject: `${packageLabel} ${name}`,
		})
	}

	// K3: package-scoped secrets and credential mappings stay behind.
	const packageSecrets: PackageTransferDetails['package_secrets'] = []
	const packageBuckets = new Map(
		source.secret_buckets
			.filter(
				(row) =>
					isLiveRow(row) &&
					text(row, 'scope') === 'package' &&
					packageIds.has(text(row, 'binding_key')),
			)
			.map((row) => [text(row, 'id'), text(row, 'binding_key')]),
	)
	for (const row of source.secret_entries) {
		const packageId = packageBuckets.get(text(row, 'bucket_id'))
		if (!packageId || !isLiveRow(row)) continue
		const entry = {
			package: label(packageId),
			name: text(row, 'name'),
			set_url: `${input.baseUrl}/@${to.slug}/settings/secrets`,
		}
		packageSecrets.push(entry)
		warnings.push({
			code: 'package_secret_not_moved',
			message: `Secret ${entry.name} of ${entry.package} stays in @${from.slug}; set it again in @${to.slug}: ${entry.set_url}`,
			table: 'secret_entries',
			subject: `${entry.package} ${entry.name}`,
		})
	}
	const credentials: PackageTransferDetails['credentials'] = []
	for (const row of input.credentialMappings) {
		// A mapping to a credential in the batch moves with its package.
		const ids = (() => {
			try {
				const parsed: unknown = JSON.parse(
					text(row, 'credential_ids_json') || '[]',
				)
				return Array.isArray(parsed) ? parsed.map(String) : []
			} catch {
				return []
			}
		})()
		if (ids.some((id) => input.movedCredentialIds?.has(id))) continue
		const entry = {
			package: label(text(row, 'package_id')),
			need: text(row, 'need_key'),
			connect_url: `${input.baseUrl}/@${to.slug}/settings/connections`,
		}
		credentials.push(entry)
		warnings.push({
			code: 'credential_reconnect_needed',
			message: `${entry.package} uses credential ${entry.need} from @${from.slug}; it does not move. Connect it in @${to.slug}: ${entry.connect_url}`,
			table: 'credential_mappings',
			subject: `${entry.package} ${entry.need}`,
		})
	}

	// Redirects: forward the old names, restore names moving back, and end
	// target-org forwards a moved package now takes over.
	const redirectsAdded: Array<PackageTransferRedirect> = []
	const redirectsRestored: Array<PackageTransferRedirect> = []
	const redirectsEnded: Array<PackageTransferRedirect> = []
	const appHosts: PackageTransferDetails['app_hosts'] = []
	const follows: PackageTransferDetails['follows'] = []
	for (const row of movedPackages) {
		const packageId = text(row, 'id')
		const slug = slugOf(text(row, 'name'))
		const oldSlugs = new Set([
			slug,
			...source.package_slug_redirects
				.filter((redirect) => text(redirect, 'package_id') === packageId)
				.map((redirect) => text(redirect, 'old_slug')),
		])
		for (const oldSlug of [...oldSlugs].toSorted()) {
			redirectsAdded.push({
				old_owner_id: from.id,
				old_slug: oldSlug,
				package_id: packageId,
			})
		}
		const newSlug = text(row, 'kody_id').toLowerCase()
		for (const redirect of input.ownerRedirects) {
			if (redirect.old_owner_id !== to.id) continue
			if (redirect.package_id === packageId) {
				redirectsRestored.push(redirect)
			} else if (redirect.old_slug === newSlug) {
				redirectsEnded.push(redirect)
			}
		}
		for (const redirect of snapshot.target.package_slug_redirects) {
			if (text(redirect, 'old_slug') !== newSlug) continue
			redirectsEnded.push({
				old_owner_id: to.id,
				old_slug: newSlug,
				package_id: text(redirect, 'package_id'),
			})
		}
		appHosts.push({
			package: label(packageId),
			old_label: `${slug}--${from.slug}`,
			new_label: `${newSlug}--${to.slug}`,
		})
		const followCount = input.followCounts.get(packageId) ?? 0
		if (followCount > 0)
			follows.push({ package: label(packageId), count: followCount })
		if (Number(row['is_internet_visible'] ?? 0) === 1) {
			warnings.push({
				code: 'internet_visibility_cleared',
				message: `${label(packageId)} becomes private in @${to.slug} until its new owner reviews and makes it internet-visible again.`,
				table: 'saved_packages',
				subject: label(packageId),
			})
		}
		warnings.push({
			code: 'package_manifest_scope_stale',
			message: `${label(packageId)} becomes @${to.slug}/${newSlug}; update package.json name, kody.emits and kody: imports to @${to.slug} on its next publish. Old @${from.slug} imports keep resolving with a deprecation warning.`,
			table: 'saved_packages',
			subject: label(packageId),
		})
	}
	for (const host of appHosts) {
		warnings.push({
			code: 'package_app_host_changed',
			message: `${host.package} also serves on ${host.new_label}; ${host.old_label} keeps serving. Add the new host to any OAuth provider redirect URIs the app registered.`,
			table: 'saved_packages',
			subject: host.package,
		})
	}
	for (const ended of redirectsEnded) {
		warnings.push({
			code: 'redirect_ended',
			message: `Moving into @${to.slug} ends 1 existing redirect of @${to.slug}/${ended.old_slug}.`,
			table: 'package_owner_redirects',
			subject: ended.old_slug,
		})
	}

	return {
		clashes: [],
		blockers,
		warnings,
		details: {
			transfer: 'packages',
			package_ids: [...packageIds].toSorted(),
			enablements_mode: plan.enablementMode,
			enablements: reviewTransferEnablements(
				plan,
				label,
				input.credentialMappings,
			),
			...(input.subscriptionRepoints?.length && {
				subscription_repoints: input.subscriptionRepoints,
			}),
			redirects_added: redirectsAdded,
			redirects_restored: redirectsRestored,
			redirects_ended: redirectsEnded,
			package_secrets: packageSecrets,
			credentials,
			app_hosts: appHosts,
			follows,
			forks: plan.moves.community_forks.length,
			webhooks_kept: webhooksKept,
		},
	}
}
