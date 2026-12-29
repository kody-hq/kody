// This code runs in JavaScript for Automation on the selected Mac.
export const diagnosticsSource = String.raw`
function runnerInfo() {
  try {
    var env = $.NSProcessInfo.processInfo.environment;
    var label = ObjC.unwrap(env.objectForKey('XPC_SERVICE_NAME')) || '';
    var bundle = ObjC.unwrap(env.objectForKey('__CFBundleIdentifier')) || '';
    if (label.indexOf('codes.kody.daemon.') === 0) return 'cli-service';
    if (bundle === 'codes.kody.desktop' || label.indexOf('application.codes.kody.desktop.') === 0)
      return 'desktop';
    // Some runners pass a clean environment. Only examine ancestor executable
    // names, never arguments, and never return paths or process IDs.
    var pid = Number($.NSProcessInfo.processInfo.processIdentifier),
      node = false;
    for (var i = 0; i < 10 && pid > 1; i++) {
      var proc = task('/bin/ps', ['-p', String(pid), '-o', 'ppid=,comm=']);
      var match = proc.stdout.trim().match(/^(\d+)\s+(.+)$/);
      if (proc.code || !match) break;
      pid = Number(match[1]);
      if (/\/Kody\.app\/Contents\//.test(match[2])) return 'desktop';
      if (/\/(Terminal|iTerm|Warp|WezTerm|ghostty|Alacritty)\.app\/Contents\//i.test(match[2]))
        return 'terminal';
      if (/\/node$/.test(match[2])) node = true;
      if (pid === 1 && node && /\/node$/.test(match[2])) return 'node';
    }
  } catch (e) {}
  return 'unknown';
}
function readAccessHelp(runner) {
  var step = 'Open System Settings > Privacy & Security > Full Disk Access. ';
  if (runner === 'desktop') return step + 'Allow Kody, then quit and reopen it.';
  if (runner === 'terminal')
    return step + 'Check the terminal app that started the runner. Restart it after changing access.';
  if (runner === 'cli-service' || runner === 'node') {
    return (
      'The runner uses Node. Access granted to Kody Desktop does not apply. Check kody daemon status and choose the runner you want to trust. ' +
      step +
      'Restart that runner after changing access.'
    );
  }
  return (
    'Check kody daemon status to find the app running this Mac. ' +
    step +
    'Restart the app after changing access.'
  );
}
function automationStatus() {
  try {
    ObjC.import('ApplicationServices');
    // JXA needs a pointer binding for the opaque AEDesc. The final false
    // prohibits prompting. The OS returns procNotFound for a closed app.
    ObjC.bindFunction('AEDeterminePermissionToAutomateTarget', [
      'int',
      ['void *', 'unsigned int', 'unsigned int', 'bool']
    ]);
    var target = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier('com.apple.MobileSMS');
    var code = Number(
      $.AEDeterminePermissionToAutomateTarget(target.aeDesc, 0x2a2a2a2a, 0x2a2a2a2a, false)
    );
    return (
      { 0: 'authorized', '-1743': 'denied', '-1744': 'not-determined', '-600': 'not-running' }[code] ||
      'unknown'
    );
  } catch (e) {
    return 'unknown';
  }
}
function status() {
  var exists = !!$.NSFileManager.defaultManager.fileExistsAtPath(database());
  var info = {
    platform: 'macOS',
    osVersion: ObjC.unwrap($.NSProcessInfo.processInfo.operatingSystemVersionString),
    runner: runnerInfo(),
    databaseExists: exists,
    readable: false,
    extraSoftwareRequired: false,
    contacts: contactsAccess(),
    automation: automationStatus(),
    nextSteps: []
  };
  if (!exists) {
    info.issue =
      'Open Messages and sign in on this Mac. If you are signed in, check access. ' +
      readAccessHelp(info.runner);
  } else {
    try {
      checkHistory();
      info.readable = true;
    } catch (e) {
      info.issue = String(e.message || e);
    }
  }
  if (info.issue) info.nextSteps.push(info.issue);
  if (!info.contacts.readable)
    info.nextSteps.push(
      'For name lookup, allow Contacts for this runner. You can still use an exact phone number or email.'
    );
  if (info.automation === 'denied')
    info.nextSteps.push(
      'For sending, allow this runner to control Messages in System Settings > Privacy & Security > Automation.'
    );
  if (info.automation === 'not-running')
    info.nextSteps.push('Open Messages to check Automation permission before sending.');
  if (info.automation === 'not-determined')
    info.nextSteps.push('macOS may ask for Automation access when you approve a send.');
  return info;
}
`
