import { expect, test } from 'vitest'
import { loginToApp } from '../../../../tools/mcp-oauth-client.ts'
import {
	createUniqueTestUser,
	createMcpClient,
	getSharedMcpE2eServer,
} from '../../../../tools/mcp-test-support.ts'

test('an authenticated agent creates, edits, and comments on the same durable file through execute', async () => {
	const server = await getSharedMcpE2eServer(),
		user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const fileId=crypto.randomUUID(),writeId=crypto.randomUUID()
 const created=[]
 try {
  await kody.fileCreate({file_id:fileId,write_id:writeId,name:'Agent collaboration.txt',media_type:'text/plain',content:'Draft'})
  created.push(fileId)
  const original=await kody.fileGet({file_id:fileId})
  const updated=await kody.fileWrite({file_id:fileId,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,content:'Reviewed draft'})
  if(!updated.ok) throw new Error('Unexpected revision conflict')
  const discussion=await kody.fileComment({file_id:fileId,command:{kind:'create',operationId:crypto.randomUUID(),threadId:crypto.randomUUID(),commentId:crypto.randomUUID(),anchor:{kind:'file'},body:'Agent review complete'}})
  const shared=await kody.fileCollaborationGet({file_id:fileId})
  const anchors=[]
  for(const [name,media_type,content,anchor] of [
   ['review.wav','audio/wav','UklGRgAAAAA=',{kind:'audio',timeMs:0}],
   ['review.png','image/png','iVBORw0KGgo=',{kind:'image',x:0.25,y:0.75}],
   ['review.json','application/json','{"items":[1]}',{kind:'json',pointer:'/items/0'}],
   ['review.csv','text/csv','Name,Status\\nExample,Ready',{kind:'csv',row:1,column:1}],
  ]) {
   const id=crypto.randomUUID()
   await kody.fileCreate({file_id:id,write_id:crypto.randomUUID(),name,media_type,content,...(anchor.kind==='audio'||anchor.kind==='image'?{encoding:'base64'}:{})})
   created.push(id)
   const snapshot=await kody.fileCollaborationGet({file_id:id})
   const command={kind:'create',operationId:crypto.randomUUID(),threadId:crypto.randomUUID(),commentId:crypto.randomUUID(),anchor:{...anchor,revisionId:snapshot.revisionId},body:'Agent anchor'}
   await kody.fileComment({file_id:id,command})
   if(anchor.kind==='json') {
    const replacement=await kody.fileWrite({file_id:id,write_id:crypto.randomUUID(),base_revision_id:snapshot.revisionId,content:'{}'})
    if(!replacement.ok) throw new Error('Unexpected JSON revision conflict')
    const retry=await kody.fileComment({file_id:id,command})
    if(retry.threads.length!==1||!retry.threads[0].outdated) throw new Error('Comment retry should return the original, now outdated thread')
   }
   const saved=await kody.fileCollaborationGet({file_id:id})
   anchors.push(saved.threads[0].anchor.kind)
  }
  const workbookId=crypto.randomUUID(),sheetId=crypto.randomUUID(),rowId=crypto.randomUUID(),columnId=crypto.randomUUID(),key=rowId+':'+columnId
  const formulaColumnId=crypto.randomUUID(),formulaKey=rowId+':'+formulaColumnId,anchorSheetId=crypto.randomUUID()
  const workbook={version:1,sheets:[{id:sheetId,name:'Review',rows:[rowId,crypto.randomUUID(),crypto.randomUUID()],columns:[columnId,formulaColumnId],cells:{[key]:{input:'TRUE',format:'text'},[formulaKey]:{input:'=Review!A1'}}},{id:anchorSheetId,name:'Reference',rows:[crypto.randomUUID()],columns:[crypto.randomUUID()],cells:{}}]}
  await kody.fileCreate({file_id:workbookId,write_id:crypto.randomUUID(),name:'Agent review workbook',media_type:'application/vnd.kody.workbook+json',content:JSON.stringify(workbook)})
  created.push(workbookId)
  const workbookFile=await kody.fileGet({file_id:workbookId})
  const formatted=await kody.workbookPatch({file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:workbookFile.file.headVersion ?? workbookFile.file.revisionId,cells:[{sheet_id:sheetId,row_id:rowId,column_id:columnId,bold:true,italic:true,alignment:"center",note:"Approved for launch",link:"https://example.com/review",checkbox:true,wrap:true,textColor:"#ffffff",fillColor:"#166534",borders:["bottom","top"],format:null}]})
  if(!formatted.ok) throw new Error('Unexpected workbook revision conflict')
  const newRows=[crypto.randomUUID(),crypto.randomUUID()]
  const beforeAppend=await kody.fileGet({file_id:workbookId})
  const appendPatch={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeAppend.file.headVersion ?? beforeAppend.file.revisionId,append_lines:{sheet_id:sheetId,axis:'rows',ids:newRows},cells:[{sheet_id:sheetId,row_id:newRows[1],column_id:columnId,input:'Added by agent'}]}
  if(!(await kody.workbookPatch(appendPatch)).ok || !(await kody.workbookPatch(appendPatch)).ok) throw new Error('Workbook append or retry failed')
  const currentWorkbook=await kody.fileGet({file_id:workbookId})
  const grownSheet=JSON.parse(currentWorkbook.file.content).sheets[0]
  if(JSON.stringify(grownSheet.rows)!==JSON.stringify([...workbook.sheets[0].rows,...newRows]) || grownSheet.cells[newRows[1]+':'+columnId]?.input!=='Added by agent') throw new Error('Append must keep order, write the new cell, and avoid duplicating rows on retry')
  const reference=workbook.sheets[1]
  const importPatch={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:currentWorkbook.file.headVersion ?? currentWorkbook.file.revisionId,import_data:{sheet_id:anchorSheetId,row_id:reference.rows[0],column_id:reference.columns[0],placement:'cell',custom_separator:'|',text:'Code|Quantity\\n00027|=2+2',plain_text:true}}
  if(!(await kody.workbookPatch(importPatch)).ok || !(await kody.workbookPatch(importPatch)).ok) throw new Error('Workbook data import or retry failed')
  const afterImport=await kody.fileGet({file_id:workbookId})
  const imported=JSON.parse(afterImport.file.content).sheets[1]
  if(imported.rows.length!==2 || imported.columns.length!==2 || imported.cells[imported.rows[1]+':'+imported.columns[1]]?.input!=='=2+2' || imported.cells[imported.rows[1]+':'+imported.columns[1]]?.format!=='text') throw new Error('Import must expand the grid, preserve literal input, and avoid duplicate lines on retry')
  const formattedCell=JSON.parse(currentWorkbook.file.content).sheets[0].cells[key]
  const filterViewId=crypto.randomUUID(),groupId=crypto.randomUUID(),mergeId=crypto.randomUUID(),chartId=crypto.randomUUID(),pivotId=crypto.randomUUID()
  const pivot={id:pivotId,firstRow:rowId,lastRow:workbook.sheets[0].rows[2],firstColumn:columnId,lastColumn:formulaColumnId,groupColumn:columnId,valueColumn:formulaColumnId,operation:'sum'}
  const conditionId=crypto.randomUUID(),dropdownId=crypto.randomUUID()
  const ruleRange={firstRow:workbook.sheets[0].rows[1],lastRow:workbook.sheets[0].rows[1],firstColumn:columnId,lastColumn:columnId,createdAt:new Date().toISOString()}
  const conditionalRule={...ruleRange,id:conditionId,kind:"textEquals",value:"Ready",color:"green"}
  const dropdownRule={...ruleRange,id:dropdownId,options:["Ready","Blocked"]}
  const namedRange={sheetId,firstRow:rowId,lastRow:rowId,firstColumn:columnId,lastColumn:columnId}
  const renamed=await kody.workbookPatch({file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:afterImport.file.headVersion ?? afterImport.file.revisionId,rename_sheet:{sheet_id:sheetId,name:"Launch review"},move_sheet:{sheet_id:sheetId,anchor_sheet_id:anchorSheetId,position:"after"},sheet_visibility:{sheet_id:anchorSheetId,hidden:true},sheet_gridlines:{sheet_id:sheetId,visible:false},resize_column:{sheet_id:sheetId,column_id:columnId,width:192},resize_row:{sheet_id:sheetId,row_id:rowId,height:80},freeze:{sheet_id:sheetId,axis:"row",count:2},chart:{sheet_id:sheetId,chart_id:chartId,chart:{id:chartId,kind:"histogram",bucketSize:5,header:false,firstRow:rowId,lastRow:workbook.sheets[0].rows[2],firstColumn:columnId,lastColumn:columnId}},pivot:{sheet_id:sheetId,pivot_id:pivotId,pivot},conditional_format:{sheet_id:sheetId,rule_id:conditionId,rule:conditionalRule},dropdown:{sheet_id:sheetId,rule_id:dropdownId,rule:dropdownRule},named_range:{name:"Launch_Status",range:namedRange},line_visibility:{sheet_id:sheetId,axis:"column",ids:[formulaColumnId],hidden:true},merge_cells:{sheet_id:sheetId,changes:[{id:mergeId,merge:{id:mergeId,firstRow:workbook.sheets[0].rows[1],lastRow:workbook.sheets[0].rows[2],firstColumn:columnId,lastColumn:columnId}}]},line_group:{sheet_id:sheetId,group_id:groupId,group:{id:groupId,axis:"row",first:workbook.sheets[0].rows[1],last:workbook.sheets[0].rows[2],collapsed:true}},filter_view:{sheet_id:sheetId,view_id:filterViewId,view:{id:filterViewId,name:"Approved rows",firstRow:rowId,lastRow:workbook.sheets[0].rows[2],firstColumn:columnId,lastColumn:formulaColumnId,header:false,conditions:{[columnId]:{mode:"exact",query:"TRUE"}}}}})
  if(!renamed.ok) throw new Error('Unexpected rename conflict')
  const reordered=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content).sheets
  const renamedSheet=reordered[1]
  if(!renamedSheet.hideGridlines) throw new Error("Expected the workbook patch to hide gridlines")
  const currentName=renamedSheet.name,renamedFormula=renamedSheet.cells[formulaKey].input
  const bucketSize=renamedSheet.charts[0].bucketSize
  const pivotCreated=renamedSheet.pivots[0].operation
  const beforeRemove=await kody.fileGet({file_id:workbookId})
  const removed=await kody.workbookPatch({file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeRemove.file.headVersion ?? beforeRemove.file.revisionId,chart:{sheet_id:sheetId,chart_id:chartId,chart:null},pivot:{sheet_id:sheetId,pivot_id:pivotId,pivot:{...pivot,operation:"count"}},conditional_format:{sheet_id:sheetId,rule_id:conditionId,rule:{...conditionalRule,color:"amber"}},dropdown:{sheet_id:sheetId,rule_id:dropdownId,rule:{...dropdownRule,options:["Ready","Waiting"]}},named_range:{name:"launch_status",range:{...namedRange,firstRow:ruleRange.firstRow,lastRow:ruleRange.firstRow}},cells:[{sheet_id:sheetId,row_id:ruleRange.firstRow,column_id:columnId,input:"Waiting"}]})
  if(!removed.ok) throw new Error('Unexpected chart removal conflict')
  const beforePivotRemove=await kody.fileGet({file_id:workbookId})
  const updatedWorkbook=JSON.parse(beforePivotRemove.file.content)
  const updatedSheet=updatedWorkbook.sheets[1]
  const namedRangeUpdated=updatedWorkbook.namedRanges[0].name==="Launch_Status"&&updatedWorkbook.namedRanges[0].firstRow===ruleRange.firstRow
  const chartRemoved=!updatedSheet.charts?.length
  const pivotUpdated=updatedSheet.pivots[0].operation
  const removedPivot=await kody.workbookPatch({file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforePivotRemove.file.headVersion ?? beforePivotRemove.file.revisionId,pivot:{sheet_id:sheetId,pivot_id:pivotId,pivot:null},conditional_format:{sheet_id:sheetId,rule_id:conditionId,rule:null},dropdown:{sheet_id:sheetId,rule_id:dropdownId,rule:null},named_range:{name:"LAUNCH_STATUS",range:null}})
  if(!removedPivot.ok) throw new Error('Unexpected pivot removal conflict')
  const finalWorkbook=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content)
  const finalSheet=finalWorkbook.sheets[1]
  const namedRangeRemoved=!finalWorkbook.namedRanges?.length
  const pivotRemoved=!finalSheet.pivots?.length
  const conditionalColor=updatedSheet.conditionalFormats[0].color
  const dropdownOptions=updatedSheet.dropdowns[0].options
  const dropdownInput=updatedSheet.cells[ruleRange.firstRow+":"+columnId].input
  const rulesRemoved=!finalSheet.conditionalFormats?.length&&!finalSheet.dropdowns?.length
  const cellComment=await kody.fileComment({file_id:workbookId,command:{kind:'create',operationId:crypto.randomUUID(),threadId:crypto.randomUUID(),commentId:crypto.randomUUID(),anchor:{kind:'workbook-cell',sheetId,rowId,columnId,address:'A1'},body:'Verify the approved value'}})
  const cellAnchor=cellComment.threads[0].anchor.kind
  const beforeNewSheet=await kody.fileGet({file_id:workbookId})
  const importNewSheet={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeNewSheet.file.headVersion ?? beforeNewSheet.file.revisionId,import_data:{placement:'new-sheet',sheet_name:'Launch review',text:'Code,Quantity\\n00028,7'}}
  if(!(await kody.workbookPatch(importNewSheet)).ok || !(await kody.workbookPatch(importNewSheet)).ok) throw new Error('Workbook new-sheet import or retry failed')
  const withNewSheet=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content)
  const newSheet=withNewSheet.sheets[2]
  if(withNewSheet.sheets.length!==3 || newSheet.name!=='Launch review 2' || newSheet.cells[newSheet.rows[1]+':'+newSheet.columns[0]]?.input!=='00028' || newSheet.cells[newSheet.rows[1]+':'+newSheet.columns[0]]?.format!=='text') throw new Error('A new-sheet import must retain identifiers and create one uniquely named sheet')
  const beforeInsert=await kody.fileGet({file_id:workbookId})
  const inserted=crypto.randomUUID()
  const insertPatch={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeInsert.file.headVersion ?? beforeInsert.file.revisionId,insert_lines:{sheet_id:sheetId,axis:'rows',ids:[inserted],before_id:rowId},cells:[{sheet_id:sheetId,row_id:inserted,column_id:columnId,input:'Inserted'}]}
  if(!(await kody.workbookPatch(insertPatch)).ok || !(await kody.workbookPatch(insertPatch)).ok) throw new Error('Workbook row insertion or retry failed')
  const afterInsert=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content).sheets[1]
  if(afterInsert.rows[0]!==inserted || afterInsert.rows[1]!==rowId || afterInsert.cells[inserted+':'+columnId]?.input!=='Inserted' || afterInsert.cells[formulaKey]?.input!=="='Launch review'!A2") throw new Error('Insertion must preserve stable cell IDs and update formula addresses')
  const beforeDelete=await kody.fileGet({file_id:workbookId})
  const deletePatch={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeDelete.file.headVersion ?? beforeDelete.file.revisionId,delete_lines:{sheet_id:sheetId,axis:'rows',ids:[inserted]}}
  if(!(await kody.workbookPatch(deletePatch)).ok || !(await kody.workbookPatch(deletePatch)).ok) throw new Error('Workbook row deletion or retry failed')
  const afterDelete=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content).sheets[1]
  if(afterDelete.rows[0]!==rowId || afterDelete.rows.includes(inserted) || afterDelete.cells[inserted+':'+columnId] || afterDelete.cells[formulaKey]?.input!=="='Launch review'!A1") throw new Error('Deletion must remove cell data and move surviving formula addresses')
  const beforeDeleteSheet=await kody.fileGet({file_id:workbookId})
  const deleteSheetPatch={file_id:workbookId,write_id:crypto.randomUUID(),base_revision_id:beforeDeleteSheet.file.headVersion ?? beforeDeleteSheet.file.revisionId,delete_sheet:{sheet_id:sheetId},cells:[{sheet_id:newSheet.id,row_id:newSheet.rows[0],column_id:newSheet.columns[0],input:"='Launch review'!A1"}]}
  if(!(await kody.workbookPatch(deleteSheetPatch)).ok || !(await kody.workbookPatch(deleteSheetPatch)).ok) throw new Error('Workbook sheet deletion or retry failed')
  const afterSheetDelete=JSON.parse((await kody.fileGet({file_id:workbookId})).file.content)
  const surviving=afterSheetDelete.sheets.find(sheet=>sheet.id===newSheet.id)
  if(afterSheetDelete.sheets.some(sheet=>sheet.id===sheetId) || surviving.cells[newSheet.rows[0]+':'+newSheet.columns[0]]?.input!=='=#REF!') throw new Error('Sheet deletion must invalidate direct references')
  return {cellAnchor,currentName,renamedFormula,bucketSize,chartRemoved,pivotCreated,pivotUpdated,pivotRemoved,conditionalColor,dropdownOptions,dropdownInput,rulesRemoved,namedRangeUpdated,namedRangeRemoved,sheetOrder:reordered.map(sheet=>sheet.name),hiddenSheet:reordered[0].hidden,columnWidth:renamedSheet.columnWidths[columnId],rowHeight:renamedSheet.rowHeights[rowId],frozenRow:renamedSheet.frozenRow,filterView:renamedSheet.filterViews[0].name,hiddenColumn:renamedSheet.hiddenColumns[0]===formulaColumnId,groupCollapsed:renamedSheet.lineGroups[0].collapsed,mergeSaved:renamedSheet.merges[0].id===mergeId,formattedCell,anchors,body:updated.file.content,actor:shared.actor.kind,comments:discussion.comments.length,author:discussion.comments[0].author.kind,sequence:shared.sequence}
 } finally { for(const id of created) await kody.fileDelete({file_id:id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
	const structured = result.structuredContent as {
		error?: unknown
		result?: unknown
	}
	expect(structured.error).toBeUndefined()
	expect(structured.result).toMatchObject({
		anchors: ['audio', 'image', 'json', 'csv'],
		body: 'Reviewed draft',
		formattedCell: {
			input: 'TRUE',
			bold: true,
			italic: true,
			alignment: 'center',
			note: 'Approved for launch',
			link: 'https://example.com/review',
			checkbox: true,
			wrap: true,
			textColor: '#ffffff',
			fillColor: '#166534',
			borders: ['top', 'bottom'],
		},
		cellAnchor: 'workbook-cell',
		currentName: 'Launch review',
		sheetOrder: ['Reference', 'Launch review'],
		hiddenSheet: true,
		columnWidth: 192,
		rowHeight: 80,
		frozenRow: 2,
		bucketSize: 5,
		chartRemoved: true,
		pivotCreated: 'sum',
		pivotUpdated: 'count',
		pivotRemoved: true,
		conditionalColor: 'amber',
		dropdownOptions: ['Ready', 'Waiting'],
		dropdownInput: 'Waiting',
		rulesRemoved: true,
		namedRangeUpdated: true,
		namedRangeRemoved: true,
		filterView: 'Approved rows',
		hiddenColumn: true,
		groupCollapsed: true,
		mergeSaved: true,
		renamedFormula: "='Launch review'!A1",
		actor: 'agent',
		comments: 1,
		author: 'agent',
	})
})

test('an agent randomizes a workbook range exactly once when a write is retried', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const rows=Array.from({length:4},()=>crypto.randomUUID())
 const columns=Array.from({length:3},()=>crypto.randomUUID())
 const workbook={version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells:{
  [rows[0]+':'+columns[0]]:{input:'Alpha'},[rows[0]+':'+columns[1]]:{input:'11'},
  [rows[1]+':'+columns[0]]:{input:'Beta'},[rows[1]+':'+columns[1]]:{input:'22'},
  [rows[0]+':'+columns[2]]:{input:'=B1*2'},[rows[1]+':'+columns[2]]:{input:'=B2*2'},
  [rows[2]+':'+columns[0]]:{input:'=SEQUENCE(2,1)'},
 }}]}
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content:JSON.stringify(workbook)})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:'10000000-0000-4000-8000-000000000000',base_revision_id:original.file.headVersion ?? original.file.revisionId,randomize_range:{sheet_id,first_row_id:rows[0],last_row_id:rows[1],first_column_id:columns[0],last_column_id:columns[2]}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Workbook randomize failed')
  const updated=await kody.fileGet({file_id})
  const shuffled=JSON.parse(updated.file.content).sheets[0]
  if(shuffled.cells[rows[0]+':'+columns[0]]?.input!=='Beta' || shuffled.cells[rows[0]+':'+columns[1]]?.input!=='22') throw new Error('Randomizing must move each selected row as a unit')
  if(!(await kody.workbookPatch(patch)).ok || (await kody.fileGet({file_id})).file.content!==updated.file.content) throw new Error('Randomizing must keep the same row order on retry')
  if(shuffled.cells[rows[0]+':'+columns[2]]?.input!=='=B1*2') throw new Error('Randomizing must rebase relative formula references')
  let rejected=false
  try {
   await kody.workbookPatch({...patch,write_id:crypto.randomUUID(),base_revision_id:updated.file.headVersion ?? updated.file.revisionId,randomize_range:{sheet_id,first_row_id:rows[2],last_row_id:rows[3],first_column_id:columns[0],last_column_id:columns[0]}})
  } catch (error) {
   if(!String(error).includes('Choose a range without merged cells or array formula results.')) throw error
   rejected=true
  }
  if(!rejected || (await kody.fileGet({file_id})).file.content!==updated.file.content) throw new Error('Randomizing must leave spilled array results intact')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent cleans up and replaces text without changing formulas by default', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const row=crypto.randomUUID()
 const columns=Array.from({length:4},()=>crypto.randomUUID())
 const key=(i)=>row+':'+columns[i]
 const cells={
  [key(0)]:{input:'  June   plan  ',bold:true,overflow:true,fillColor:'#123456',note:'Keep this'},
  [key(1)]:{input:'="June   plan"'},
  [key(2)]:{input:'  =literal text  '},
  [key(3)]:{input:'  outside  '},
 }
 const sibling=(name,hidden)=>{const r=crypto.randomUUID(),c=crypto.randomUUID(); return {id:crypto.randomUUID(),name,hidden,rows:[r],columns:[c],cells:{[r+':'+c]:{input:'plan June'}}}}
 const visible=sibling('Visible',undefined),hidden=sibling('Hidden',true)
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows:[row],columns,cells},visible,hidden]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,trim_whitespace:{sheet_id,first_row_id:row,last_row_id:row,first_column_id:columns[0],last_column_id:columns[2]}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Trimming failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const trimmed=JSON.parse(updated).sheets[0].cells
  if(trimmed[key(0)].input!=='June plan'||!trimmed[key(0)].bold) throw new Error('Expected trimmed text with its original style')
  if(trimmed[key(1)].input!==cells[key(1)].input) throw new Error('The formula changed')
  if(trimmed[key(2)].input!=='=literal text'||trimmed[key(2)].format!=='text') throw new Error('Expected literal text with its nonbreaking space')
  if(trimmed[key(3)].input!==cells[key(3)].input) throw new Error('Cell outside the range changed')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  const afterTrim=await kody.fileGet({file_id})
  const clear={file_id,write_id:crypto.randomUUID(),base_revision_id:afterTrim.file.headVersion ?? afterTrim.file.revisionId,clear_formatting:patch.trim_whitespace}
  if(!(await kody.workbookPatch(clear)).ok) throw new Error('Clearing formatting failed')
  const clearedContent=(await kody.fileGet({file_id})).file.content
  const cleared=JSON.parse(clearedContent).sheets[0].cells
  if(cleared[key(0)].bold||cleared[key(0)].overflow||cleared[key(0)].fillColor||cleared[key(0)].input!=='June plan'||cleared[key(0)].note!=='Keep this') throw new Error('Expected styles to clear while input and note survive')
  if(cleared[key(1)].input!==cells[key(1)].input||cleared[key(2)].format!=='text'||cleared[key(2)].input!==trimmed[key(2)].input) throw new Error('Expected formulas and literal formula-like text to retain their meaning')
  if(!(await kody.workbookPatch(clear)).ok||(await kody.fileGet({file_id})).file.content!==clearedContent) throw new Error('Retry changed the workbook')
  const afterClear=await kody.fileGet({file_id})
  const replace={file_id,write_id:crypto.randomUUID(),base_revision_id:afterClear.file.headVersion ?? afterClear.file.revisionId,replace_text:{...patch.trim_whitespace,query:'(june)[ ]+(plan)',replacement:'$2 $1',regex:true}}
  if(!(await kody.workbookPatch(replace)).ok) throw new Error('Replacing text failed')
  const replaced=(await kody.fileGet({file_id})).file.content
  const edited=JSON.parse(replaced).sheets[0].cells
  if(edited[key(0)].input!=='plan June'||edited[key(1)].input!==cells[key(1)].input||edited[key(3)].input!==cells[key(3)].input) throw new Error('Expected regex groups, original formula, and untouched cells outside the range')
  if(!(await kody.workbookPatch(replace)).ok||(await kody.fileGet({file_id})).file.content!==replaced) throw new Error('Retry changed the workbook')
  const afterReplace=await kody.fileGet({file_id})
  const replaceAll={file_id,write_id:crypto.randomUUID(),base_revision_id:afterReplace.file.headVersion ?? afterReplace.file.revisionId,replace_text:{scope:'workbook',query:'plan June',replacement:'July plan',match_entire_cell:true}}
  if(!(await kody.workbookPatch(replaceAll)).ok) throw new Error('Replacing across the workbook failed')
  const allContent=(await kody.fileGet({file_id})).file.content
  const [first,second,third]=JSON.parse(allContent).sheets
  if(first.cells[key(0)].input!=='July plan'||Object.values(second.cells)[0].input!=='July plan'||Object.values(third.cells)[0].input!=='plan June') throw new Error('Expected both visible sheets to update and the hidden tab to keep its original value')
  if(!(await kody.workbookPatch(replaceAll)).ok||(await kody.fileGet({file_id})).file.content!==allContent) throw new Error('Retry changed the workbook')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent removes duplicate rows using calculated values and chosen columns', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const rows=Array.from({length:4},()=>crypto.randomUUID())
 const columns=Array.from({length:2},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={
  [key(0,0)]:{input:'North'},[key(0,1)]:{input:'Amount'},
  [key(1,0)]:{input:'North'},[key(1,1)]:{input:'10'},
  [key(2,0)]:{input:'=LOWER("NORTH")'},[key(2,1)]:{input:'20'},
  [key(3,0)]:{input:'South'},[key(3,1)]:{input:'=LEN(A4)'},
 }
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells}]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,remove_duplicates:{sheet_id,first_row_id:rows[0],last_row_id:rows[3],first_column_id:columns[0],last_column_id:columns[1],columns:[columns[0]],header:true}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Removing duplicates failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const cleaned=JSON.parse(updated).sheets[0].cells
  if(cleaned[key(0,1)]?.input!=='Amount'||cleaned[key(1,1)]?.input!=='10') throw new Error('Expected header and first match to survive')
  if(cleaned[key(2,0)]?.input!=='South'||cleaned[key(2,1)]?.input!=='=LEN(A3)'||cleaned[key(3,0)]?.input) throw new Error('Expected remaining row to move with its formula')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent sorts a range by multiple columns and keeps its header', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const rows=Array.from({length:5},()=>crypto.randomUUID())
 const columns=Array.from({length:2},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={
  [key(0,0)]:{input:'Team'},[key(0,1)]:{input:'Amount'},
  [key(1,0)]:{input:'B'},[key(1,1)]:{input:'100'},
  [key(2,0)]:{input:'A'},[key(2,1)]:{input:'3'},
  [key(3,0)]:{input:'A'},[key(3,1)]:{input:'=LEN(A4)+9'},
  [key(4,0)]:{input:'Outside'},[key(4,1)]:{input:'500'},
 }
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells}]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,sort_range:{sheet_id,first_row_id:rows[0],last_row_id:rows[3],first_column_id:columns[0],last_column_id:columns[1],header:true,rules:[{column:columns[0],direction:'ascending'},{column:columns[1],direction:'descending'}]}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Sorting failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const sorted=JSON.parse(updated).sheets[0].cells
  if(sorted[key(0,1)]?.input!=='Amount'||sorted[key(4,1)]?.input!=='500') throw new Error('Expected header and the row outside the range to stay in place')
  if(sorted[key(1,0)]?.input!=='A'||sorted[key(1,1)]?.input!=='=LEN(A2)+9'||sorted[key(2,1)]?.input!=='3'||sorted[key(3,0)]?.input!=='B') throw new Error('Expected alphabetical teams and descending numeric amounts within each team')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent splits quoted text without overwriting cells to its right', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const rows=Array.from({length:2},()=>crypto.randomUUID())
 const columns=Array.from({length:3},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={
  [key(0,0)]:{input:'North|"Ready, reviewed"|=1+1'},
  [key(1,0)]:{input:'South|Waiting'},
  [key(1,1)]:{input:'Existing'},
 }
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells}]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,split_text:{sheet_id,first_row_id:rows[0],last_row_id:rows[1],first_column_id:columns[0],last_column_id:columns[0],separator:'|'}}
  let rejected=false
  try { await kody.workbookPatch(patch) }
  catch(error) {
   if(!String(error).includes('Clear the occupied cells')) throw error
   rejected=true
  }
  if(!rejected||(await kody.fileGet({file_id})).file.content!==original.file.content) throw new Error('A blocked destination must reject the entire split')
  const safePatch={...patch,write_id:crypto.randomUUID(),split_text:{...patch.split_text,last_row_id:rows[0],separator:undefined}}
  if(!(await kody.workbookPatch(safePatch)).ok) throw new Error('Splitting failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const split=JSON.parse(updated).sheets[0].cells
  if(split[key(0,0)]?.input!=='North'||split[key(0,1)]?.input!=='Ready, reviewed'||split[key(0,2)]?.input!=='=1+1'||split[key(0,2)]?.format!=='text'||split[key(1,1)]?.input!=='Existing') throw new Error('Expected quoted fields and formula-like text to stay literal')
  if(!(await kody.workbookPatch(safePatch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent fills a range with relative formulas and formatting', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID()
 const rows=Array.from({length:3},()=>crypto.randomUUID())
 const columns=Array.from({length:3},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={
  [key(0,0)]:{input:'2'},[key(1,0)]:{input:'3'},[key(2,0)]:{input:'4'},
  [key(0,1)]:{input:'=A1*$A$1',bold:true},
  [key(2,1)]:{input:'Replace me'},
  [key(0,2)]:{input:'=SEQUENCE(3,1)'},
 }
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells}]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,fill_range:{sheet_id,first_row_id:rows[0],last_row_id:rows[2],first_column_id:columns[1],last_column_id:columns[1],direction:'down'}}
  let rejected=false
  try { await kody.workbookPatch({...patch,write_id:crypto.randomUUID(),fill_range:{...patch.fill_range,last_column_id:columns[2]}}) }
  catch(error) {
   if(!String(error).includes('array formula results')) throw error
   rejected=true
  }
  if(!rejected||(await kody.fileGet({file_id})).file.content!==original.file.content) throw new Error('Fill must leave spilled results intact')
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Fill failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const filled=JSON.parse(updated).sheets[0].cells
  if(filled[key(1,1)]?.input!=='=A2*$A$1'||filled[key(2,1)]?.input!=='=A3*$A$1'||!filled[key(2,1)]?.bold) throw new Error('Expected both cells to receive the formula and formatting with relative references shifted')
  if(filled[key(2,0)]?.input!=='4'||filled[key(0,2)]?.input!=='=SEQUENCE(3,1)') throw new Error('Fill changed a cell outside the range')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent adds, duplicates, and copies sheets with stable retries', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID(),target_id=crypto.randomUUID()
 const rows=Array.from({length:2},()=>crypto.randomUUID())
 const columns=Array.from({length:2},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={[key(0,0)]:{input:'=A2*2',bold:true},[key(1,0)]:{input:'10'}}
 const merges=[{id:crypto.randomUUID(),firstRow:rows[0],lastRow:rows[1],firstColumn:columns[1],lastColumn:columns[1]}]
 const source={id:sheet_id,name:'Teams',rows,columns,cells,merges}
 const neighbor={id:crypto.randomUUID(),name:'Archive',rows:[crypto.randomUUID()],columns:[crypto.randomUUID()],cells:{}}
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content:JSON.stringify({version:1,sheets:[source,neighbor],namedRanges:[{name:'Sales',sheetId:sheet_id,firstRow:rows[0],lastRow:rows[1],firstColumn:columns[0],lastColumn:columns[0]}]})})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,duplicate_sheet:{sheet_id,name:'Archive'}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Duplicate failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const [first,copy,last]=JSON.parse(updated).sheets
  if(first.id!==sheet_id||last.id!==neighbor.id||copy.name!=='Archive 2') throw new Error('Expected unique name and insertion after the source')
  if(copy.id===sheet_id||copy.rows.some((id)=>rows.includes(id))||copy.columns.some((id)=>columns.includes(id))) throw new Error('Expected independent sheet and line IDs')
  const copiedCell=copy.cells[copy.rows[0]+':'+copy.columns[0]]
  const merge=copy.merges[0]
  if(copiedCell?.input!=='=A2*2'||!copiedCell.bold||merge.id===merges[0].id||merge.firstRow!==copy.rows[0]||merge.lastRow!==copy.rows[1]||merge.firstColumn!==copy.columns[1]) throw new Error('Expected formulas, formatting, and remapped merge')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  const afterCopy=await kody.fileGet({file_id})
  const insert={file_id,write_id:crypto.randomUUID(),base_revision_id:afterCopy.file.headVersion ?? afterCopy.file.revisionId,add_sheet:{after_sheet_id:sheet_id}}
  if(!(await kody.workbookPatch(insert)).ok) throw new Error('Adding a blank sheet failed')
  const added=(await kody.fileGet({file_id})).file.content
  const tabs=JSON.parse(added).sheets
  const blank=tabs[1]
  if(tabs.length!==4||tabs[0].id!==sheet_id||tabs[2].id!==copy.id||blank.name!=='Sheet 4'||blank.rows.length!==24||blank.columns.length!==12||Object.keys(blank.cells).length) throw new Error('Expected the default blank grid after the selected tab')
  if(!(await kody.workbookPatch(insert)).ok||(await kody.fileGet({file_id})).file.content!==added) throw new Error('Retry added a second blank sheet')
  const destination={...neighbor,name:'Teams'}
  await kody.fileCreate({file_id:target_id,write_id:crypto.randomUUID(),name:'Target',media_type:'application/vnd.kody.workbook+json',content:JSON.stringify({version:1,sheets:[destination]})})
  const base=(await kody.fileGet({file_id:target_id})).file
  const cross={file_id:target_id,write_id:crypto.randomUUID(),base_revision_id:base.headVersion??base.revisionId,copy_sheet_from:{file_id,revision_id:original.file.revisionId,sheet_id}}
  if(!(await kody.workbookPatch(cross)).ok) throw new Error('Copy across workbooks failed')
  const target=(await kody.fileGet({file_id:target_id})).file.content
  const decoded=JSON.parse(target), imported=decoded.sheets[1], range=decoded.namedRanges[0]
  if(decoded.sheets.length!==2||decoded.sheets[0].id!==destination.id||imported.name!=='Teams 2'||imported.id===sheet_id) throw new Error('Copy replaced the destination tab or reused source IDs')
  if(imported.cells[imported.rows[0]+':'+imported.columns[0]].input!=='=A2*2'||range.sheetId!==imported.id||range.firstRow!==imported.rows[0]) throw new Error('Copy lost the formula or named range')
  if(!(await kody.workbookPatch(cross)).ok||(await kody.fileGet({file_id:target_id})).file.content!==target) throw new Error('Cross-workbook retry changed the destination')
  return true
 } finally {
  await kody.fileDelete({file_id}).catch(()=>{})
  await kody.fileDelete({file_id:target_id}).catch(()=>{})
 }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent snapshots and drills into a saved pivot using calculated values', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const file_id=crypto.randomUUID(),sheet_id=crypto.randomUUID(),pivot_id=crypto.randomUUID()
 const rows=Array.from({length:4},()=>crypto.randomUUID())
 const columns=Array.from({length:3},()=>crypto.randomUUID())
 const key=(row,column)=>rows[row]+':'+columns[column]
 const cells={
  [key(0,0)]:{input:'Team'},[key(0,1)]:{input:'Amount'},
  [key(1,0)]:{input:'North'},[key(1,1)]:{input:'=SUM(2,3)'},
  [key(2,0)]:{input:'South'},[key(2,1)]:{input:'5'},
  [key(3,0)]:{input:'Outside'},[key(3,1)]:{input:'500'},
  [key(0,2)]:{input:'Quarter'},[key(1,2)]:{input:'Q1'},[key(2,2)]:{input:'Q2'},[key(3,2)]:{input:'Q1'},
 }
 const pivot={id:pivot_id,firstRow:rows[0],lastRow:rows[3],firstColumn:columns[0],lastColumn:columns[2],groupColumn:columns[0],valueColumn:columns[1],operation:'sum',showAs:'grand',filters:[{column:columns[0],values:['North','South']}]}
 const content=JSON.stringify({version:1,sheets:[{id:sheet_id,name:'Teams',rows,columns,cells,pivots:[pivot]}]})
 await kody.fileCreate({file_id,write_id:crypto.randomUUID(),name:'Teams',media_type:'application/vnd.kody.workbook+json',content})
 try {
  const original=await kody.fileGet({file_id})
  const patch={file_id,write_id:crypto.randomUUID(),base_revision_id:original.file.headVersion ?? original.file.revisionId,pivot_snapshot:{sheet_id,pivot_id,name:'Quarterly totals'}}
  if(!(await kody.workbookPatch(patch)).ok) throw new Error('Creating a pivot snapshot failed')
  const updated=(await kody.fileGet({file_id})).file.content
  const [source,snapshot]=JSON.parse(updated).sheets
  const cell=(r,c)=>snapshot.cells[snapshot.rows[r]+':'+snapshot.columns[c]]
  if(snapshot.name!=='Quarterly totals'||snapshot.rows.length!==4||cell(3,0).input!=='Grand total') throw new Error('Expected the filtered results and total row')
  if(cell(1,0).input!=='North'||cell(1,1).input!=='0.5'||cell(1,1).format!=='percent'||cell(3,1).input!=='1') throw new Error('Expected formula result and numeric percentages')
  if(source.cells[key(1,1)].input!=='=SUM(2,3)') throw new Error('The source formula changed')
  if(!(await kody.workbookPatch(patch)).ok||(await kody.fileGet({file_id})).file.content!==updated) throw new Error('Retry changed the workbook')
  const afterSnapshot=await kody.fileGet({file_id})
  const drill={file_id,write_id:crypto.randomUUID(),base_revision_id:afterSnapshot.file.headVersion ?? afterSnapshot.file.revisionId,pivot:{sheet_id,pivot_id,pivot:{...pivot,columnGroupColumns:[columns[2]]}},pivot_details:{sheet_id,pivot_id,row_labels:['North'],column_labels:['Q1']}}
  if(!(await kody.workbookPatch(drill)).ok) throw new Error('Pivot drill-down failed')
  const drilled=(await kody.fileGet({file_id})).file.content
  const details=JSON.parse(drilled).sheets[2]
  const detail=(r,c)=>details.cells[details.rows[r]+':'+details.columns[c]]
  if(details.name!=='Pivot details'||details.rows.length!==2||detail(0,2).input!=='Quarter'||detail(1,0).input!=='North'||detail(1,1).input!=='5'||detail(1,2).input!=='Q1') throw new Error('Expected only the original source row for North and Q1, with its calculated amount')
  if(!(await kody.workbookPatch(drill)).ok||(await kody.fileGet({file_id})).file.content!==drilled) throw new Error('Retry changed the drill-down tab')
  return true
 } finally { await kody.fileDelete({file_id}) }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
})

