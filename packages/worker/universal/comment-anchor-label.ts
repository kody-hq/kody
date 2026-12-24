import { videoTime, type CommentAnchor } from './file-collaboration.ts'

export function commentAnchorLabel(anchor: CommentAnchor): string {
	switch (anchor.kind) {
		case 'video':
		case 'audio':
			return videoTime(anchor.timeMs, true)
		case 'image':
			return anchor.imagePath
				? anchor.imagePath
				: anchor.elementId
					? `#${anchor.elementId}`
					: 'Image pin'
		case 'json':
			return anchor.pointer || 'JSON root'
		case 'csv':
			return anchor.row === 0
				? `Header, column ${anchor.column + 1}`
				: `Row ${anchor.row + 1}, column ${anchor.column + 1}`
		case 'presentation':
			return (
				(anchor.title ?? 'Slide') +
				(anchor.revealId === undefined ? '' : ' · Reveal')
			)
		case 'workbook-cell':
			return anchor.address ? 'Cell ' + anchor.address : 'Workbook cell'
		case 'block':
		case 'text':
			return anchor.quote || 'Selected block'
		case 'file':
			return 'File'
	}
}
