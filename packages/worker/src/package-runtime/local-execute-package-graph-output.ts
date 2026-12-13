import { z } from 'zod'

export const localExecutePackageGraphOutputSchema = z.object({
	modules: z.array(
		z.union([
			z.object({
				name: z.string().min(1),
				esModule: z.string(),
			}),
			z.object({
				name: z.string().min(1),
				wasm: z.object({
					sha256: z.string().regex(/^[0-9a-f]{64}$/),
					byteSize: z.number().int().nonnegative(),
					base64: z.string().optional(),
					grant: z
						.string()
						.optional()
						.describe(
							'Grant for `GET /v1/local-execute/package-wasm/{sha256}` (header `Kody-Package-Wasm-Grant`) when `base64` is absent.',
						),
				}),
			}),
		]),
	),
	imports: z.array(z.string()),
	warnings: z.array(z.string()),
	packageBindings: z.record(z.string(), z.string()),
	packageIdsByImport: z.record(z.string(), z.string()),
	revision: z
		.string()
		.optional()
		.describe(
			'Content address of the graph (package commits and artifacts). Send it back as `knownRevision` to skip module text that has not changed.',
		),
	unchanged: z
		.literal(true)
		.optional()
		.describe(
			'Set when `knownRevision` still matches: `modules` then holds only the per-caller runtime shim, which replaces the same-named module in the cached graph.',
		),
})
