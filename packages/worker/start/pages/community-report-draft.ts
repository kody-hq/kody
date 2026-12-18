/** Only the submitted edit owns the field and its feedback, even if later edits restore the same text. */
export function createReportDraft(setReason: (reason: string) => void) {
	let revision = 0
	return {
		edit(reason: string) {
			revision++
			setReason(reason)
		},
		capture(samePage: () => boolean) {
			const submitted = revision
			const isCurrent = () => revision === submitted && samePage()
			return {
				isCurrent,
				clear() {
					if (isCurrent()) setReason('')
				},
			}
		},
	}
}
