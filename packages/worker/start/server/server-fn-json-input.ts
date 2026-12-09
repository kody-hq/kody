import { z } from 'zod'

/**
 * Server-function input is Seroval-deserialized, so a loose `z.unknown()` can
 * carry functions, promises or plugin proxies. A callable `then` on the
 * validator result is invoked by promise assimilation before the handler runs.
 * These schemas accept plain JSON data (plus `undefined`) only.
 */
export type ServerFnJsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| Array<ServerFnJsonValue>
	| { [key: string]: ServerFnJsonValue }

export const serverFnJsonValue: z.ZodType<ServerFnJsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.undefined(),
		z.array(serverFnJsonValue),
		z.record(z.string(), serverFnJsonValue),
	]),
)

export const serverFnJsonRecord = z.record(z.string(), serverFnJsonValue)
