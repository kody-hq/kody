import type config from './tokenami.config.js'

export type Config = ReturnType<typeof config>

declare module 'tokenami' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- Tokenami reads the project configuration through declaration merging.
	interface TokenamiConfig extends Config {}
}
