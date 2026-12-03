import * as workers from 'cloudflare:workers'

const tracing = (workers as Partial<typeof workers>).tracing

export function tracePackageAppPhase<T>(name: string, run: () => T): T {
	return tracing?.enterSpan ? tracing.enterSpan(name, run) : run()
}
