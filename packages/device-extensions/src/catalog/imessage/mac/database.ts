// This code runs in JavaScript for Automation on the selected Mac.
export const databaseSource = String.raw`
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('Contacts');

// Keep search terms and addresses out of process arguments. Each query gets a
// fresh, read-only SQLite connection, with no user startup script.
function task(file, args, input) {
  var p = $.NSTask.alloc.init;
  p.launchPath = file;
  p.arguments = args;
  var out = $.NSPipe.pipe,
    err = $.NSPipe.pipe;
  p.standardOutput = out;
  p.standardError = err;
  var pipe;
  if (input !== undefined) {
    pipe = $.NSPipe.pipe;
    p.standardInput = pipe;
  }
  p.launch;
  if (pipe) {
    var writer = pipe.fileHandleForWriting;
    try {
      writer.writeData($(input).dataUsingEncoding($.NSUTF8StringEncoding));
    } finally {
      writer.closeFile;
    }
  }
  function read(stream) {
    var data = stream.fileHandleForReading.readDataToEndOfFile;
    return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || '';
  }
  var stdout = read(out),
    stderr = read(err);
  p.waitUntilExit;
  return { code: p.terminationStatus, stdout: stdout, stderr: stderr };
}
function sqlString(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}
function database() {
  return ObjC.unwrap($.NSHomeDirectory()) + '/Library/Messages/chat.db';
}
function query(sql) {
  var result = task(
    '/usr/bin/sqlite3',
    ['-batch', '-bail', '-readonly', '-json', '-init', '/dev/null', '-cmd', '.timeout 3000', database()],
    sql + ';\n'
  );
  if (result.code !== 0) {
    if (/not permitted|authorization denied|unable to open database|permission denied/i.test(result.stderr))
      throw new Error('MESSAGES_ACCESS_REQUIRED: ' + readAccessHelp(runnerInfo()));
    if (/locked|busy/i.test(result.stderr))
      throw new Error('MESSAGES_BUSY: Messages is updating. Try the read again in a moment.');
    throw new Error(
      'MESSAGES_DATABASE_ERROR: The database could not be read. Check the macOS version and database schema.'
    );
  }
  if (!result.stdout.trim()) return [];
  try {
    return JSON.parse(result.stdout);
  } catch (e) {
    throw new Error('MESSAGES_DATABASE_ERROR: Unexpected database output. Narrow the request.');
  }
}
var schema;
function columns(table) {
  if (!schema) {
    var rows = query(
      "SELECT s.name AS tableName, col.name AS field FROM sqlite_schema s, pragma_table_info(s.name) col WHERE s.type='table' AND s.name IN ('message','chat','chat_message_join','handle','chat_handle_join','message_attachment_join')"
    );
    schema = Object.create(null);
    rows.forEach(function (row) {
      if (!schema[row.tableName]) schema[row.tableName] = [];
      schema[row.tableName].push(row.field);
    });
  }
  return schema[table] || [];
}
function hasColumn(table, name) {
  return columns(table).indexOf(name) !== -1;
}
function supportsHistory() {
  var needed = {
    message: ['text', 'date', 'guid', 'handle_id', 'is_from_me'],
    chat: ['guid', 'chat_identifier', 'display_name', 'service_name'],
    chat_message_join: ['chat_id', 'message_id'],
    chat_handle_join: ['chat_id', 'handle_id'],
    handle: ['id']
  };
  return Object.keys(needed).every(function (table) {
    return needed[table].every(function (column) {
      return hasColumn(table, column);
    });
  });
}
function checkHistory() {
  if (!supportsHistory())
    throw new Error('UNSUPPORTED_MESSAGES_SCHEMA: This Mac uses an unexpected Messages database layout.');
}
function attributedText(hex) {
  if (!hex) return { text: '', source: 'unavailable' };
  try {
    // Decode Apple's own NSAttributedString archive, never evaluate its text.
    var bytes = [];
    for (var i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    var encoded = '';
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (var j = 0; j < bytes.length; j += 3) {
      var a = bytes[j],
        b = bytes[j + 1],
        c = bytes[j + 2];
      encoded +=
        chars[a >> 2] +
        chars[((a & 3) << 4) | ((b || 0) >> 4)] +
        (b === undefined ? '=' : chars[((b & 15) << 2) | ((c || 0) >> 6)]) +
        (c === undefined ? '=' : chars[c & 63]);
    }
    var data = $.NSData.alloc.initWithBase64EncodedStringOptions(encoded, 0);
    var decoded = $.NSUnarchiver.unarchiveObjectWithData(data);
    var text = ObjC.unwrap(decoded.string);
    if (typeof text !== 'string') throw new Error('Not an attributed string');
    return { text: text, source: 'attributed' };
  } catch (e) {
    return { text: '', source: 'unavailable' };
  }
}
`
