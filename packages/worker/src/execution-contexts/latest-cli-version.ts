import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import * as Exit from 'effect/Exit'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

const registryUrl = 'https://registry.npmjs.org/@kodycodes/cli/latest'
const freshMs = 60 * 60 * 1000
const failedMs = 5 * 60 * 1000

let cached: { version: string | null; until: number } | null = null
const lookups = new PromiseLruCache<string | null>({ retainSettled: false })

/**
 * Newest published @kodycodes/cli, used to flag outdated daemons. Best effort:
 * a slow or failed lookup returns null and the UI just shows the version.
 */
export const latestCliVersion = Effect.fn(
	'latest-cli-version.latestCliVersion',
)(function* (
	fetchImpl: typeof fetch = fetch,
	now?: number,
): Effect.fn.Return<string | null, unknown> {
	now ??= yield* Clock.currentTimeMillis

	if (cached && cached.until > now) return cached.version
	return yield* Effect.gen(function* () {
		const argument2 = {
			cacheKey: registryUrl,
			create: () =>
				Effect.gen(function* () {
					{
						const attempt1 = yield* Effect.exit(
							Effect.gen(function* () {
								const response = yield* outbound(
									'latest-cli-version.latestCliVersion.fetchImpl',
									(signal) =>
										fetchImpl(registryUrl, {
											headers: { accept: 'application/json' },
											signal,
										}),
									{ timeout: 2000 },
								).pipe(Effect.mapError(outboundCause))
								if (!response.ok)
									return yield* Effect.fail(
										new Error(`npm registry ${response.status}`),
									)
								const body = (yield* outbound(
									'latest-cli-version.latestCliVersion.json',
									() => response.json(),
									{ timeout: outboundTimeoutMs.http },
								).pipe(Effect.mapError(outboundCause))) as {
									version?: unknown
								}
								const version =
									typeof body.version === 'string' &&
									/^\d+\.\d+\.\d+/.test(body.version)
										? body.version
										: null
								cached = {
									version,
									until: now + (version ? freshMs : failedMs),
								}
								return version
							}),
						)
						if (Exit.isFailure(attempt1)) {
							cached = { version: null, until: now + failedMs }
							return null
						}
						return attempt1.value
					}
				}),
		}
		return yield* lookups.getOrCreate(argument2)
	})
})

export function resetLatestCliVersionCache() {
	cached = null
	lookups.clear()
}
