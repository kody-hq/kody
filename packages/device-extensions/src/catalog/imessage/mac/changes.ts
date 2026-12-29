// This code runs in JavaScript for Automation on the selected Mac.
export const changesSource = String.raw`
function libraryIdentity() {
  var file = $.NSFileManager.defaultManager.attributesOfItemAtPathError(database(), null);
  if (!file || file.isNil())
    throw new Error('Could not identify this Messages library. Check reading access.');
  return [
    ObjC.unwrap(file.objectForKey('NSFileSystemFileNumber').stringValue),
    Number(file.fileCreationDate.timeIntervalSince1970)
  ].join(':');
}
// No message body, attributed text, address or contact lookup is needed here.
function changes(p) {
  checkHistory();
  var source = libraryIdentity();
  var started = p.started || Date.now(),
    top = ceiling({});
  if (p.since === undefined)
    return { source: source, started: started, through: top, entries: [], hasMore: false };
  if (p.since > top) throw new Error('The Messages library changed. Start a fresh changes cursor.');
  var sinceNs = String(started - 978307200000) + '000000';
  var rows = query(
    'SELECT m.ROWID AS messageId,MIN(c.ROWID) AS chatId,' +
      iso(stamp('m')) +
      ' AS createdAt FROM message m ' +
      'JOIN chat_message_join cm ON cm.message_id=m.ROWID JOIN chat c ON c.ROWID=cm.chat_id ' +
      'WHERE m.ROWID>' +
      p.since +
      ' AND m.ROWID<=' +
      top +
      ' AND m.is_from_me=0 AND ' +
      visible('m') +
      ' AND NOT ' +
      reaction() +
      ' AND ' +
      stamp('m') +
      '>=' +
      sinceNs +
      ' GROUP BY m.ROWID ORDER BY m.ROWID ASC LIMIT ' +
      (p.limit + 1)
  );
  var more = rows.length > p.limit;
  var entries = rows.slice(0, p.limit);
  return {
    source: source,
    started: started,
    through: more ? entries[entries.length - 1].messageId : top,
    entries: entries,
    hasMore: more
  };
}
`
