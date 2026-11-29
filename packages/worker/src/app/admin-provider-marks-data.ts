import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import type { AdminProviderMarksLoaderData } from '#universal/loader-data.ts'
import {
	buildProviderMarkLogoPath,
	builtInProviderMarkAliases,
	listPlatformProviderMarks,
} from '#worker/integrations/provider-marks.ts'

export const loadAdminProviderMarksData = Effect.fn(
	'admin-provider-marks-data.loadAdminProviderMarksData',
)(function* (
	env: Pick<Env, 'APP_DB'>,
): Effect.fn.Return<AdminProviderMarksLoaderData, unknown> {
	const marks = yield* legacy(
		'admin-provider-marks-data.listPlatformProviderMarks',
		() => listPlatformProviderMarks({ db: env.APP_DB }),
	)
	return {
		ok: true,
		marks: marks.map((mark) => ({
			slug: mark.slug,
			label: mark.label,
			aliases: mark.aliases,
			builtInAliases: builtInProviderMarkAliases(mark.slug),
			logoPath: buildProviderMarkLogoPath(mark),
			createdAt: mark.createdAt,
			updatedAt: mark.updatedAt,
		})),
	}
})
