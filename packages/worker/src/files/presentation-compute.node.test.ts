import { afterEach, expect, test, vi } from 'vitest'
import { preparePublicPresentation } from './presentation-compute.ts'

const { redactPresentationTimeline } = vi.hoisted(() => ({
	redactPresentationTimeline: vi.fn(),
}))

vi.mock('#worker/app-compute-binding.ts', () => ({
	appCompute: () => ({ redactPresentationTimeline }),
}))

afterEach(() => {
	vi.unstubAllGlobals()
	redactPresentationTimeline.mockReset()
})

const slideId = '918ee113-0673-4bae-9661-2a53c5587943'
const content = JSON.stringify({
	version: 1,
	slides: [{ id: slideId, title: 'Welcome', html: '', notes: 'Private slide' }],
	timelineHtml:
		'<script type="application/hyperframes-slideshow+json">{}</script>',
})

test('the front sends only inline timeline HTML to compute', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	redactPresentationTimeline.mockResolvedValue({
		ok: true,
		value: '<p>Public</p>',
	})
	expect(
		JSON.parse(await preparePublicPresentation(content, { score: 1 })),
	).toEqual({
		version: 1,
		audienceData: { score: 1 },
		timelineHtml: '<p>Public</p>',
		slides: [{ id: slideId, title: 'Welcome', html: '' }],
	})
	expect(redactPresentationTimeline.mock.calls).toEqual([
		[JSON.parse(content).timelineHtml],
	])
})

test('the front does not return an unredacted timeline if compute denies it', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	redactPresentationTimeline.mockResolvedValue({
		ok: false,
		message: 'The presentation timeline manifest is incomplete.',
	})
	await expect(preparePublicPresentation(content)).rejects.toThrow(
		'The presentation timeline manifest is incomplete.',
	)
})
