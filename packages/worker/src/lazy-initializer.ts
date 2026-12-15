export function lazyInitializer<T extends object>(
	initialize: () => T,
): () => T {
	let value: T | undefined
	return () => (value ??= initialize())
}
