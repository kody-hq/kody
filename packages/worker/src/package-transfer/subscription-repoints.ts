import { mapWithConcurrency } from '#worker/concurrency.ts'
import { isInboundEmailApprovalTopic } from '#universal/credential-contracts.ts'
import type { OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export type SubscriptionRepoint = {
	packageId: string
	fromTopic: string
	toTopic: string
	emitterPackageId: string
}

export function transferTopic(topic: string, from: string, to: string) {
	const scope = `@${from}/`
	return topic.startsWith(scope) ? `@${to}/${topic.slice(scope.length)}` : topic
}

export async function reviewSubscriptionRepoints(input: {
	env: Env
	baseUrl: string
	plan: OrgTransferPlan
	repoints: ReadonlyArray<SubscriptionRepoint>
}) {
	const { plan, env, baseUrl } = input
	const moved = new Map(
		plan.moves.saved_packages.map((row) => [
			String(row['id']),
			String(row['source_id']),
		]),
	)
	const repoints = input.repoints.toSorted(
		(a, b) =>
			a.packageId.localeCompare(b.packageId) ||
			a.fromTopic.localeCompare(b.fromTopic),
	)
	const ids = [...new Set(repoints.map((row) => row.emitterPackageId))]
	const { results } = ids.length
		? await env.APP_DB.prepare(
				`SELECT id, source_id FROM saved_packages
			 WHERE user_id = ? AND deleted_at IS NULL
			   AND id IN (SELECT value FROM json_each(?))`,
			)
				.bind(plan.to.id, JSON.stringify(ids))
				.all<{ id: string; source_id: string }>()
		: { results: [] }
	const target = new Map(results.map((row) => [row.id, row.source_id]))
	const manifests = new Map(
		await mapWithConcurrency(
			[...new Set([...ids, ...repoints.map((row) => row.packageId)])],
			2,
			async (id) => {
				const moving = moved.has(id)
				const sourceId = moved.get(id) ?? target.get(id)
				if (!sourceId) return [id, null] as const
				try {
					const loaded = await loadServingPackageManifestBySourceId({
						env,
						baseUrl,
						sourceId,
						userId: moving ? plan.from.id : plan.to.id,
					})
					return [id, loaded] as const
				} catch {
					reportHandledError(
						'review-transfer-subscription-repoint',
						'Could not read the serving manifest.',
					)
					return [id, null] as const
				}
			},
		),
	)
	const blockers = []
	const verified = []
	const existingTopics = new Set(
		plan.moves.enablements
			.filter((row) => row['trigger_kind'] === 'subscription')
			.map((row) => JSON.stringify([row['package_id'], row['trigger_name']])),
	)
	for (const row of repoints) {
		const subscriber = manifests.get(row.packageId)
		const subscriptions = subscriber?.manifest.kody.subscriptions
		const emitter = manifests.get(row.emitterPackageId)
		const movingEmitter = moved.has(row.emitterPackageId)
		const publishesTopic =
			emitter &&
			Object.keys(emitter.manifest.kody.emits ?? {}).some(
				(topic) =>
					(movingEmitter
						? transferTopic(topic, plan.from.slug, plan.to.slug)
						: topic) === row.toTopic,
			)
		const related = repoints.filter(
			(candidate) => candidate.packageId === row.packageId,
		)
		const reason = isInboundEmailApprovalTopic(row.fromTopic)
			? 'Inbound-email subscriptions cannot be repointed because their sender rules do not apply to package events.'
			: !moved.has(row.packageId) ||
				  !subscriber?.source.published_commit ||
				  !subscriptions ||
				  !Object.hasOwn(subscriptions, row.fromTopic)
				? 'The subscription is not declared by a moving package.'
				: Object.hasOwn(subscriptions, row.toTopic) ||
					  existingTopics.has(JSON.stringify([row.packageId, row.toTopic])) ||
					  related.filter(
							(candidate) =>
								candidate.fromTopic === row.fromTopic ||
								candidate.toTopic === row.toTopic,
					  ).length !== 1
					? 'The repoint conflicts with another subscription or repoint.'
					: !row.toTopic.startsWith(`@${plan.to.slug}/`) ||
						  !publishesTopic ||
						  !emitter.source.published_commit
						? 'The destination topic must be published by the named destination package or a package moving in this batch.'
						: null
		if (reason || !emitter || !subscriber) {
			blockers.push({
				code: 'event_edge_broken' as const,
				message: reason ?? 'The destination emitter could not be read.',
				table: 'enablements',
				subject: `${row.packageId}: ${row.fromTopic} -> ${row.toTopic}`,
			})
		} else {
			verified.push({
				...row,
				subscriberCommit: subscriber.source.published_commit!,
				emitterCommit: emitter.source.published_commit!,
				movingEmitter,
			})
		}
	}
	return { blockers, verified }
}

export type VerifiedSubscriptionRepoint = Awaited<
	ReturnType<typeof reviewSubscriptionRepoints>
>['verified'][number]
