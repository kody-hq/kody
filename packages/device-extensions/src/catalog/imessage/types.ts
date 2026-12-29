export type Service = 'iMessage' | 'SMS' | 'RCS'
type ContactAccess = {
	authorization:
		| 'not-determined'
		| 'restricted'
		| 'denied'
		| 'authorized'
		| 'limited'
		| 'unavailable'
	readable: boolean
	issue: string | null
}
type ContactIdentity = { id: string; name: string }
type Contact = ContactIdentity & {
	phoneNumbers: Array<string>
	emailAddresses: Array<string>
}
export type ContactPage = {
	contacts: Array<Contact>
	hasMore: boolean
	ambiguous: boolean
	contactLookup: ContactAccess
}
type Resolution =
	| { status: 'resolved'; name: string | null; addressCount: number }
	| { status: 'ambiguous'; candidates: Array<string>; hasMore: boolean }
	| { status: 'not-found' | 'contacts-unavailable' | 'no-address' }

export type Status = {
	contacts: ContactAccess
	platform: 'macOS'
	osVersion: string
	runner: 'desktop' | 'cli-service' | 'node' | 'terminal' | 'unknown'
	automation:
		| 'authorized'
		| 'denied'
		| 'not-determined'
		| 'not-running'
		| 'unknown'
	databaseExists: boolean
	readable: boolean
	extraSoftwareRequired: false
	issue?: string
	nextSteps: Array<string>
}

type Conversation = {
	id: number
	guid: string
	identifier: string
	name: string
	service: string
	kind: 'direct' | 'group' | 'unknown'
	participants: Array<string>
	participantContacts: Array<{
		handle: string
		contacts: Array<ContactIdentity>
	}>
	contactName: string | null
	lastMessageId: number | null
	lastMessageAt: string | null
	lastFromMe: boolean | null
	unreadCount: number | null
}
export type ConversationPage = {
	contactLookup: ContactAccess
	resolution: Resolution | null
	conversations: Array<Conversation>
	hasMore: boolean
	nextBeforeChatId: number | null
	nextCursor: string | null
	order: 'recently-active-first' | 'newest-created-first'
}

type Message = {
	id: number
	chatId: number
	chatGuid: string
	chatName: string
	kind: Conversation['kind']
	service: string
	sender: string | null
	senderName: string | null
	senderContacts: Array<ContactIdentity>
	isFromMe: boolean
	isRead: boolean | null
	isReaction: boolean
	createdAt: string | null
	text: string
	textTruncated: boolean
	textSource: 'plain' | 'attributed' | 'unavailable'
	attachmentCount: number
	searchTextTruncated: boolean
	/** A match outside the returned excerpt. */
	matchSnippet?: string
}
export type MessagePage = {
	contactLookup: ContactAccess
	resolution: Resolution | null
	messages: Array<Message>
	scanned: number
	unreadableTextRows: number
	searchTruncatedRows: number
	hasMore: boolean
	nextBeforeMessageId: number | null
	nextCursor: string | null
	order: 'newest-first' | 'newest-stored-first'
}
export type ContextPage = {
	contactLookup: ContactAccess
	chatId: number
	anchorId: number
	messages: Array<Message>
	hasEarlier: boolean
	hasLater: boolean
	order: 'oldest-first'
}
export type Target =
	| { recipient: string; chatId?: never; expectedLastMessageId?: never }
	| { chatId: number; expectedLastMessageId?: number; recipient?: never }

export type ThreadSnapshot = {
	guid: string
	kind: 'direct' | 'group'
	participants: Array<string>
	lastMessageId: number | null
	lastMessageGuid: string | null
}

export type MessageDraft = {
	draftId: string
	expiresAt: string
	target: Target
	text: string
	service: Service
	reviewOnMac: boolean
	thread: ThreadSnapshot | null
	digest: string
}

export type NativeReceipt =
	| {
			status: 'recorded'
			retrySafe: false
			messageId: number
			messageGuid: string
			chatId: number
			service: Service
			remoteDeliveryConfirmed: false
	  }
	| {
			status: 'cancelled' | 'uncertain' | 'blocked'
			retrySafe: false
			issue: string
	  }

type AttemptStatus = NativeReceipt['status'] | 'pending'
export type Receipt = {
	draftId: string
	status: AttemptStatus | 'not-found'
	updatedAt: string | null
	retrySafe: false
}

export type SendReceipt =
	| (NativeReceipt & { draftId: string; saved: boolean; duplicate: false })
	| (Receipt & { duplicate: true })
