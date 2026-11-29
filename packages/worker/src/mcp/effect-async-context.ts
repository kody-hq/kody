import { AsyncLocalStorage } from 'node:async_hooks'

export function captureAsyncContext(): <A>(run: () => A) => A {
	return (
		AsyncLocalStorage as typeof AsyncLocalStorage & {
			snapshot(): <A>(run: () => A) => A
		}
	).snapshot()
}
