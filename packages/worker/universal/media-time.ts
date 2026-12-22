export function videoTime(timeMs: number, precise = false) {
	const seconds = Math.floor(timeMs / 1000)
	const minutes = Math.floor(seconds / 60)
	const fraction = String(timeMs % 1000)
		.padStart(3, '0')
		.replace(/0+$/, '')
	const clock =
		String(seconds % 60).padStart(2, '0') +
		(precise && fraction ? `.${fraction}` : '')
	return minutes >= 60
		? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${clock}`
		: `${minutes}:${clock}`
}
