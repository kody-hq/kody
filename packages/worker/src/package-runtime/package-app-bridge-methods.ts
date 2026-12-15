/**
 * The one allowlist of `PackageAppRuntimeBridge` methods a package-app
 * sandbox may call through `settle`, grouped by the capability area that
 * implements each. `package-app-bridge.ts` checks every name against its
 * area's class, the host refuses any other name, and the sandbox wrapper
 * receives the flat list as data. Dependency-free on purpose.
 */
export const packageAppBridgeMethodTable = {
	capabilities: [
		'appPublisherGet',
		'appRateLimit',
		'appSpendGet',
		'callCapability',
		'listMcpServerNames',
	],
	credentials: [
		'authenticatedFetch',
		'credentialClientCall',
		'packageSecretGet',
		'packageSecretHas',
	],
	events: ['packageEventDispatch'],
	realtime: [
		'realtimeBroadcast',
		'realtimeDisconnect',
		'realtimeEmit',
		'realtimeListSessions',
	],
	/** Run records, visit work, and the trusted per-package bindings. */
	runtime: [
		'packageBoundCall',
		'packageBoundFetch',
		'packageRuntimeRunFinish',
		'packageRuntimeRunStart',
		'packageRuntimeVisitWork',
	],
	storage: [
		'packageStorageClear',
		'packageStorageDelete',
		'packageStorageGet',
		'packageStorageList',
		'packageStorageSet',
		'packageStorageSql',
		'packageStorageSqlBatch',
		'storageClear',
		'storageDelete',
		'storageGet',
		'storageList',
		'storageSet',
		'storageSql',
	],
	workflows: ['workflowCreate'],
} as const

export type PackageAppBridgeArea = keyof typeof packageAppBridgeMethodTable

export type PackageAppSandboxBridgeMethod =
	(typeof packageAppBridgeMethodTable)[PackageAppBridgeArea][number]

/** Bridge methods the package-app sandbox calls through `settle`. */
let sandboxBridgeMethods:
	| ReadonlyArray<PackageAppSandboxBridgeMethod>
	| undefined

export function getPackageAppSandboxBridgeMethods() {
	return (sandboxBridgeMethods ??= Object.values(packageAppBridgeMethodTable)
		.flat()
		.sort((left, right) => left.localeCompare(right)))
}
