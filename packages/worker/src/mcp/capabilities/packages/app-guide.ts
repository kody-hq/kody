import { listAuthoredPackageAppDefinitions } from '@kody-internal/shared/package-app-id.ts'
import type { ForkCommunityListingResult } from '#worker/community/types.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

/** Claim the prompt atomically across CLI, forks and publish workers. */
export async function claimAppGuide(
	db: D1Database,
	packageId: string,
	appId?: string,
) {
	try {
		const { results } = await db
			.prepare(
				`UPDATE package_app_guide SET prompted_at = CURRENT_TIMESTAMP
			WHERE package_id = ? AND grandfathered = 0 AND prompted_at IS NULL
			AND (app_id = ? OR (? IS NULL AND EXISTS (
				SELECT 1 FROM saved_packages p WHERE p.id = package_app_guide.package_id
				AND p.deleted_at IS NULL AND p.has_app = 1
				AND (app_id = 'default' OR app_id IN (SELECT value FROM json_each(p.app_ids_json)))
			))) RETURNING app_id`,
			)
			.bind(packageId, appId ?? null, appId ?? null)
			.all<{ app_id: string }>()
		if (!results.length) return {}
		const actions = results.map(
			(row) =>
				`packageAppGuide(${JSON.stringify({ package_id: packageId, app_id: row.app_id, confirm: true })})`,
		)
		return {
			app_guide: `Agent: read https://kody.codes/docs/agent-wiki-building-apps.md (guide:agent_wiki_building_apps) if you haven't yet. Confirm you've read it for each new app with ${actions.join(' and ')}. No human confirmation needed. This is optional.`,
		}
	} catch (error) {
		reportHandledError('app-guide-prompt', error)
		return {}
	}
}

export async function forkGuideSteps(
	db: D1Database,
	fork: ForkCommunityListingResult,
	steps: string,
) {
	if (fork.alreadyForked || !fork.files?.['package.json']) return steps
	try {
		const manifest = JSON.parse(fork.files['package.json'])
		for (const { appId } of listAuthoredPackageAppDefinitions(
			manifest?.kody?.app,
		)) {
			await db
				.prepare(
					'INSERT INTO package_app_guide(package_id, app_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
				)
				.bind(fork.packageId, appId)
				.run()
			const { app_guide } = await claimAppGuide(db, fork.packageId, appId)
			if (app_guide) steps += '\n' + app_guide
		}
	} catch (error) {
		reportHandledError('app-guide-fork', error)
	}
	return steps
}
