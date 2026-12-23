/** Keep both coordinates in the query, which survives sign-in and account switching. */
export function parseChatFocus(value: string) {
	const match =
		/^(thread|message)-([1-9]\d{0,15})(?:-message-([1-9]\d{0,15}))?$/.exec(
			value,
		)
	if (!match) return
	const id = Number(match[2])
	if (!Number.isSafeInteger(id)) return
	if (match[1] === 'message') return match[3] ? undefined : { message: id }
	if (!match[3]) return { thread: id }
	const message = Number(match[3])
	if (Number.isSafeInteger(message) && message > id)
		return { thread: id, message }
}