test('an agent can suggest, accept, and retry a Page edit', async () => {
	const server = await getSharedMcpE2eServer()
	const user = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const result = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default async function main() {
 const id=crypto.randomUUID(), blockId=crypto.randomUUID(), threadId=crypto.randomUUID()
 const content=JSON.stringify({version:1,blocks:[{id:crypto.randomUUID(),kind:'paragraph',text:'Earlier notes'},{id:blockId,kind:'paragraph',text:'Ship Friday'}]})
 await kody.fileCreate({file_id:id,write_id:crypto.randomUUID(),name:'Schedule',media_type:'application/vnd.kody.page+json',content})
 try {
  const previous=await kody.fileCollaborationGet({file_id:id})
  const proposed=await kody.fileComment({file_id:id,command:{kind:'suggest',threadId,commentId:crypto.randomUUID(),operationId:crypto.randomUUID(),target:{blockId,from:5,to:11,revisionId:previous.revisionId},replacement:'Monday'}})
  const pending=proposed.threads.find(thread=>thread.id===threadId)
  if(pending.suggestion.status!=='pending' || pending.anchor.quote!=='Friday') throw Error('Could not create the proposal')
  const edited=await kody.pagePatch({file_id:id,write_id:crypto.randomUUID(),base_revision_id:previous.revisionId,operations:[{kind:'replace',block:{id:blockId,kind:'paragraph',text:'Please Ship Friday'}},{kind:'move',block_id:blockId,after_id:null}]})
  if(!edited.ok) throw Error('Could not edit the page')
  const command={kind:'decide-suggestion',threadId,operationId:crypto.randomUUID(),expectedVersion:pending.version,accept:true}
  const accepted=await kody.fileComment({file_id:id,command})
  const saved=await kody.fileGet({file_id:id})
  const retry=await kody.fileComment({file_id:id,command})
  const replay=await kody.fileGet({file_id:id})
  return {status:accepted.threads.find(thread=>thread.id===threadId).suggestion.status,text:JSON.parse(saved.file.content).blocks[0].text,replayed:retry.replayed,sameRevision:saved.file.revisionId===replay.file.revisionId}
 } finally {
  await kody.fileDelete({file_id:id})
 }
}`,
		},
	})
	expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
	expect(JSON.stringify(result)).toContain('Please Ship Monday')
	expect(JSON.stringify(result)).toContain('accepted')
	expect(result.structuredContent).toMatchObject({
		result: {
			status: 'accepted',
			text: 'Please Ship Monday',
			replayed: true,
			sameRevision: true,
		},
	})
})

test('file previews revalidate with their ETag while every request is authorized', async () => {
	const server = await getSharedMcpE2eServer(),
		user = createUniqueTestUser(),
		outsider = createUniqueTestUser()
	await using connection = await createMcpClient(server.origin, user, {
		ensureUser: async (user) => {
			await server.ensureUser(user)
			await server.seedFileWorkspace(user.email)
		},
		markEmailVerified: server.markEmailVerified,
		clearAuthRateLimits: server.clearAuthRateLimits,
	})
	const fileId = crypto.randomUUID()
	const created = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import {kody} from 'kody:runtime'
export default (input) => kody.fileCreate(input)`,
			params: {
				file_id: fileId,
				write_id: crypto.randomUUID(),
				name: 'preview.json',
				media_type: 'application/json',
				content: '{"ready":true}',
			},
		},
	})
	expect(created.isError, JSON.stringify(created.content)).not.toBe(true)
	await server.ensureUser(outsider)
	const cookie = await loginToApp(server.origin, user)
	const outsiderCookie = await loginToApp(server.origin, outsider)
	const read = (headers: Record<string, string>) =>
		fetch(new URL(`/file-assets/${user.username}/${fileId}`, server.origin), {
			headers,
			redirect: 'manual',
		})

	const ok = await read({ Cookie: cookie })
	expect(ok.status).toBe(200)
	expect(ok.headers.get('Cache-Control')).toBe('private, no-cache')
	expect(await ok.text()).toBe('{"ready":true}')
	const etag = ok.headers.get('ETag') ?? ''
	expect(etag).not.toBe('')

	const unchanged = await read({ Cookie: cookie, 'If-None-Match': etag })
	expect(unchanged.status).toBe(304)
	expect(unchanged.headers.get('Cache-Control')).toBe('private, no-cache')
	expect(await unchanged.text()).toBe('')

	const part = await read({
		Cookie: cookie,
		Range: 'bytes=0-3',
		'If-Range': etag,
	})
	expect(part.status).toBe(206)
	expect(part.headers.get('Cache-Control')).toBe('private, no-cache')
	expect(await part.text()).toBe('{"re')
	const changed = await read({
		Cookie: cookie,
		Range: 'bytes=0-3',
		'If-Range': '"older"',
	})
	expect(changed.status).toBe(200)
	expect(await changed.text()).toBe('{"ready":true}')

	for (const deniedCookie of ['', outsiderCookie]) {
		const denied = await read({ Cookie: deniedCookie, 'If-None-Match': etag })
		expect(denied.status).toBe(404)
		expect(denied.headers.get('Cache-Control')).toBe('private, no-store')
		expect(denied.headers.get('ETag')).toBeNull()
		await denied.body?.cancel()
	}
})
