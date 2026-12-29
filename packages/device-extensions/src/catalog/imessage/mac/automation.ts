// Values from the draft only ever enter this fixed AppleScript via stdin.
// Messages account type can differ from a conversation's current transport.
// Match the service in chat.db and verify the participants in Messages itself.
const preamble = String.raw`use framework "Foundation"
use scripting additions
on run
  set payload to current application's NSFileHandle's fileHandleWithStandardInput()'s readDataToEndOfFile()
  set params to current application's NSJSONSerialization's JSONObjectWithData:payload options:0 |error|:(missing value)
  if params is missing value then error "Expected a Messages request."
  set addressText to (params's objectForKey:"target") as text
  set bodyText to (params's objectForKey:"body") as text
  set expirySeconds to (params's objectForKey:"expirySeconds") as real
  set expiryDate to current application's NSDate's dateWithTimeIntervalSince1970:expirySeconds
`

const existingChat = String.raw`  set expectedList to (params's objectForKey:"participants") as list
  tell application "Messages"
    if not (exists chat id addressText) then return "changed"
    set chosenTarget to chat id addressText
    if (id of chosenTarget) is not addressText then return "changed"
    set actualList to handle of every participant of chosenTarget
    if (count of actualList) is not (count of expectedList) then return "changed"
    repeat with expectedHandle in expectedList
      if actualList does not contain (expectedHandle as text) then return "changed"
    end repeat
`

const newRecipient = String.raw`  tell application "Messages"
    set enabledAccounts to (accounts whose service type is iMessage and enabled is true)
    if (count of enabledAccounts) is not 1 then return "account-unavailable"
    set chosenAccount to item 1 of enabledAccounts
    set chosenTarget to participant addressText of chosenAccount
`

// Resolving a Messages account or participants can outlast the draft.
const expiryCheck = `    if (expiryDate's timeIntervalSinceNow() as real) <= 0 then return "expired"
`

export const automationSource = `
function automationPreamble() {
  return ${JSON.stringify(preamble)};
}
function destinationScript(chat) {
  return automationPreamble() + (chat ? ${JSON.stringify(existingChat)} : ${JSON.stringify(newRecipient)});
}
function automationScript(chat) {
  return destinationScript(chat) + ${JSON.stringify(expiryCheck)} + '    send bodyText to chosenTarget\\n  end tell\\n  return "submitted"\\nend run';
}
function automate(p) {
  var payload = JSON.stringify({
    target:p.chatId ? p.thread.guid : p.recipient,
    participants:p.chatId ? p.thread.participants : [],
    body:p.text,
    expirySeconds:Date.parse(p.expiresAt) / 1000
  });
  return task('/usr/bin/osascript',['-e',automationScript(!!p.chatId)],payload);
}
`
