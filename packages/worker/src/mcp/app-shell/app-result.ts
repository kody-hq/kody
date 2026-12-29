/**
 * Turns an `execute` return value that asks for UI into the `kodyApp` payload
 * the app shell renders. The module returns
 * `{ __kodyApp: { package?, app?, data, actions } }`; this strips the marker,
 * checks the caller may run the named package, and signs the URL of that
 * app's client bundle. Without a package the shell's generic view renders
 * the data and buttons.
 */
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { stringifyExecutionValueForOutput } from '@kody-internal/shared/execution-result-limit.ts'
import { z } from 'zod'
import { authorizeAppVisit } from '#worker/app-visit/authorize.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import {
	buildPackageMcpAppArtifactName,
	listPackageMcpApps,
	normalizePackageWorkspacePath,
} from '#worker/package-registry/manifest.ts'
import { loadPublishedBundleArtifactByIdentity } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	buildMcpAppClientModuleUrl,
	createMcpAppClientToken,
} from './client-module.ts'
import { kodyAppReturnMarker } from './shell-html.ts'

const kodyAppMaxActions = 24
const kodyAppMaxBytes = 256 * 1024

const kodyAppActionSchema = z.object({
	label: z.string().trim().min(1).max(80),
	/** `tool` (default) calls a Kody tool; `link` and `message` ask the host. */
	type: z.enum(['tool', 'link', 'message']).optional(),
	tool: z.enum(['search', 'execute', 'api']).optional(),
	arguments: z.record(z.string(), z.unknown()).optional(),
	url: z.string().max(2048).optional(),
	text: z.string().max(4000).optional(),
	variant: z.enum(['primary', 'secondary']).optional(),
	pendingLabel: z.string().max(80).optional(),
})

const kodyAppMarkerSchema = z.object({
	/** `@org/package`, or `@org/package@app`. */
	package: z.string().trim().min(1).max(200).optional(),
	app: z.string().trim().min(1).max(64).optional(),
	data: z.unknown().optional(),
	actions: z.array(kodyAppActionSchema).max(kodyAppMaxActions).optional(),
})

export type KodyAppPayload = {
	package?: string
	app?: string
	/** Signed URL of the app's client module; absent for the generic view. */
	moduleUrl?: string
	data: unknown
	actions: Array<z.infer<typeof kodyAppActionSchema>>
	/** Why the client could not load, when the generic view is the fallback. */
	clientError?: string
}

const packageAddressPattern = /^@([^/\s@]+)\/([^/\s@]+)(?:@([^/\s@]+))?$/

/** Splits the `__kodyApp` marker off an execute return value. */
export function splitKodyAppMarker(value: unknown): {
	marker: unknown
	rest: unknown
} | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	if (!Object.hasOwn(value, kodyAppReturnMarker)) return null
	const { [kodyAppReturnMarker]: marker, ...rest } = value as Record<
		string,
		unknown
	>
	return { marker, rest: Object.keys(rest).length > 0 ? rest : null }
}

/**
 * A run result with the app marker taken out of `structuredContent.result`.
 * The generated text block is rebuilt from what remains, so the marker does
 * not stay in model-visible text; any other text is left alone.
 */
export function withoutKodyAppMarker<
	T extends {
		content: Array<unknown>
		structuredContent?: Record<string, unknown>
	},
>(result: T, rest: unknown): T {
	const original = result.structuredContent?.result
	const first = result.content[0] as
		| { type?: unknown; text?: unknown }
		| undefined
	const generated =
		first?.type === 'text' &&
		first.text === stringifyExecutionValueForOutput(original)
	return {
		...result,
		content: generated
			? [
					{ ...first, text: stringifyExecutionValueForOutput(rest) },
					...result.content.slice(1),
				]
			: result.content,
		structuredContent: { ...result.structuredContent, result: rest },
	}
}

