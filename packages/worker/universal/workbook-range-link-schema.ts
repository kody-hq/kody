import { z } from 'zod'
import { isWorkbookRangeLink } from './workbook-range-link.ts'

export const workbookRangeLinkSchema = z
	.string()
	.length(184)
	.refine(isWorkbookRangeLink)
