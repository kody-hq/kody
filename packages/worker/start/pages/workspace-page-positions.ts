import type { EditorState } from '@tiptap/pm/state'
import {
	absolutePositionToRelativePosition,
	relativePositionToAbsolutePosition,
	ySyncPluginKey,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { rankedPageOf } from './workspace-page-binding.ts'

/** Convert between editor positions and durable text anchors. */
export function pageEditorPositions(state: EditorState) {
	const page = rankedPageOf(state)
	if (page === null) return null
	if (page) {
		return {
			/** Changes whenever the decoded positions could change. */
			source: page as object | undefined,
			/** False while a local edit has not reached the shared Page yet. */
			current: (doc: EditorState['doc']) => page.visible.eq(doc),
			encode(position: number) {
				const anchor = page.encode(position)
				return anchor ? JSON.stringify(anchor) : null
			},
			decode(position: string) {
				return page.decode(
					Y.createRelativePositionFromJSON(JSON.parse(position)),
				)
			},
		}
	}
	const binding = ySyncPluginKey.getState(state)?.binding
	if (!binding) return null
	return {
		source: undefined,
		current: () => true,
		encode(position: number) {
			return JSON.stringify(
				absolutePositionToRelativePosition(
					position,
					binding.type,
					binding.mapping,
				),
			)
		},
		decode(position: string) {
			return relativePositionToAbsolutePosition(
				binding.doc,
				binding.type,
				Y.createRelativePositionFromJSON(JSON.parse(position)),
				binding.mapping,
			)
		},
	}
}
