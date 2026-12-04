/**
 * Marks a `kody dev` response that carries an uncaught package-app error as
 * JSON `{ name, message, stack }` for the CLI proxy to show. Only the local
 * dev runtimes (the CLI's workerd entry and the local Kody stack) send it.
 */
export const kodyDevErrorHeader = 'x-kody-dev-error'

export type KodyDevError = { name: string; message: string; stack: string }
