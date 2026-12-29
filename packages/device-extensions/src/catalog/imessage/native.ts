import { databaseSource } from './mac/database.ts'
import { peopleSource } from './mac/people.ts'
import { diagnosticsSource } from './mac/diagnostics.ts'
import { historySource } from './mac/history.ts'
import { changesSource } from './mac/changes.ts'
import { threadSource } from './mac/thread.ts'
import { deliverySource } from './mac/delivery.ts'
import { automationSource } from './mac/automation.ts'
import { dialogSource } from './mac/dialog.ts'

const common = [
	databaseSource,
	peopleSource,
	diagnosticsSource,
	historySource,
	threadSource,
]

// Only an explicitly confirmed send puts the Messages send command or the
// confirmation dialog in a host request. A read cannot invoke either one.
export const nativeSource = [
	...common,
	changesSource,
	String.raw`
function nativeMain(p) {
  try {
    var result;
    switch (p.action) {
      case 'status': result=status(); break;
      case 'contacts': result=contactSearch(p); break;
      case 'conversations': result=conversations(p); break;
      case 'context': result=context(p); break;
      case 'changes': result=changes(p); break;
      case 'messages':
      case 'search': result=enrichMessages(messages(p)); break;
      case 'thread': result=thread(p); break;
      default: throw new Error('Unknown native action.');
    }
    return {ok:true,result:result};
  } catch(e) {
    return {ok:false,error:String(e.message || e)};
  }
}
`,
].join('\n')

export const sendSource = [
	...common,
	deliverySource,
	automationSource,
	dialogSource,
	String.raw`
function nativeMain(p) {
  if (p.action !== 'send') throw new Error('Expected a confirmed send.');
  return {ok:true,result:sendOnce(p)};
}
`,
].join('\n')
