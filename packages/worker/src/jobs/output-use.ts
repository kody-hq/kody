import {
	isProductionRuntime,
	type DeploymentEnvLike,
} from '#app/deployment-env.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'

// An enabled trigger acts as a person for billing. Its credential still
// identifies the origin even when attribution.kind is "user".
export function isConsumer(request: RequestContext | null | undefined) {
	if (!request || request.attribution.kind !== 'user') return false
	if (request.credential.kind === 'execution-context-run')
		return !request.credential.contextRunEnablementId
	return [
		'session',
		'cli',
		'api-token',
		'mcp-oauth',
		'package-app',
		'file-storage',
	].includes(request.credential.kind)
}

const recent = createPromiseLruCacheByBinding<void>({
	ttlMs: 3600000,
	limit: 2000,
})

export async function recordOutputUse(
	env: DeploymentEnvLike & { APP_DB?: D1Database },
	packageId: string,
) {
	const db = env.APP_DB
	if (!db || !isProductionRuntime(env)) return
	try {
		await recent.for(db).getOrLoadSettled({
			cacheKey: packageId,
			load: () => stampOutput(db, packageId),
		})
	} catch (error) {
		console.warn('package-output-use-failed', error)
	}
}

async function stampOutput(db: D1Database, packageId: string) {
	const now = new Date()

	const result = await runD1WithRetry(() =>
		db
			.prepare(`UPDATE saved_packages SET output_used_at = ?,
    jobs_warned_at = CASE WHEN jobs_paused_at IS NULL THEN NULL ELSE jobs_warned_at END
    WHERE id = ? AND deleted_at IS NULL AND jobs_observed_at IS NOT NULL
    AND (output_used_at IS NULL OR output_used_at < ?)`)
			.bind(
				now.toISOString(),
				packageId,
				new Date(now.getTime() - 3600000).toISOString(),
			)
			.run(),
	)
	return { value: undefined, retain: result.meta.changes > 0 }
}
