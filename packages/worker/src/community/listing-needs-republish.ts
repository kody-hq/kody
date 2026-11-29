export function listingNeedsRepublish(input: {
	listingPinnedCommit: string | null | undefined
	sourcePublishedCommit: string | null | undefined
}): boolean {
	const pin = input.listingPinnedCommit?.trim()
	const published = input.sourcePublishedCommit?.trim()
	if (!pin || !published) return false
	return pin !== published
}
