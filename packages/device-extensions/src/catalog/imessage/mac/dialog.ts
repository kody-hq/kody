// This code runs in JavaScript for Automation on the selected Mac.
export const dialogSource = String.raw`
function reviewDialog(p) {
  var app = $.NSApplication.sharedApplication;
  var alert = $.NSAlert.alloc.init;
  alert.messageText = 'Send via ' + p.service + '?';
  var workspace = $.NSWorkspace.sharedWorkspace;
  var url = workspace.URLForApplicationWithBundleIdentifier('com.apple.MobileSMS');
  if (url && !url.isNil()) alert.icon = workspace.iconForFile(url.path);
  var cancel = alert.addButtonWithTitle('Cancel');
  var send = alert.addButtonWithTitle('Send');
  // Escape and Return must both be safe. Approve only by choosing Send.
  cancel.keyEquivalent = '\r';
  send.keyEquivalent = '';
  var addresses = p.thread ? p.thread.participants : [p.recipient];
  var width = 360,
    recipients = addresses.join('\n');
  function height(value, min, max) {
    var lines = value.split(/\r\n|\r|\n/).reduce(function (n, line) {
      return n + Math.max(1, Math.ceil(line.length / 40));
    }, 0);
    return Math.min(max, Math.max(min, lines * 18 + 20));
  }
  var toHeight = height(recipients, 38, 110);
  var bodyHeight = height(p.text, 60, 210);
  var content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, bodyHeight + toHeight + 60));
  function field(title, value, y, h) {
    var heading = $.NSTextField.labelWithString(title);
    heading.font = $.NSFont.boldSystemFontOfSize(12);
    heading.frame = $.NSMakeRect(0, y + h + 4, width, 17);
    content.addSubview(heading);
    var scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, y, width, h));
    // Make an overflowing review visible even with overlay scrollbars offscreen.
    scroll.scrollerStyle = $.NSScrollerStyleLegacy;
    scroll.hasVerticalScroller = true;
    scroll.autohidesScrollers = true;
    scroll.borderType = $.NSBezelBorder;
    var view = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, scroll.contentSize.width, h - 2));
    view.editable = false;
    view.selectable = true;
    view.richText = false;
    view.font = $.NSFont.systemFontOfSize(13);
    view.textContainerInset = $.NSMakeSize(5, 8);
    view.verticallyResizable = true;
    view.horizontallyResizable = false;
    view.autoresizingMask = $.NSViewWidthSizable;
    view.textContainer.widthTracksTextView = true;
    view.string = value;
    scroll.documentView = view;
    content.addSubview(scroll);
  }
  field('Message', p.text, 0, bodyHeight);
  field(
    addresses.length === 1 ? 'To' : 'To ' + addresses.length + ' people',
    recipients,
    bodyHeight + 34,
    toHeight
  );
  alert.accessoryView = content;
  alert.layout;
  alert.window.initialFirstResponder = cancel;
  return alert;
}
function reviewOnMac(p) {
  var app = $.NSApplication.sharedApplication;
  var alert = reviewDialog(p);
  // Reserve 30 seconds of the native command for verification and submission.
  var duration = Math.min(45000, Date.parse(p.expiresAt) - Date.now());
  if (!(duration > 0)) return false;
  var deadline = Date.now() + duration;
  var timer = $.NSTimer.timerWithTimeIntervalRepeatsBlock(duration / 1000, false, function () {
    app.abortModal;
  });
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
  try {
    app.activateIgnoringOtherApps(true);
    return Number(alert.runModal) === 1001 && Date.now() < deadline;
  } finally {
    timer.invalidate;
    alert.window.orderOut(null);
  }
}
`
