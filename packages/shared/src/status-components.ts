import type { PublicStatusComponentId } from './status-manual-incident.ts'

export const statusComponents = [
	{ id: 'app', name: 'App & API' },
	{ id: 'mcp', name: 'MCP endpoint' },
	{ id: 'package_apps', name: 'Package runtime' },
	{ id: 'package_execution', name: 'Package execution' },
	{ id: 'jobs', name: 'Jobs' },
	{ id: 'app_db', name: 'Primary database' },
	// AUDIT_DB is fail-open operator evidence on /health/components only;
	// it is not a public status card.
	{ id: 'kv', name: 'Key-value storage' },
	{ id: 'assets', name: 'Asset storage' },
] as const satisfies ReadonlyArray<{
	id: PublicStatusComponentId
	name: string
}>

export type StatusComponentId = (typeof statusComponents)[number]['id']

export const statusComponentIds = statusComponents.map(
	(component) => component.id,
)

export function isStatusComponentId(value: string): value is StatusComponentId {
	return (statusComponentIds as ReadonlyArray<string>).includes(value)
}

export function statusComponentName(id: StatusComponentId): string {
	const component = statusComponents.find((entry) => entry.id === id)
	return component?.name ?? id
}
