/** Use Denver's clock but keep SSR and hydration identical across ICU versions. */
export function formatGuestDeadline(iso: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Denver',
		month: 'short',
		day: 'numeric',
		hourCycle: 'h12',
		hour: 'numeric',
		minute: '2-digit',
	}).formatToParts(new Date(iso))
	// Some engines insert "at" where others use a comma or a nonbreaking space.
	const { month, day, hour, minute, dayPeriod } = Object.fromEntries(
		parts.map(({ type, value }) => [type, value]),
	)
	return `${month} ${day}, ${hour}:${minute} ${dayPeriod} MT`
}
