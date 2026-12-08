/**
 * `kody dev` error handoff: a response with this header carries a serialized
 * uncaught handler error (`{ name, message, stack }` JSON) for the dev proxy
 * to render. Only the local dev entry and the local `kody dev` stack set it.
 */
export const kodyDevErrorHeader = 'x-kody-dev-error'

export type KodyDevSerializedError = {
	name: string
	message: string
	stack: string
}
