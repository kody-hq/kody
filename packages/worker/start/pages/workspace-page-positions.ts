import type { EditorState } from '@tiptap/pm/state'
import {
	absolutePositionToRelativePosition,
	relativePositionToAbsolutePosition,
	ySyncPluginKey,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import {
	rankedPageBindingKey,
	readRankedPage,
} from './workspace-page-binding.ts'

/** Convert between editor positions and durable text anchors. */
export function pageEditorPositions(state: EditorState) {
	const ranked = rankedPageBindingKey.getState(state)
	if (ranked) {
		const page = readRankedPage(ranked.document, state.schema)
		return {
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
