import { z } from 'zod'
import { isOrgActive } from '#worker/orgs/repo.ts'

/** Operator configuration only. This deadline limits new connections. */
export const platformAppPreviewSchema = z.strictObject({
	orgId: z.string().trim().min(1).max(128),
	expiresAt: z.iso.datetime(),
})

export type PlatformAppPreview = z.infer<typeof platformAppPreviewSchema>

export async function validatePlatformAppPreview(input: {
	db: D1Database
	preview: PlatformAppPreview
	enabled: boolean
	visibility: string
	flow: string
}) {
	if (
		!input.enabled ||
		input.visibility !== 'draft' ||
		input.flow !== 'confidential'
	) {
		return 'Preview requires an enabled confidential draft.'
	}
	const parsed = platformAppPreviewSchema.safeParse(input.preview)
	if (!parsed.success)
		return 'Provide a workspace ID and a UTC preview deadline.'
	const duration = Date.parse(parsed.data.expiresAt) - Date.now()
	if (
		!Number.isFinite(duration) ||
		duration <= 0 ||
		duration > 24 * 60 * 60 * 1000
	) {
		return 'Choose a future preview deadline within 24 hours.'
	}
	if (!(await isOrgActive(input.db, parsed.data.orgId))) {
		return 'Choose an active workspace for the preview.'
	}
	return null
}
