// This code runs in JavaScript for Automation on the selected Mac.
export const deliverySource = String.raw`
function verifyDestination(p) {
  if (p.chatId) {
    var actual = thread(p);
    if (JSON.stringify(actual) !== JSON.stringify(p.thread)) {
      throw new Error('The chat, participants or latest message changed. Review a new draft.');
    }
  } else if (!p.recipient || p.thread !== null || p.service !== 'iMessage') {
    throw new Error('New recipients require an exact iMessage address.');
  }
  if (!(Date.parse(p.expiresAt) > Date.now())) throw new Error('The draft expired. Prepare a fresh one.');
}
function failedSend(status, issue) {
  return { status: status, issue: issue, retrySafe: false };
}
function outgoing(p, before) {
  var via = 'c.service_name=' + sqlString(p.service);
  if (hasColumn('message', 'service')) via += ' AND m.service=' + sqlString(p.service);
  if (hasColumn('message', 'error')) via += ' AND COALESCE(m.error,0)=0';
  var where;
  if (p.chatId) {
    where = 'c.ROWID=' + p.chatId + ' AND c.guid=' + sqlString(p.thread.guid);
  } else {
    var address = normalizedHandle(p.recipient);
    // An outgoing row commonly has no sender handle. Always check the
    // actual direct chat, never a group containing that address.
    where =
      conversationKind() +
      "='direct' AND c.ROWID IN " +
      matchingChats([address]) +
      ' AND ' +
      handleSql('c.chat_identifier') +
      '=' +
      sqlString(address);
  }
  var selection =
    'SELECT m.ROWID AS id,MIN(c.ROWID) AS chatId,' +
    stamp('m') +
    ' AS at_ns ' +
    'FROM message m JOIN chat_message_join cm ON cm.message_id=m.ROWID JOIN chat c ON c.ROWID=cm.chat_id ' +
    'WHERE m.ROWID>' +
    before +
    ' AND m.is_from_me=1 AND ' +
    visible('m') +
    ' AND NOT ' +
    reaction() +
    ' AND ' +
    via +
    ' AND ' +
    where +
    ' GROUP BY m.ROWID ORDER BY m.ROWID DESC LIMIT 11';
  var rows = readRows(selection, 'chosen.id DESC');
  if (rows.length > 10) return null;
  return rows.filter(function (row) {
    var message = messageRow(row);
    return (
      !!row.guid &&
      !message.textTruncated &&
      message.textSource !== 'unavailable' &&
      message._fullText === p.text
    );
  });
}
function verifyRecorded(p, before) {
  for (var attempt = 0; attempt < 8; attempt++) {
    var matches = outgoing(p, before);
    if (!matches || matches.length > 1) break;
    if (matches.length === 1) {
      var row = matches[0];
      return {
        status: 'recorded',
        retrySafe: false,
        messageId: row.id,
        messageGuid: row.guid,
        chatId: row.chatId,
        service: p.service,
        remoteDeliveryConfirmed: false
      };
    }
    if (attempt < 7) $.NSThread.sleepForTimeInterval(1);
  }
  return failedSend(
    'uncertain',
    'Messages accepted the request but a unique outgoing row could not be verified. Inspect Messages before sending again.'
  );
}
function sendOnce(p) {
  var started = false;
  try {
    checkHistory();
    if (automationStatus() === 'denied')
      return failedSend(
        'blocked',
        'Allow this runner to control Messages in System Settings > Privacy & Security > Automation.'
      );
    verifyDestination(p);
    if (p.reviewOnMac) {
      if (!reviewOnMac(p)) return failedSend('cancelled', 'The Mac review was cancelled or timed out.');
      verifyDestination(p);
    }
    var before = ceiling({});
    if (!(Date.parse(p.expiresAt) > Date.now()))
      return failedSend('blocked', 'The draft expired. Prepare a fresh one.');
    started = true;
    var sent = automate(p);
    if (sent.code === 0 && sent.stdout.trim() === 'expired')
      return failedSend('blocked', 'The draft expired. Prepare a fresh one.');
    if (sent.code === 0 && sent.stdout.trim() === 'changed')
      return failedSend(
        'blocked',
        'Messages shows a different conversation or participant list. Review a new draft.'
      );
    if (sent.code === 0 && sent.stdout.trim() === 'account-unavailable')
      return failedSend('blocked', 'Check that exactly one iMessage account is enabled in Messages.');
    if (sent.code !== 0 || sent.stdout.trim() !== 'submitted') {
      var denied = /1743|not authorized|not permitted/i.test(sent.stderr);
      return failedSend(
        'uncertain',
        denied
          ? 'Check Automation permission for Messages and inspect the conversation before sending again.'
          : 'Messages automation did not confirm the request. Inspect Messages before sending again.'
      );
    }
    return verifyRecorded(p, before);
  } catch (e) {
    if (started)
      return failedSend(
        'uncertain',
        'The result could not be verified. Inspect Messages before sending again.'
      );
    return failedSend('blocked', String(e.message || 'Check Messages access on this Mac.'));
  }
}
`
