import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { createWorkspaceWorkbook } from '#universal/workspace-workbook.ts'
import { WorkspaceWorkbookGrid } from './workspace-workbook-grid.tsx'
import { visibleWorkbookLines } from './workbook-grid-window.ts'

vi.mock('#start/server/session-info', () => ({
	readWebsiteSessionInfo: vi.fn(),
}))
vi.mock('#start/server/public-file-copy', () => ({}))

test('the window follows jumps in either direction across zero-height and resized lines', () => {
	const heights = [36, 0, 0, 72, 36, 36, 36, 36, 36, 36, 36, 36]
	const start = visibleWorkbookLines(heights, 0, 70, 36, [0, 0])
	expect(start).toEqual([0, 4])
	const end = visibleWorkbookLines(heights, 300, 70, 36, start)
	expect(end).toEqual([8, 12])
	expect(visibleWorkbookLines(heights, 0, 70, 36, end)).toEqual(start)
	expect(visibleWorkbookLines(heights, 1, 70, 36, start)).toBe(start)
})

test('a sparse workbook initially mounts one bounded set of editors, preserving frozen and hidden lines', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.rows = Array.from({ length: 100 }, () => crypto.randomUUID())
	sheet.columns = Array.from({ length: 100 }, () => crypto.randomUUID())
	sheet.hiddenRows = [sheet.rows[2]!]
	sheet.hiddenColumns = [sheet.columns[2]!]
	sheet.frozenRow = 2
	sheet.frozenColumn = 2
	const html = renderToStaticMarkup(
		<WorkspaceWorkbookGrid
			name="Test"
			content={JSON.stringify(workbook)}
			onCellsChange={() => {}}
		/>,
	)
	expect(html).toContain('data-workbook-cell="A1"')
	expect(html).toContain('data-workbook-cell="B2"')
	expect(html).not.toContain('data-workbook-cell="C2"')
	expect(html).not.toContain('data-workbook-cell="A3"')
	expect(html).not.toContain('data-workbook-cell="CV100"')
	expect(html.match(/data-workbook-cell="/g)?.length).toBeLessThan(500)
	expect(html).toContain('aria-rowcount="101"')
	expect(html).toContain('aria-colcount="101"')
})
