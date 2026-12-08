/** @jsxImportSource @emotion/react */
import { colors } from '#universal/styles/tokens.ts'
import {
	workbookSparklineLabel,
	workbookSparklineMarks,
	type WorkbookSparkline,
} from '#universal/workbook-sparkline.ts'

export function WorkbookSparklineView({
	chart,
	accessories,
}: {
	chart: WorkbookSparkline
	accessories: number
}) {
	return (
		<svg
			role="img"
			aria-label={workbookSparklineLabel(chart.kind)}
			viewBox="0 0 100 24"
			preserveAspectRatio="none"
			css={{
				position: 'absolute',
				insetBlock: 3,
				insetInlineStart: 5,
				insetInlineEnd: 5 + accessories * 18,
				width: 'auto',
				height: 'calc(100% - 6px)',
				pointerEvents: 'none',
				overflow: 'hidden',
			}}
			style={{
				width: 'max(0px, calc(100% - ' + (10 + accessories * 18) + 'px))',
			}}
		>
			{workbookSparklineMarks(chart, colors.primary).map(
				({ tag: Tag, attributes }, index) => (
					<Tag key={index} {...attributes} />
				),
			)}
		</svg>
	)
}
