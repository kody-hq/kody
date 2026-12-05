export const manualIncidentPath = '/__maintenance/manual-incidents'
export const manualIncidentImpacts = [
	'degraded',
	'partial_outage',
	'major_outage',
	'maintenance',
] as const
export const publicStatusComponentIds = [
	'app',
	'mcp',
	'package_apps',
	'package_execution',
	'jobs',
	'app_db',
	'kv',
	'assets',
] as const

export type PublicStatusComponentId = (typeof publicStatusComponentIds)[number]
export type ManualIncidentImpact = (typeof manualIncidentImpacts)[number]
export type ManualIncidentContent = {
	title: string
	bodyMarkdown: string
	impact: ManualIncidentImpact
	components: Array<PublicStatusComponentId>
}
export type ManualIncident = ManualIncidentContent & {
	id: number
	startedAt: string
	resolvedAt: string | null
	updates: Array<{
		at: string
		action: 'create' | 'update' | 'resolve'
		note: string | null
	}>
}

export type StatusIncidentWindow = { startedAt: string; resolvedAt: string }
export const statusIncidentWindowLimit = 10

export type AttachedStatusIncident = {
	incident: ManualIncident
	component: PublicStatusComponentId
	windows: Array<StatusIncidentWindow>
}

export const manualIncidentTitleLimit = 140
export const manualIncidentBodyLimit = 6000
export const manualIncidentNoteLimit = 600

export function isPublicIncidentCopy(value: string) {
	const normalized = value.normalize('NFKC')
	const decoded = normalized.replace(/%[a-f0-9]{2}/gi, (match) =>
		String.fromCharCode(Number.parseInt(match.slice(1), 16)),
	)
	return !/@[\p{L}\p{N}_-]|\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b|\b[a-f0-9]{32,}\b|\b(?:kody_at_|kody_bc_|github_pat_|gh[pousr]_|sk-[a-z0-9]|xox[baprs]-|cred_)[\w-]*|\b(?:bearer\s+|(?:api[-_ ]?key|password|client[-_ ]?secret|token)\s*[:=]\s*)[^\s]{4,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(
		decoded,
	)
}
