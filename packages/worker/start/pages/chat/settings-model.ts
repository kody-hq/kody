import type {
	ChatLayout,
	ChatSection,
	ChatSettingsChange,
} from '#universal/chat-sections.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import type { DialogProps } from '../../components/dialog.tsx'

export type ChatEditor =
	| { type: 'section'; section?: ChatSection }
	| {
			type: 'room'
			room: ChatRoomSummary
			finalFocus?: DialogProps['finalFocus']
	  }
	| {
			type: 'move'
			room: ChatRoomSummary
			sectionId: string | null
			moved?: () => void
	  }

export type SaveSettings = (change: ChatSettingsChange) => Promise<void>
export type EditorProps = {
	orgSlug: string
	editor: ChatEditor
	rooms: Array<ChatRoomSummary>
	layout: ChatLayout
	save: SaveSettings
	close: () => void
}
