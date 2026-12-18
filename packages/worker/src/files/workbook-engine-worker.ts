import { WorkerEntrypoint } from 'cloudflare:workers'
import {
	appendCopiedWorkbookSheet,
	readWorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import { applyWorkbookPatch } from './workbook-patch.ts'

export class WorkbookEngineEntrypoint extends WorkerEntrypoint {
	async patch(...args: Parameters<typeof applyWorkbookPatch>) {
		try {
			return { ok: true as const, value: await applyWorkbookPatch(...args) }
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error ? error.message : 'Invalid workbook changes.',
			}
		}
	}

	async appendCopiedSheet(
		targetContent: string,
		sourceContent: string,
		sourceSheetId: string,
	) {
		try {
			const value = await appendCopiedWorkbookSheet(
				readWorkspaceWorkbook(targetContent),
				readWorkspaceWorkbook(sourceContent),
				sourceSheetId,
			)
			return { ok: true as const, value }
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error ? error.message : 'Could not copy the sheet.',
			}
		}
	}
}
