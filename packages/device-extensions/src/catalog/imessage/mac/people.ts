// This code runs in JavaScript for Automation on the selected Mac.
export const peopleSource = String.raw`
function contactsAccess() {
  var value = Number($.CNContactStore.authorizationStatusForEntityType(0));
  var names = ['not-determined', 'restricted', 'denied', 'authorized', 'limited'];
  var state = names[value] || 'unavailable';
  return {
    authorization: state,
    readable: state === 'authorized' || state === 'limited',
    issue:
      state === 'authorized'
        ? null
        : state === 'limited'
          ? 'Only contacts shared with Kody are visible.'
          : 'Allow Contacts access for the app running the daemon. Kody Desktop needs version 0.1.5 or newer. Full Disk Access does not grant Contacts access.'
  };
}
var contactStore;
function fetchContacts(predicate, includeAddresses) {
  if (!contactStore) contactStore = $.CNContactStore.alloc.init;
  var keysList = [
    $.CNContactIdentifierKey,
    $.CNContactGivenNameKey,
    $.CNContactMiddleNameKey,
    $.CNContactFamilyNameKey,
    $.CNContactNicknameKey,
    $.CNContactOrganizationNameKey,
    $.CNContactFormatter.descriptorForRequiredKeysForStyle(0)
  ];
  // macOS can return zero matches for a phone/email predicate unless its
  // address keys are requested, even if only the display name is returned.
  keysList = keysList.concat([$.CNContactPhoneNumbersKey, $.CNContactEmailAddressesKey]);
  var keys = $.NSMutableArray.alloc.init;
  keysList.forEach(function (key) {
    keys.addObject(key);
  });
  var rows = contactStore.unifiedContactsMatchingPredicateKeysToFetchError(predicate, keys, null);
  // A successful Contacts query does not initialize an NSError out pointer.
  // Dereferencing that pointer in JXA can crash the entire process.
  if (!rows || rows.isNil())
    throw new Error(
      'CONTACTS_ACCESS_REQUIRED: Contacts could not be read. Check Contacts permission for Kody Desktop or the actual daemon host.'
    );
  var result = [];
  for (var i = 0; i < Number(rows.count); i++) {
    var c = rows.objectAtIndex(i);
    var name =
      ObjC.unwrap($.CNContactFormatter.stringFromContactStyle(c, 0)) ||
      ObjC.unwrap(c.nickname) ||
      ObjC.unwrap(c.organizationName) ||
      '';
    var phones = [],
      emails = [];
    for (var j = 0; includeAddresses && j < Number(c.phoneNumbers.count); j++)
      phones.push(ObjC.unwrap(c.phoneNumbers.objectAtIndex(j).value.stringValue));
    for (var k = 0; includeAddresses && k < Number(c.emailAddresses.count); k++)
      emails.push(ObjC.unwrap(c.emailAddresses.objectAtIndex(k).value));
    result.push({
      id: ObjC.unwrap(c.identifier),
      name: name,
      phoneNumbers: phones,
      emailAddresses: emails
    });
  }
  return result;
}
function contactPredicate(handle) {
  return handle.indexOf('@') >= 0
    ? $.CNContact.predicateForContactsMatchingEmailAddress(handle)
    : $.CNContact.predicateForContactsMatchingPhoneNumber(
        $.CNPhoneNumber.phoneNumberWithStringValue(handle)
      );
}
var handleContactsCache = {};
function resolveHandle(handle, access) {
  if (!handle || !access.readable) return [];
  var key = '$' + handle;
  if (!Object.prototype.hasOwnProperty.call(handleContactsCache, key)) {
    try {
      handleContactsCache[key] = fetchContacts(contactPredicate(handle), false).map(function (c) {
        return { id: c.id, name: c.name };
      });
    } catch (e) {
      access.authorization = 'unavailable';
      access.readable = false;
      access.issue = String(e.message || e);
      return [];
    }
  }
  return handleContactsCache[key];
}
function normalizedHandle(value) {
  return value.indexOf('@') >= 0 ? value.toLowerCase() : value.replace(/[\s()+.\-]/g, '');
}
function contactSearch(p) {
  var access = contactsAccess();
  if (!access.readable && !(access.authorization === 'not-determined' && p.requestAccess))
    throw new Error(
      'CONTACTS_ACCESS_REQUIRED: ' +
        access.issue +
        ' Use contacts({query,requestAccess:true}) to request initial access.'
    );
  // On macOS the first contact-store fetch requests consent. Never do this during ordinary message reads.
  var predicate = p.handle
    ? contactPredicate(p.handle)
    : $.CNContact.predicateForContactsMatchingName(p.query);
  var all = fetchContacts(predicate, true),
    seen = Object.create(null);
  all = all.filter(function (c) {
    if (seen[c.id]) return false;
    seen[c.id] = true;
    return true;
  });
  return {
    contacts: all.slice(0, p.limit),
    hasMore: all.length > p.limit,
    ambiguous: all.length > 1,
    contactLookup: contactsAccess()
  };
}
function enrichMessages(page) {
  var access = contactsAccess();
  page.messages.forEach(function (m) {
    m.senderContacts = m.isFromMe ? [] : resolveHandle(m.sender, access);
    m.senderName = m.senderContacts.length === 1 ? m.senderContacts[0].name : null;
    // Chat titles are preserved. Names are separate from addresses and are never used to choose a recipient.
  });
  page.contactLookup = access;
  return page;
}

// A name can cover several phone numbers and email addresses. Searching by
// name must never fall back to searching the whole database.
function resolvePerson(person) {
  if (!person) return null;
  if (person.handle) return { status: 'resolved', handles: [normalizedHandle(person.handle)] };
  var access = contactsAccess();
  if (!access.readable) return { status: 'contacts-unavailable' };
  var matches = contactSearch({ query: person.name, limit: 10, requestAccess: false });
  if (!matches.contacts.length) return { status: 'not-found' };
  if (matches.ambiguous || matches.hasMore) {
    return {
      status: 'ambiguous',
      candidates: matches.contacts.map(function (c) {
        return c.name;
      }),
      hasMore: matches.hasMore
    };
  }
  var c = matches.contacts[0],
    handles = [],
    ambiguous = false;
  c.phoneNumbers.concat(c.emailAddresses).forEach(function (raw) {
    var key = normalizedHandle(raw);
    if (!validHandle(key) || handles.indexOf(key) !== -1) return;
    var owners = resolveHandle(raw, access);
    if (owners.length !== 1 || owners[0].id !== c.id) ambiguous = true;
    else handles.push(key);
  });
  if (!access.readable) return { status: 'contacts-unavailable' };
  if (ambiguous || handles.length > 32)
    return { status: 'ambiguous', candidates: [c.name], hasMore: false };
  if (!handles.length) return { status: 'no-address' };
  return { status: 'resolved', name: c.name, handles: handles };
}
function validHandle(value) {
  return (
    value.length <= 254 &&
    (/^[0-9]{3,20}$/.test(value) || /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value))
  );
}
function publicResolution(person) {
  if (!person || person.status !== 'resolved') return person;
  return { status: 'resolved', name: person.name || null, addressCount: person.handles.length };
}
function handleSql(expr) {
  var number = expr;
  [' ', '+', '(', ')', '-', '.'].forEach(function (c) {
    number = 'replace(' + number + ',' + sqlString(c) + ",'')";
  });
  return '(CASE WHEN instr(' + expr + ",'@')>0 THEN lower(" + expr + ') ELSE ' + number + ' END)';
}
function matchingHandles(handles) {
  return (
    '(SELECT h.ROWID FROM handle h WHERE ' +
    handleSql('h.id') +
    ' IN (' +
    handles.map(sqlString).join(',') +
    '))'
  );
}
function matchingChats(handles) {
  return (
    '(SELECT ch.chat_id FROM chat_handle_join ch WHERE ch.handle_id IN ' + matchingHandles(handles) + ')'
  );
}
function participantsSql() {
  return '(SELECT json_group_array(h.id) FROM chat_handle_join ch JOIN handle h ON h.ROWID=ch.handle_id WHERE ch.chat_id=c.ROWID)';
}
function conversationKind() {
  // A group with one remaining participant is still a group. Do not infer
  // direct delivery from a display name or an incomplete participant list.
  var size = '(SELECT COUNT(*) FROM chat_handle_join ch WHERE ch.chat_id=c.ROWID)';
  return (
    "(CASE WHEN instr(c.guid,';+;')>0 OR " +
    size +
    ">1 THEN 'group' WHEN " +
    size +
    "=1 AND (instr(c.guid,';-;')>0 OR EXISTS (SELECT 1 FROM chat_handle_join x JOIN handle y ON y.ROWID=x.handle_id WHERE x.chat_id=c.ROWID AND y.id=c.chat_identifier)) THEN 'direct' ELSE 'unknown' END)"
  );
}
function chatConstraints(p, person) {
  var where = [];
  if (p.chatId) where.push('c.ROWID=' + p.chatId);
  if (p.service) where.push('c.service_name=' + sqlString(p.service));
  if (p.scope && p.scope !== 'all') where.push(conversationKind() + '=' + sqlString(p.scope));
  if (p.participant) where.push('c.ROWID IN ' + matchingChats([normalizedHandle(p.participant)]));
  if (person) where.push('c.ROWID IN ' + matchingChats(person.handles));
  return where;
}
function describeChat(row, access) {
  row.participants = JSON.parse(row.handles || '[]')
    .filter(Boolean)
    .sort();
  delete row.handles;
  row.participantContacts = row.participants.map(function (handle) {
    return { handle: handle, contacts: resolveHandle(handle, access) };
  });
  row.contactName =
    row.kind === 'direct' &&
    row.participantContacts.length === 1 &&
    row.participantContacts[0].contacts.length === 1
      ? row.participantContacts[0].contacts[0].name
      : null;
  return row;
}
`
