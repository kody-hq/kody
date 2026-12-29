// This code runs in JavaScript for Automation on the selected Mac.
export const historySource = String.raw`
// SQLite keeps these as 64-bit integers. Only convert to milliseconds for
// display. A JS number cannot represent every nanosecond on current dates.
function stamp(alias) {
  var date = alias + '.date';
  return (
    '(CASE WHEN ' +
    date +
    ' IS NULL THEN 0 WHEN ' +
    date +
    ' BETWEEN -1000000000000 AND 1000000000000 THEN CAST(' +
    date +
    '*1000000000 AS INTEGER) ELSE ' +
    date +
    ' END)'
  );
}
function iso(expr) {
  return (
    'CASE WHEN ' +
    expr +
    "<>0 THEN strftime('%Y-%m-%dT%H:%M:%fZ',(" +
    expr +
    "/1000000)/1000.0+978307200,'unixepoch') END"
  );
}
function ceiling(p) {
  return p.anchor ? p.anchor.ceiling : query('SELECT COALESCE(MAX(ROWID),0) AS id FROM message')[0].id;
}
function nextCursor(order, row, top) {
  return row ? [order, row.timeKey, row.id, top].join(':') : null;
}
function visible(alias) {
  var checks = [];
  ['date_retracted', 'is_deleted', 'is_system_message', 'item_type'].forEach(function (field) {
    if (hasColumn('message', field)) checks.push('COALESCE(' + alias + '.' + field + ',0)=0');
  });
  return checks.length ? '(' + checks.join(' AND ') + ')' : '1';
}
function reaction() {
  return hasColumn('message', 'associated_message_type')
    ? '(COALESCE(m.associated_message_type,0) BETWEEN 2000 AND 3999)'
    : '0';
}
function unread() {
  if (!hasColumn('message', 'is_read'))
    throw new Error('UNREAD_UNAVAILABLE: This database does not provide read status.');
  return '(m.is_from_me=0 AND m.is_read=0)';
}
function attachments() {
  return hasColumn('message_attachment_join', 'message_id')
    ? '(SELECT COUNT(*) FROM message_attachment_join a WHERE a.message_id=m.ROWID)'
    : hasColumn('message', 'cache_has_attachments')
      ? 'COALESCE(m.cache_has_attachments,0)'
      : '0';
}
function conversations(p) {
  var person = resolvePerson(p.person),
    access = contactsAccess();
  var byCreation = p.order === 'created';
  var page = {
    contactLookup: access,
    resolution: publicResolution(person),
    conversations: [],
    hasMore: false,
    nextBeforeChatId: null,
    nextCursor: null,
    order: byCreation ? 'newest-created-first' : 'recently-active-first'
  };
  if (person && person.status !== 'resolved') return page;
  checkHistory();
  var top = ceiling(p),
    where = chatConstraints(p);
  if (person) where.push('c.ROWID IN ' + matchingChats(person.handles));
  if (p.title)
    where.push(
      "instr(lower(COALESCE(NULLIF(c.display_name,''),c.chat_identifier)),lower(" +
        sqlString(p.title) +
        '))>0'
    );
  if (p.unreadOnly) unread();
  // Pick the last regular message, even when a tapback, a group rename or an
  // old message imported by sync has a larger row ID. Break time ties by ID.
  var members =
    ' FROM chat_message_join cm JOIN message m ON m.ROWID=cm.message_id ' +
    'WHERE cm.chat_id=c.ROWID AND cm.message_id<=' +
    top +
    ' AND ' +
    visible('m') +
    ' AND NOT ' +
    reaction();
  var selected =
    'SELECT c.ROWID AS id,(SELECT m.ROWID' +
    members +
    ' ORDER BY ' +
    stamp('m') +
    ' DESC,m.ROWID DESC LIMIT 1) AS lastMessageId ' +
    'FROM chat c' +
    (where.length ? ' WHERE ' + where.join(' AND ') : '');
  var count = hasColumn('message', 'is_read')
    ? '(SELECT COUNT(*)' + members + ' AND ' + unread() + ')'
    : 'NULL';
  var filters = [];
  if (p.unreadOnly) filters.push(count + '>0');
  if (p.lastFromMe !== undefined) filters.push('t.lastFromMe=' + (p.lastFromMe ? 1 : 0));
  if (p.anchor || p.beforeChatId) {
    var id = p.anchor ? p.anchor.id : p.beforeChatId;
    if (byCreation) filters.push('t.id<' + id);
    else {
      var prior = p.anchor ? p.anchor.at : '(SELECT activity FROM threads WHERE id=' + id + ')';
      filters.push('(t.activity,t.id)<(' + prior + ',' + id + ')');
    }
  }
  var rows = query(
    'WITH selected AS MATERIALIZED (' +
      selected +
      '), threads AS (' +
      'SELECT s.*,m.is_from_me AS lastFromMe,' +
      stamp('m') +
      ' AS activity FROM selected s LEFT JOIN message m ON m.ROWID=s.lastMessageId) ' +
      'SELECT t.id,c.guid AS guid,c.chat_identifier AS identifier,' +
      "COALESCE(NULLIF(c.display_name,''),c.chat_identifier) AS name,c.service_name AS service," +
      't.lastMessageId,t.lastFromMe,CAST(t.activity AS TEXT) AS timeKey,' +
      count +
      ' AS unreadCount,' +
      iso('t.activity') +
      ' AS lastMessageAt,' +
      participantsSql() +
      ' AS handles,' +
      conversationKind() +
      ' AS kind ' +
      'FROM threads t JOIN chat c ON c.ROWID=t.id' +
      (filters.length ? ' WHERE ' + filters.join(' AND ') : '') +
      ' ORDER BY ' +
      (byCreation ? '' : 't.activity DESC,') +
      't.id DESC LIMIT ' +
      (p.limit + 1)
  );
  page.hasMore = rows.length > p.limit;
  rows = rows.slice(0, p.limit);
  if (page.hasMore) {
    var last = rows[rows.length - 1];
    page.nextBeforeChatId = last.id;
    page.nextCursor = nextCursor(byCreation ? 'created' : 'activity', last, top);
  }
  page.conversations = rows.map(function (r) {
    delete r.timeKey;
    r.lastFromMe = r.lastFromMe === null ? null : !!r.lastFromMe;
    return describeChat(r, access);
  });
  return page;
}

function messageRow(row) {
  var decoded =
    row.text !== null && row.text !== ''
      ? { text: row.text, source: 'plain' }
      : attributedText(row.bodyHex);
  var text = decoded.text;
  var cut = /[\uD800-\uDBFF]/.test(text.charAt(7999)) ? 7999 : 8000;
  return {
    id: row.id,
    chatId: row.chatId,
    chatGuid: row.chatGuid,
    chatName: row.chatName,
    service: row.service,
    kind: row.kind,
    sender: row.sender,
    isFromMe: !!row.isFromMe,
    isRead: row.isRead === null ? null : !!row.isRead,
    isReaction: !!row.isReaction,
    createdAt: row.createdAt,
    text: text.slice(0, cut),
    textTruncated: text.length > cut || row.originalTextLength > 65536,
    textSource: decoded.source,
    attachmentCount: row.attachmentCount,
    searchTextTruncated: row.originalTextLength > 65536 || !!row.archiveTooLarge,
    _fullText: text
  };
}

// Restrict the expensive text and archive decode to the selected page. Only
// one chat is returned per message, even for a merged chat on the Mac.
function readRows(selection, order) {
  var body = hasColumn('message', 'attributedBody');
  var needsArchive = "(m.text IS NULL OR m.text='')";
  return query(
    'WITH chosen AS (' +
      selection +
      ') SELECT m.ROWID AS id,m.guid AS guid,c.ROWID AS chatId,c.guid AS chatGuid,' +
      "COALESCE(NULLIF(c.display_name,''),c.chat_identifier) AS chatName,c.service_name AS service," +
      conversationKind() +
      ' AS kind,h.id AS sender,m.is_from_me AS isFromMe,' +
      (hasColumn('message', 'is_read') ? 'm.is_read' : 'NULL') +
      ' AS isRead,' +
      reaction() +
      ' AS isReaction,' +
      'CAST(chosen.at_ns AS TEXT) AS timeKey,' +
      iso('chosen.at_ns') +
      ' AS createdAt,' +
      'substr(m.text,1,65536) AS text,length(m.text) AS originalTextLength,' +
      (body
        ? 'CASE WHEN ' +
          needsArchive +
          ' AND length(m.attributedBody)<=65536 THEN hex(m.attributedBody) END'
        : 'NULL') +
      ' AS bodyHex,' +
      (body ? needsArchive + ' AND length(m.attributedBody)>65536' : '0') +
      ' AS archiveTooLarge,' +
      attachments() +
      ' AS attachmentCount ' +
      'FROM chosen JOIN message m ON m.ROWID=chosen.id JOIN chat c ON c.ROWID=chosen.chatId ' +
      'LEFT JOIN handle h ON h.ROWID=m.handle_id ORDER BY ' +
      order
  );
}
function anchorTime(id) {
  var row = query('SELECT CAST(' + stamp('m') + ' AS TEXT) AS key FROM message m WHERE m.ROWID=' + id)[0];
  if (!row) throw new Error('MISSING_ANCHOR: The cursor message is gone. Restart with a time range.');
  return row.key;
}
function messageSelection(p, person, top) {
  var where = chatConstraints(p);
  var at = stamp('m'),
    byId = p.order === 'stored';
  where.push(visible('m'), 'm.ROWID<=' + top);
  if (p.anchor || p.beforeMessageId) {
    var id = p.anchor ? p.anchor.id : p.beforeMessageId;
    if (byId) where.push('m.ROWID<' + id);
    else where.push('(' + at + ',m.ROWID)<(' + (p.anchor ? p.anchor.at : anchorTime(id)) + ',' + id + ')');
  }
  if (p.afterNs !== undefined) where.push(at + '>=' + p.afterNs);
  if (p.beforeNs !== undefined) where.push(at + '<' + p.beforeNs);
  if (p.afterNs !== undefined || p.beforeNs !== undefined) where.push(at + '<>0');
  if (p.fromMe !== undefined) where.push('m.is_from_me=' + (p.fromMe ? 1 : 0));
  if (p.unreadOnly) where.push(unread());
  if (p.hasAttachments !== undefined) where.push(attachments() + (p.hasAttachments ? '>0' : '=0'));
  if (p.includeReactions === false) where.push('NOT ' + reaction());
  if (person) {
    // A sender may have left the group. Only incoming group messages can
    // match without current membership, and they must match the sender below.
    var member = 'c.ROWID IN ' + matchingChats(person.handles);
    if (p.scope !== 'direct' && p.fromMe !== true)
      where.push('(' + member + ' OR (m.is_from_me=0 AND ' + conversationKind() + "='group'))");
    else where.push(member);
    where.push(
      '(m.is_from_me=1 OR m.handle_id IN ' +
        matchingHandles(person.handles) +
        ' OR (COALESCE(m.handle_id,0)=0 AND ' +
        conversationKind() +
        "='direct'))"
    );
  }
  return (
    'SELECT m.ROWID AS id,MIN(c.ROWID) AS chatId,' +
    at +
    ' AS at_ns ' +
    'FROM message m JOIN chat_message_join cm ON cm.message_id=m.ROWID JOIN chat c ON c.ROWID=cm.chat_id ' +
    'WHERE ' +
    where.join(' AND ') +
    ' GROUP BY m.ROWID ORDER BY ' +
    (byId ? '' : 'at_ns DESC,') +
    'm.ROWID DESC LIMIT ' +
    (p.scanLimit + 1)
  );
}
function messages(p) {
  var person = resolvePerson(p.person),
    byId = p.order === 'stored';
  var page = {
    resolution: publicResolution(person),
    messages: [],
    scanned: 0,
    unreadableTextRows: 0,
    searchTruncatedRows: 0,
    hasMore: false,
    nextBeforeMessageId: null,
    nextCursor: null,
    order: byId ? 'newest-stored-first' : 'newest-first'
  };
  if (person && person.status !== 'resolved') return page;
  checkHistory();
  var top = ceiling(p);
  var rows = readRows(
    messageSelection(p, person, top),
    byId ? 'chosen.id DESC' : 'chosen.at_ns DESC,chosen.id DESC'
  );
  var needle = p.query && p.query.toLowerCase(),
    last;
  for (var i = 0; i < Math.min(rows.length, p.scanLimit); i++) {
    var row = messageRow(rows[i]);
    var pos = needle ? row._fullText.toLowerCase().indexOf(needle) : 0;
    if (pos >= 0) {
      if (needle && row.textTruncated && row.text.toLowerCase().indexOf(needle) < 0) {
        row.matchSnippet = row._fullText.slice(Math.max(0, pos - 80), pos + needle.length + 80);
      }
      delete row._fullText;
      page.messages.push(row);
    }
    page.scanned++;
    last = rows[i];
    if (row.textSource === 'unavailable') page.unreadableTextRows++;
    if (row.searchTextTruncated) page.searchTruncatedRows++;
    if (page.messages.length >= p.limit) break;
  }
  page.hasMore = page.scanned < rows.length;
  if (page.hasMore && last) {
    page.nextBeforeMessageId = last.id;
    page.nextCursor = nextCursor(byId ? 'stored' : 'time', last, top);
  }
  return page;
}

function context(p) {
  checkHistory();
  var at = stamp('m'),
    key = anchorTime(p.messageId);
  var base =
    'SELECT m.ROWID AS id,cm.chat_id AS chatId,' +
    at +
    ' AS at_ns FROM message m ' +
    'JOIN chat_message_join cm ON cm.message_id=m.ROWID WHERE cm.chat_id=' +
    p.chatId +
    ' AND ' +
    visible('m');
  function side(op, count, sort) {
    return (
      'SELECT * FROM (' +
      base +
      ' AND (' +
      at +
      ',m.ROWID)' +
      op +
      '(' +
      key +
      ',' +
      p.messageId +
      ') ORDER BY at_ns ' +
      sort +
      ',id ' +
      sort +
      ' LIMIT ' +
      count +
      ')'
    );
  }
  var rows = readRows(
    side('<', p.earlier + 1, 'DESC') +
      ' UNION ALL ' +
      base +
      ' AND m.ROWID=' +
      p.messageId +
      ' UNION ALL ' +
      side('>', p.later + 1, 'ASC'),
    'chosen.at_ns ASC,chosen.id ASC'
  );
  var anchor = rows.findIndex(function (r) {
    return r.id === p.messageId;
  });
  if (anchor < 0) throw new Error('MESSAGE_NOT_FOUND: The message is not available in this conversation.');
  var excerpt = rows.slice(Math.max(0, anchor - p.earlier), anchor + p.later + 1).map(function (r) {
    var item = messageRow(r);
    delete item._fullText;
    return item;
  });
  return enrichMessages({
    chatId: p.chatId,
    anchorId: p.messageId,
    messages: excerpt,
    hasEarlier: anchor > p.earlier,
    hasLater: rows.length - anchor - 1 > p.later,
    order: 'oldest-first'
  });
}
`
