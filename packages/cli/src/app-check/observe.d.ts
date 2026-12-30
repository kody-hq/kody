export function observeApp(): {
	snapshot: () => {
		width: number
		scrollWidth: number
		offender: string
		maximum: number
		affected: string
		action: string
		shifts: boolean
		movement: Array<string>
		flashes: Array<{ selector: string; delay: number; duration: number }>
		colors: Array<string>
		scheme: string
		background: string
		firstBackground: string
		choice: boolean
		path: string
	}
	media: () => Array<{ selector: string; size: string }>
	discover: () => Array<string>
}
