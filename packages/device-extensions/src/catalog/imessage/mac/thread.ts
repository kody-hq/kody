// This code runs in JavaScript for Automation on the selected Mac.
export const threadSource = String.raw`
function thread(p) {
  checkHistory();
  var match = query(
    'SELECT c.guid,c.service_name AS service,c.chat_identifier AS identifier,' +
      '(SELECT COUNT(*) FROM chat_handle_join ch WHERE ch.chat_id=c.ROWID) AS members,' +
      participantsSql() +
      ' AS handles,' +
      conversationKind() +
      ' AS kind,' +
      'last.ROWID AS lastMessageId,last.guid AS lastMessageGuid ' +
      'FROM chat c LEFT JOIN message last ON last.ROWID=(' +
      'SELECT m.ROWID FROM chat_message_join cm JOIN message m ON m.ROWID=cm.message_id ' +
      'WHERE cm.chat_id=c.ROWID AND ' +
      visible('m') +
      ' AND NOT ' +
      reaction() +
      ' ORDER BY ' +
      stamp('m') +
      ' DESC,m.ROWID DESC LIMIT 1) ' +
      'WHERE c.ROWID=' +
      p.chatId
  )[0];
  if (!match || !match.guid || !match.identifier || match.service !== p.service)
    throw new Error('Check the chat ID and choose the exact service shown for this conversation.');
  var members = JSON.parse(match.handles || '[]').sort();
  var seen = Object.create(null);
  var valid =
    members.length === match.members &&
    members.every(function (handle) {
      if (typeof handle !== 'string' || !validHandle(normalizedHandle(handle)) || /[\r\n]/.test(handle))
        return false;
      var key = normalizedHandle(handle);
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  if (
    !valid ||
    match.kind === 'unknown' ||
    (match.kind === 'direct' &&
      (members.length !== 1 || normalizedHandle(members[0]) !== normalizedHandle(match.identifier))) ||
    (match.kind === 'group' && members.length < 2)
  )
    throw new Error('The chat participants could not be verified. Check the conversation in Messages.');
  if (p.expectedLastMessageId !== undefined && match.lastMessageId !== p.expectedLastMessageId)
    throw new Error('The conversation has changed. Read the latest messages and prepare a new draft.');
  return {
    guid: match.guid,
    kind: match.kind,
    participants: members,
    lastMessageId: match.lastMessageId,
    lastMessageGuid: match.lastMessageGuid
  };
}
`
