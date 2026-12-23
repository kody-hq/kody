import { parseUuid } from './uuid.ts'

export function isWorkbookRangeLink(value: unknown): value is string {
	if (typeof value !== 'string' || value.length !== 184) return false
	const parts = value.split(':')
	return parts.length === 5 && parts.every((part) => !!parseUuid(part))
}

export function parseWorkbookRangeLink(value: string | null | undefined) {
	const parts = value?.split(':')
	if (parts?.length !== 5) return
	const [sheetId, firstRow, firstColumn, lastRow, lastColumn] = parts
	if (!sheetId || !firstRow || !firstColumn || !lastRow || !lastColumn) return
	return { sheetId, firstRow, firstColumn, lastRow, lastColumn }
}
