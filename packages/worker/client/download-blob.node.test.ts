import { expect, test, vi } from 'vitest'
import { downloadBlob } from './download-blob.ts'

test('downloadBlob clicks an attached download link so the browser records the file', () => {
	const click = vi.fn()
	const remove = vi.fn()
	const append = vi.fn()
	const revokeObjectURL = vi.fn()
	const createObjectURL = vi.fn(() => 'blob:download')
	const link = {
		href: '',
		download: '',
		style: {} as { display?: string },
		click,
		remove,
	}
	vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
	vi.stubGlobal('document', {
		createElement: vi.fn(() => link),
		body: { append },
	})
	vi.useFakeTimers()
	try {
		downloadBlob(new Blob(['pptx']), 'Launch.pptx')

		expect(append).toHaveBeenCalledWith(link)
		expect(link.download).toBe('Launch.pptx')
		expect(link.href).toBe('blob:download')
		expect(link.style.display).toBe('none')
		expect(click).toHaveBeenCalledTimes(1)
		expect(remove).not.toHaveBeenCalled()

		vi.advanceTimersByTime(1000)
		expect(remove).toHaveBeenCalledTimes(1)
		expect(revokeObjectURL).toHaveBeenCalledWith('blob:download')
	} finally {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	}
})
