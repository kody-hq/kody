/**
 * Operator-authored narrative attached to a probe-derived incident.
 * Open/resolve stays probe-driven; this is optional public writeup, not a
 * second incident system.
 */

import { parseStoredIncidentRetrospective } from '@kody-internal/shared/status-retrospective.ts'
import {
	isStatusComponentId,
	statusComponentName,
	type IncidentView,
} from './status-types.ts'

export * from '@kody-internal/shared/status-retrospective.ts'

const incidentRetrospectiveColumn = 'retrospective'

export function incidentsTableHasRetrospectiveColumn(
	columns: ReadonlyArray<{ name: string }>,
): boolean {
	return columns.some((column) => column.name === incidentRetrospectiveColumn)
}

export const addIncidentRetrospectiveColumnSql = `ALTER TABLE incidents ADD COLUMN ${incidentRetrospectiveColumn} TEXT`

export const selectIncidentByIdSql = `SELECT id, component, started_at, resolved_at, detail, retrospective
FROM incidents WHERE id = ?`

export const updateIncidentRetrospectiveSql = `UPDATE incidents SET retrospective = ?
WHERE id = ? AND resolved_at IS NOT NULL`

export type IncidentRow = {
	id: number
	component: string
	started_at: number
	resolved_at: number | null
	detail: string | null
	retrospective: string | null
}

export function incidentRowToView(row: IncidentRow): IncidentView | null {
	if (!isStatusComponentId(row.component)) return null
	return {
		id: row.id,
		component: row.component,
		componentName: statusComponentName(row.component),
		startedAt: new Date(row.started_at).toISOString(),
		resolvedAt:
			row.resolved_at === null ? null : new Date(row.resolved_at).toISOString(),
		detail: row.detail,
		retrospective: parseStoredIncidentRetrospective(row.retrospective),
	}
}
