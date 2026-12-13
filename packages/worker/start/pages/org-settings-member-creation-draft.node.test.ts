import { expect, test } from 'vitest'
import { rebaseMemberCreationDraft } from './org-settings-member-creation-draft.ts'

const defaults = { packages: false, credentials: true }

test('local edits survive a refetch while untouched fields rebase', () => {
	const draft = { packages: true, credentials: true }
	const next = { packages: false, credentials: false }
	expect(rebaseMemberCreationDraft(draft, defaults, next)).toEqual({
		packages: true,
		credentials: false,
	})
})

test('missing values fall back to the new saved value', () => {
	expect(rebaseMemberCreationDraft(null, defaults, defaults)).toEqual(defaults)
	expect(rebaseMemberCreationDraft(defaults, null, defaults)).toEqual(defaults)
	expect(rebaseMemberCreationDraft(defaults, defaults, null)).toBeNull()
})
