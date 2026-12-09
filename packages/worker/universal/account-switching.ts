export const maxBrowserAccounts = 5
export const accountSwitchingFlag = 'browser-account-switching'

export type AccountPickerRow = {
	index: number
	name: string
	username: string
	avatarUrl: string | null
	status: 'current' | 'ready' | 'sign-in-again'
}

export type AccountPickerData = {
	expectedActor: string | null
	rows: Array<AccountPickerRow>
}
