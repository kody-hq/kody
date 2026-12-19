export type OrganizationHandleDraft = {
	slug: string
	error?: string | null
	restorableSlug?: string | null
}

/** Editing creates a new draft, even when someone retypes the original handle. */
export function organizationHandleFeedback(
	draft: OrganizationHandleDraft,
	submission: {
		variables?: { handle: OrganizationHandleDraft }
		data?: { ok: true } | { ok: false; error: string; restorableSlug: string }
		error: Error | null
	},
) {
	if (submission.variables?.handle !== draft) return draft
	if (submission.data?.ok === false) return submission.data
	return { error: submission.error?.message, restorableSlug: null }
}
