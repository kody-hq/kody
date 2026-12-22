/** An AbortSignal that fires on the first Ctrl-C (or SIGTERM), and its cleanup. */
export function abortOnInterrupt(): {
	signal: AbortSignal
	dispose: () => void
} {
	const controller = new AbortController()
	const abort = () => controller.abort()
	process.once('SIGINT', abort)
	process.once('SIGTERM', abort)
	return {
		signal: controller.signal,
		dispose() {
			process.off('SIGINT', abort)
			process.off('SIGTERM', abort)
		},
	}
}
