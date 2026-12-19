import type config from './tokenami.config.ts'

type Config = ReturnType<typeof config>

declare module 'tokenami' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface TokenamiConfig extends Config {}
}
