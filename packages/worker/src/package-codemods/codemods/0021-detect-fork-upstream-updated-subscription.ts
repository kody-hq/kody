import * as Result from 'effect/Result'
import type {
	PackageCodemod,
	PackageCodemodContext,
	PackageCodemodFinding,
	PackageCodemodTransformResult,
} from '../types.ts'

export const detectForkUpstreamUpdatedSubscriptionCodemodId =
	'0021-detect-fork-upstream-updated-subscription'

const packageManifestPath = 'package.json'
const forkUpstreamUpdatedTopic = 'community.fork.upstream_updated'

const subscribedMessage =
	'Subscribes to community.fork.upstream_updated, which is going away. Subscribe to follow.published instead and read the upstream package from target.name. The follow.published payload has no fork, listing, previous, or current fields, so update the handler too.'

const invalidJsonMessage =
	'package.json is missing or not valid JSON; review kody.subscriptions manually.'

const invalidShapeMessage =
	'package.json#kody.subscriptions is not a record keyed by event topic; review and update manually.'

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeSnapshotPath(path: string) {
	return path.replace(/^\/+/, '')
}

/**
 * The snapshot key of the package's own manifest. Nested packages may arrive
 * keyed from the repo root or from their source root.
 */
function locateManifestKey(
	files: Record<string, string>,
	context: PackageCodemodContext | undefined,
): string {
	const manifestPath = normalizeSnapshotPath(
		context?.manifestPath ?? packageManifestPath,
	)
	const root = normalizeSnapshotPath(context?.sourceRoot ?? '').replace(
		/\/+$/,
		'',
	)
	const candidates = [manifestPath]
	if (root !== '' && manifestPath.startsWith(`${root}/`)) {
		candidates.push(manifestPath.slice(root.length + 1))
	}
	for (const candidate of candidates) {
		const key = Object.keys(files).find(
			(fileKey) => normalizeSnapshotPath(fileKey) === candidate,
		)
		if (key !== undefined) return key
	}
	return manifestPath
}

function detectForkUpstreamUpdatedSubscription(
	files: Record<string, string>,
	context?: PackageCodemodContext,
): Array<PackageCodemodFinding> {
	const manifestKey = locateManifestKey(files, context)
	const source = files[manifestKey]
	let parsed: unknown = null
	const result1 = Result.try({
		try: () => {
			parsed = typeof source === 'string' ? JSON.parse(source) : null
		},
		catch: (cause) => cause,
	})
	if (Result.isFailure(result1)) {
		parsed = null
	}
	if (!isPlainObject(parsed)) {
		return [{ path: manifestKey, message: invalidJsonMessage }]
	}
	const kody = parsed['kody']
	if (kody === undefined) return []
	if (!isPlainObject(kody)) {
		return [{ path: manifestKey, message: invalidShapeMessage }]
	}
	const subscriptions = kody['subscriptions']
	if (subscriptions === undefined) return []
	if (!isPlainObject(subscriptions)) {
		return [{ path: manifestKey, message: invalidShapeMessage }]
	}
	return forkUpstreamUpdatedTopic in subscriptions
		? [{ path: manifestKey, message: subscribedMessage }]
		: []
}

function transformForkUpstreamUpdatedSubscription(
	files: Record<string, string>,
	context?: PackageCodemodContext,
): PackageCodemodTransformResult {
	return {
		files: { ...files },
		changed: false,
		changedPaths: [],
		needsManual: detectForkUpstreamUpdatedSubscription(files, context),
	}
}

/**
 * Detect-only: counts packages that still subscribe to
 * `community.fork.upstream_updated`. The topic's payload and fan-out differ
 * from `follow.published`, so a topic rename would break handlers; owners
 * migrate by hand.
 * Remove when: a fleet scan reports zero subscribers and the topic is removed
 * (#3810).
 */
export const detectForkUpstreamUpdatedSubscriptionCodemod = {
	id: detectForkUpstreamUpdatedSubscriptionCodemodId,
	description:
		'Detect-only: list packages whose package.json#kody.subscriptions still declares community.fork.upstream_updated so owners can move to follow.published before the topic is removed.',
	// Scan the published tree of drifted packages instead of skipping them.
	applyMode: 'published-only',
	detect: detectForkUpstreamUpdatedSubscription,
	transform: transformForkUpstreamUpdatedSubscription,
} satisfies PackageCodemod
