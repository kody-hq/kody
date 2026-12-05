import type { PublicStatusComponentId } from './status-manual-incident.ts'

export const statusIncidentWindowPathPrefix = '/__maintenance/incident-window/'

export type StatusIncidentReference = {
	kind: 'manual' | 'probe'
	id: number
}

export type StatusIncidentWindow = StatusIncidentReference & {
	startedAt: string
	resolvedAt: string | null
	components: Array<PublicStatusComponentId>
}

export function statusIncidentWindowPath({
	kind,
	id,
}: StatusIncidentReference) {
	return `${statusIncidentWindowPathPrefix}${kind}/${id}`
}
