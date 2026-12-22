// Test data only. These are the v2 JSON response shapes for a completed
// artifact, two pages of entries, and the one referenced participant.
export function mockMeet(url, meeting) {
	const { pathname, searchParams } = new URL(url)
	const conference = 'conferenceRecords/demo'
	const transcript = conference + '/transcripts/check'
	if (pathname === '/v2/' + transcript)
		return { name: transcript, state: 'FILE_GENERATED' }
	if (pathname === '/v2/' + conference)
		return { name: conference, startTime: meeting.origin }
	if (
		pathname === '/v2/' + transcript + '/entries' &&
		searchParams.get('pageSize') === '8'
	) {
		const token = searchParams.get('pageToken')
		if (token && token !== 'more+/=') return
		const index = token ? 1 : 0
		return {
			transcriptEntries: [
				{ ...meeting.entries[index], name: transcript + '/entries/' + index },
			],
			...(!index && meeting.entries.length > 1 && { nextPageToken: 'more+/=' }),
		}
	}
	if (pathname === '/v2/' + meeting.participants[0].name)
		return {
			...meeting.participants[0],
			signedinUser: {
				...meeting.participants[0].signedinUser,
				user: 'users/private',
			},
		}
}
