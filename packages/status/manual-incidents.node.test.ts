import {
	manualIncidentBodyLimit,
	manualIncidentNoteLimit,
	manualIncidentTitleLimit,
} from '@kody-internal/shared/status-manual-incident.ts'
import { expect, test, vi } from 'vitest'
import { handleManualIncidents } from './manual-incidents.ts'

const secret = 'test-secret'
function request(body: string) {
	return new Request(
		'https://status.kody.build/__maintenance/manual-incidents',
		{
			method: 'POST',
			headers: { Authorization: `Bearer ${secret}` },
			body,
		},
	)
}

test.each([false, true])(
	'accepts maximum-length multibyte incident copy (JSON unicode escapes: %s)',
	async (escaped) => {
		const action = {
			action: 'create',
			title: '漢'.repeat(manualIncidentTitleLimit),
			bodyMarkdown: '漢'.repeat(manualIncidentBodyLimit),
			note: '漢'.repeat(manualIncidentNoteLimit),
			impact: 'degraded',
			confirmPublic: true,
		}
		const json = JSON.stringify(action)
		const change = vi.fn().mockResolvedValue({ ok: true, incidents: [] })
		const response = await handleManualIncidents({
			request: request(escaped ? json.replaceAll('漢', '\\u6f22') : json),
			secret,
			change,
		})
		expect(response.status).toBe(200)
		expect(change).toHaveBeenCalledWith(
			expect.objectContaining({
				title: action.title,
				bodyMarkdown: action.bodyMarkdown,
				note: action.note,
			}),
		)
	},
)

test('rejects an oversized request before dispatching an incident operation', async () => {
	const change = vi.fn()
	const response = await handleManualIncidents({
		request: request(' '.repeat(64 * 1024)),
		secret,
		change,
	})
	expect(response.status).toBe(413)
	expect(change).not.toHaveBeenCalled()
})