async function resolveClientModuleUrl(input: {
	env: Env
	callerContext: McpCallerContext
	packageAddress: string
	appId: string | undefined
}): Promise<{ moduleUrl: string; package: string; app: string }> {
	const address = packageAddressPattern.exec(input.packageAddress)
	const appId = (input.appId ?? address?.[3])?.toLowerCase()
	if (!address || !appId) {
		throw new Error(
			'Name the app as package "@org/package" with app "<id>", or "@org/package@<id>".',
		)
	}
	const [, ownerHandle = '', leaf = ''] = address
	const label = `@${ownerHandle}/${leaf}@${appId}`
	const callerRequest = input.callerContext.request
	if (!callerRequest?.actor) {
		throw new Error('Sign in to load an MCP app.')
	}
	const visit = await authorizeAppVisit({
		env: input.env,
		callerRequest,
		ownerHandle,
		appSlug: leaf,
	})
	const saved = visit.kind === 'ok' ? visit.app : null
	if (!saved) {
		throw new Error(`No MCP app ${label} that you can run.`)
	}
	const { manifest, source } = await loadPackageManifestBySourceId({
		env: input.env,
		baseUrl: input.callerContext.baseUrl,
		userId: saved.userId,
		sourceId: saved.sourceId,
	})
	const commit = source.published_commit
	if (!commit) {
		throw new Error(`${label} is not published yet.`)
	}
	const definition = listPackageMcpApps(manifest).find(
		(each) => each.appId === appId,
	)?.definition
	if (!definition) {
		throw new Error(
			`${label} is not an MCP app. Declare it as kody.app.${appId} with type "mcp".`,
		)
	}
	const entryPoint = normalizePackageWorkspacePath(
		typeof definition.client === 'string'
			? definition.client
			: definition.client.entry,
	)
	const artifactName = buildPackageMcpAppArtifactName(appId)
	const loaded = await loadPublishedBundleArtifactByIdentity({
		env: input.env,
		userId: saved.userId,
		sourceId: saved.sourceId,
		kind: 'app-client',
		artifactName,
		entryPoint,
		commit,
	})
	if (!loaded?.artifact) {
		throw new Error(
			`The client bundle of ${label} is not built yet. Publish the package again.`,
		)
	}
	const token = await createMcpAppClientToken({
		env: input.env,
		claims: {
			userId: saved.userId,
			sourceId: saved.sourceId,
			commit,
			artifactName,
			entryPoint,
		},
	})
	return {
		package: `@${ownerHandle}/${leaf}`,
		app: appId,
		moduleUrl: buildMcpAppClientModuleUrl({
			baseUrl: input.callerContext.baseUrl,
			token,
			mainModule: loaded.artifact.mainModule,
		}),
	}
}

/**
 * The `kodyApp` payload for a marker, or an error string when the marker is
 * malformed. A client that cannot load degrades to the generic view.
 */
export async function resolveKodyAppPayload(input: {
	env: Env
	callerContext: McpCallerContext
	marker: unknown
}): Promise<{ payload: KodyAppPayload } | { error: string }> {
	const parsed = kodyAppMarkerSchema.safeParse(input.marker)
	if (!parsed.success) {
		return {
			error: `${kodyAppReturnMarker} is invalid: ${z.prettifyError(parsed.error)}`,
		}
	}
	const marker = parsed.data
	const payload: KodyAppPayload = {
		data: marker.data ?? null,
		actions: marker.actions ?? [],
	}
	if (
		new TextEncoder().encode(JSON.stringify(payload)).byteLength >
		kodyAppMaxBytes
	) {
		return {
			error: `${kodyAppReturnMarker} data and actions are limited to ${kodyAppMaxBytes} bytes. Return less and let an action load more.`,
		}
	}
	if (marker.package) {
		try {
			Object.assign(
				payload,
				await resolveClientModuleUrl({
					env: input.env,
					callerContext: input.callerContext,
					packageAddress: marker.package,
					appId: marker.app,
				}),
			)
		} catch (error) {
			reportHandledError('mcp-app-client-resolve', error)
			payload.package = marker.package
			payload.clientError =
				error instanceof Error ? error.message : String(error)
		}
	}
	return { payload }
}
