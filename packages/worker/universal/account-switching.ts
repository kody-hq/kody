export const maxBrowserAccounts = 5
export const accountSwitchingFlag = 'browser-account-switching'
export const deletedAccountAddMessage =
	'This account is scheduled for deletion. Sign out, then sign in to restore it.'

export type AccountPickerRow = {
	index: number
	targetId: string
	name: string
	username: string
	avatarUrl: string | null
	status: 'current' | 'ready' | 'sign-in-again'
}

export type AccountPickerData = {
	expectedActor: string | null
	rows: Array<AccountPickerRow>
}
