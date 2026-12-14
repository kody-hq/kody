import { z } from 'zod'

const lineId = z.string().uuid()

export const workbookRangeLinkSchema = z
	.string()
	.length(184)
	.refine((value) => {
		const parts = value.split(':')
		return (
			parts.length === 5 &&
			parts.every((part) => lineId.safeParse(part).success)
		)
	})

export function parseWorkbookRangeLink(value: string | null | undefined) {
	const parts = value?.split(':')
	if (parts?.length !== 5) return
	const [sheetId, firstRow, firstColumn, lastRow, lastColumn] = parts
	if (!sheetId || !firstRow || !firstColumn || !lastRow || !lastColumn) return
	return { sheetId, firstRow, firstColumn, lastRow, lastColumn }
}
