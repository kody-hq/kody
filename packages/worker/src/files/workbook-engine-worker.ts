import { WorkerEntrypoint } from 'cloudflare:workers'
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
}
