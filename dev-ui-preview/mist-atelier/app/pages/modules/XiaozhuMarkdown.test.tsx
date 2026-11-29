// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot} from 'react-dom/client';import {expect,it,vi} from 'vitest';
import {XiaozhuMarkdown,XiaozhuTaskMarkdown} from './XiaozhuMarkdown';
import type {AgentTaskView} from '../../../../../server/src/shared/mistAgentTasks';
it('opens an explicit source link at the exact version and leaves foreign protocols inert',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host),open=vi.fn();document.body.append(host);
 try{await act(async()=>root.render(<XiaozhuMarkdown text={'[来源版本](bambook://open?view=development/detail&id=dev&versionId=old)\n[不可信](bambook://other?view=crm&id=private)\n[脚本](javascript:alert)\n![附件图片](https://example.invalid/track)'} index={[]} onOpen={open}/>));const buttons=host.querySelectorAll('button');expect(buttons).toHaveLength(1);await act(async()=>buttons[0].click());expect(open).toHaveBeenCalledWith('development/detail','dev',{versionId:'old'});expect(host.querySelectorAll('a')).toHaveLength(0);expect(host.querySelectorAll('img')).toHaveLength(0);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('keeps text and reference links supplied as local record indexes inert',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),open=vi.fn();document.body.append(host);
 const index=[{text:'SO-1001',view:'orders/detail',id:'first-order'},{text:'SO-2002',view:'orders/detail',id:'second-order'}];
 const text=[
  '[空索引](bambook://r/) [数字索引](bambook://r/1) [伪造标记](bambook://report-record)',
  '[伪造引用][local-ref]，已核对 **SO-2002**。 `SO-1001` 是代码。',
  '[local-ref]: bambook://r/1',
 ].join('\n\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open}/>));
  expect([...host.querySelectorAll('button')].map(button=>button.textContent)).toEqual(['SO-2002']);
  expect(host.textContent).toContain('空索引 数字索引 伪造标记');
  expect(host.querySelector('code')?.textContent).toBe('SO-1001');
  await act(async()=>host.querySelector('button')?.click());
  expect(open).toHaveBeenCalledExactlyOnceWith('orders/detail','second-order');
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('only opens exact verified task destinations and does not guess from duplicate labels',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),open=vi.fn();document.body.append(host);
 const task={
  result:'重名款式，SO-ONLY-IN-WORKSPACE，LINE-5。\n\n[版次](bambook://open?view=development/detail&id=dev&versionId=old) [另一版](bambook://open?view=development/detail&id=dev&versionId=new) [无证据原单](bambook://open?view=orders/detail&id=unread) [上级订单](bambook://open?view=orders/detail&id=parent)',
  trail:[
    {kind:'read',completed:true,ref:{type:'dev_version',id:'dev',label:'重名款式',view:'development/detail',versionId:'old'}},
    {kind:'read',completed:true,ref:{type:'development',id:'other',label:'重名款式',view:'development/detail'}},
    {kind:'read',completed:true,ref:{type:'order_line',id:'parent',label:'LINE-5',view:'orders/detail',orderLineId:'line-5'}},
    {kind:'read',completed:false,ref:{type:'order',id:'unread',label:'SO-ONLY-IN-WORKSPACE',view:'orders/detail'}},
    {kind:'read',completed:true,failed:true,ref:{type:'dev_version',id:'dev',label:'失败版次',view:'development/detail',versionId:'new'}},
  ],
 } as AgentTaskView;
 try{
  await act(async()=>root.render(<XiaozhuTaskMarkdown task={task} onOpen={open}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(button=>button.textContent)).toEqual(['LINE-5','版次']);
  expect(host.textContent).toContain('SO-ONLY-IN-WORKSPACE');
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(open.mock.calls).toEqual([
   ['orders/detail','parent',{orderLineId:'line-5'}],['development/detail','dev',{versionId:'old'}],
  ]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('opens exact report filenames from this task and leaves ambiguous, embedded and supplied links untouched', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'), root = createRoot(host), open = vi.fn(), preview = vi.fn();
  document.body.append(host);
  const attachments = [
    { id: 'pdf', name: 'mixed-scan-qc.pdf', mimeType: 'application/pdf', size: 1200 },
    { id: 'sheet', name: 'SO-1001.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 800 },
    { id: 'image', name: 'sample-tag.png', mimeType: 'image/png', size: 400 },
    { id: 'first-duplicate', name: '重复报价.xlsx', mimeType: 'application/octet-stream', size: 300 },
    { id: 'second-duplicate', name: '重复报价.xlsx', mimeType: 'application/octet-stream', size: 500 },
    { id: 'word', name: '交期.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 500 },
  ];
  const text = [
    '订单 SO-1001，查看 mixed-scan-qc.pdf、**SO-1001.xlsx** 和 sample-tag.png.',
    '重复报价.xlsx、example-mixed-scan-qc.pdf、dir/mixed-scan-qc.pdf、sample-tag.png.bak、未授权.pdf',
    '`mixed-scan-qc.pdf` [sample-tag.png](https://example.invalid/source) [伪造原件](bambook://task-attachment)',
    '`sample-tag.png` 原图：标签号。示例 `sample-tag.png`',
    '`交期.docx` 原文：建议交期。文件名示例 `交期.docx`。',
    '```\nSO-1001.xlsx\n```',
  ].join('\n\n');
  const index = [{ text: 'SO-1001', view: 'orders/detail', id: 'order-1' }];
  try {
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} attachments={attachments} onOpenAttachment={preview} />));
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual(['SO-1001', 'mixed-scan-qc.pdf', 'SO-1001.xlsx', 'sample-tag.png','sample-tag.png','交期.docx']);
    await act(async () => buttons.forEach(button => button.click()));
    expect(open).toHaveBeenCalledExactlyOnceWith('orders/detail', 'order-1');
    expect(preview.mock.calls).toEqual([...attachments.slice(0,3),attachments[2],attachments[5]].map(file => [file]));
    expect([...host.querySelectorAll('code')].map(code => code.textContent?.trim()))
      .toEqual(['mixed-scan-qc.pdf','sample-tag.png','sample-tag.png','交期.docx','交期.docx','SO-1001.xlsx']);
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.invalid/source');
    const pdf = buttons[1];
    pdf.focus();
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} attachments={attachments} onOpenAttachment={file => preview(file)} />));
    expect(host.querySelectorAll('button')[1]).toBe(pdf);
    expect(document.activeElement).toBe(pdf);
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} onOpenAttachment={preview} />));
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'mixed-scan-qc.pdf')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('opens numbered references for both same-name originals without guessing for the bare name',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 const first={id:'quote-a',name:'报价单.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'quote-b',size:200};
 const text='报价单.pdf。两份来源分别为 **报价单.pdf（1）** 和 `报价单.pdf（2）`。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(button=>button.textContent)).toEqual(['报价单.pdf（1）','报价单.pdf（2）']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first],[second]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('opens an explicitly cited checked PDF page and keeps ambiguous or unchecked references at file level',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 const first={id:'a',name:'quote.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'b',size:200};
 const sheet={id:'c',name:'报价.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const text=[
  '**quote.pdf（1）** 第 23 页；`quote.pdf（2）` page 21。',
  'quote.pdf（1）第 21 至 23 页、quote.pdf（1）第 90 页。',
  'quote.pdf（1）第 21 页、quote.pdf（1）第 22 页。',
  '报价.xlsx 第 21 页；quote.pdf 第 23 页。',
  'quote.pdf（1）：共 23 页；末页（第 23 页）载有标识。',
 ].join('\n\n');
 const attachmentReads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:'a',taskAttachmentPageRange:{from:21,to:23},taskAttachmentObservedPages:[22,23]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:'b',taskAttachmentPageRange:{from:21,to:21}},
 ];
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second,sheet]} attachmentReads={attachmentReads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(x=>x.textContent)).toEqual(['quote.pdf（1）','quote.pdf（2）','quote.pdf（1）','quote.pdf（1）','quote.pdf（1）','quote.pdf（1）','报价.xlsx','quote.pdf（1）']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,23],[second,21],[first],[first],[first],[first,22],[sheet],[first,23]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('keeps the observed page link when a page result also explains its missing text layer',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:'scan',taskAttachmentObservedPages:[3]}];
 const text='### scan.pdf\n第 3 页图像显示编号 SCAN-QC-7158。该页没有可提取的文字层，上述内容来自图像。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const link=host.querySelector('button[title="第 3 页"]') as HTMLButtonElement;
  expect(link).not.toBeNull();
  await act(async()=>link.click());
  expect(preview).toHaveBeenCalledWith(file,3);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it.each(['','（依据您提供的原件进行核对）'])('keeps page and worksheet row citations below an attachment name in the same paragraph (%s)',async annotation=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const pdf={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:100};
 const sheet={id:'quote',name:'sparse.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[
  {at:'',kind:'read' as const,label:'PDF',taskAttachmentId:pdf.id,taskAttachmentObservedPages:[3]},
  {at:'',kind:'read' as const,label:'Excel',taskAttachmentId:sheet.id,taskAttachmentObservedSheets:['报价'],taskAttachmentObservedSheetRows:[{sheet:'报价',row:47}]},
 ];
 const text=`scan.pdf${annotation}\n第 3 页：编号 SCAN-QC-7158。\n\nsparse.xlsx${annotation}\n工作表：报价 第 47 行：原币 EUR。\n\nscan.pdf（与 other.pdf 一起核对）\n第 3 页：不可归属。`;
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[pdf,sheet]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const page=host.querySelectorAll<HTMLButtonElement>('button[title="第 3 页"]');
  expect(page).toHaveLength(1);
  const row=host.querySelector<HTMLButtonElement>('button[title="工作表 报价 第 47 行"]')!;
  expect(row).toBeTruthy();
  await act(async()=>{page[0].click();row.click();});
  expect(preview.mock.calls).toEqual([[pdf,3],[sheet,{sheet:'报价',row:47}]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it.each(['两页均无 PDF 可提取文字','这两页没有可提取的文字层'])('links observed PDF pages after the scan explanation %s',async explanation=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:'scan',taskAttachmentObservedPages:[3,5]}];
 const text='### scan.pdf\n\n'+explanation+'，以下内容仅依据本人指定的页面图像目视核对。\n\n- 第 3 页：编号 7158。\n- 第 4 页：未读。\n- 第 5 页：编号 9251。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const pages=[...host.querySelectorAll('button[title]')];
  expect(pages.map(button=>button.getAttribute('title'))).toEqual(['第 3 页','第 5 页']);
  await act(async()=>pages.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,3],[file,5]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('keeps separate page paragraphs under the same PDF heading until the first unrelated block',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:100};
 const reads=[{at:'',kind:'read' as const,label:'PDF',taskAttachmentId:file.id,taskAttachmentObservedPages:[3,5]}];
 const text=['### scan.pdf','第 3 页：编号 SCAN-QC-7158。','第 4 页：未读取。','**第 5 页**：编号 SCAN-QC-9251。',
  '另有其他单据待核对。','第 5 页：来源不明。'].join('\n\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['第 3 页','第 5 页']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,3],[file,5]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('follows inline PDF references across emphasis and code while keeping ranges, other lines, and ambiguous files unbound',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const first={id:'first',name:'inspection.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'second',name:'shipment.pdf'};
 const others=[{...first,id:'duplicate-a',name:'duplicate.pdf'},{...first,id:'duplicate-b',name:'duplicate.pdf'}];
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:first.id,taskAttachmentObservedPages:[3,5]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:second.id,taskAttachmentObservedPages:[5]},
 ];
 const text=[
  '**inspection.pdf** 的 **第 3 页**；`shipment.pdf` 的第 5 页；inspection.pdf的第3页。',
  '`inspection.pdf` 的 **第 3 页** 至 **第 5 页**；`shipment.pdf` 的第 3 页；`duplicate.pdf` 的第 3 页。',
  '**inspection.pdf**\n的第 3 页用于对照。',
 ].join('\n\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second,...others]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const links=[...host.querySelectorAll<HTMLButtonElement>('button.mist-xz-ref')];
  expect(links.map(button=>button.title)).toEqual(['第 3 页','第 5 页','第 3 页','']);
  expect(links[1].querySelector('code')?.textContent).toBe('shipment.pdf');
  await act(async()=>links.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,3],[second,5],[first,3],[first]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('stops inheriting a PDF heading when a report list mentions another original',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const first={id:'first',name:'inspection.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'second',name:'shipment.pdf'};
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:first.id,taskAttachmentObservedPages:[3,4]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:second.id,taskAttachmentObservedPages:[4]},
 ];
 const text='### inspection.pdf\n\n- 第 3 页：核对数量。\n- 另外核对 shipment.pdf。\n- 第 4 页：出运号。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const anchors=[...host.querySelectorAll('li button[title]')];
  expect(anchors.map(button=>button.title)).toEqual(['第 3 页']);
  await act(async()=>anchors[0].click());
  expect(preview.mock.calls).toEqual([[first,3]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('links exact observed PDF pages in report tables without trusting unknown files, unobserved pages, or ranges',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const first={id:'first',name:'inspection.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'second',name:'shipment.pdf'};
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:first.id,taskAttachmentObservedPages:[3]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:second.id,taskAttachmentObservedPages:[5]},
 ];
 const text=[
  '### inspection.pdf\n\n| 页码 | 核对结果 |\n| --- | --- |\n| **3** | 已核对 |\n| 5 | 未核对 |\n| 3–5 | 范围 |',
  '### 来源对照\n\n| 原件 | 原页码 | 事实 |\n| --- | --- | --- |\n| shipment.pdf | 第 5 页 | 记录 |\n| inspection.pdf | 第 5 页 | 未核对 |\n| unknown.pdf | 第 3 页 | 其他 |',
 ].join('\n\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const anchors=[...host.querySelectorAll('td button[title]')];
  expect(anchors.map(button=>button.title)).toEqual(['第 3 页','第 5 页']);
  await act(async()=>anchors.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,3],[second,5]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('binds spreadsheet table row citations to the exact file, worksheet, and observed row',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const first={id:'one',name:'first.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const second={...first,id:'two',name:'second.xlsx'};
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:first.id,taskAttachmentObservedSheetRows:[{sheet:'报价',row:23}]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:second.id,taskAttachmentObservedSheetRows:[{sheet:'报价',row:47}]},
 ];
 const text=[
  '### first.xlsx\n\n| 工作表 | 行号 | 金额 |\n| --- | --- | --- |\n| 报价 | 23 | USD 1800 |\n| 报价 | 47 | 未核对 |',
  '### 报价对比\n\n| 原件 | 工作表 | 原表行号 |\n| --- | --- | --- |\n| second.xlsx | 报价 | 第 47 行 |\n| first.xlsx | 报价 | 99 |\n| unknown.xlsx | 报价 | 23 |',
 ].join('\n\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const anchors=[...host.querySelectorAll('td button[title]')];
  expect(anchors.map(button=>button.getAttribute('title'))).toEqual(['工作表 报价 第 23 行','工作表 报价 第 47 行']);
  await act(async()=>anchors.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,{sheet:'报价',row:23}],[second,{sheet:'报价',row:47}]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('links a verified worksheet row below a workbook heading later in a mixed report paragraph',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const pdf={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:100};
 const workbook={id:'quote',name:'quote.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:pdf.id,taskAttachmentObservedPages:[3]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:workbook.id,
   taskAttachmentObservedSheets:['报价'],taskAttachmentObservedSheetRows:[{sheet:'报价',row:47}]},
 ];
 const text=[
  'scan.pdf 第 3 页（按所附图片目视核对）：SCAN CODE SCAN-QC-7158。',
  'quote.xlsx（工作表：报价）',
  '工作表：报价 第 47 行：ROW-47-KEEP，EUR，19.8。第 46 行未返回可核对正文，无法确认。',
  '工作表：报价 第 46 行：无可核对正文。',
  '另见 contract.xlsx。',
  '工作表：报价 第 47 行：以上一行提及的文件为准。',
 ].join('\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[pdf,workbook]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['第 3 页','工作表 报价','工作表 报价 第 47 行','工作表 报价']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[pdf,3],[workbook,'报价'],[workbook,{sheet:'报价',row:47}],[workbook,'报价']]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('links observed rows below a separate annotated workbook heading',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'quote',name:'sparse.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:file.id,taskAttachmentObservedSheets:['报价'],
  taskAttachmentObservedSheetRows:[{sheet:'报价',row:23},{sheet:'报价',row:47}]}];
 const text='**sparse.xlsx（工作表：报价）**\n- 工作表：报价 第 23 行：1800 USD\n- 工作表：报价 第 47 行：2500 EUR\n- 工作表：报价 第 36 行未核对。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['工作表 报价','工作表 报价 第 23 行','工作表 报价 第 47 行','工作表 报价']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,'报价'],[file,{sheet:'报价',row:23}],[file,{sheet:'报价',row:47}],[file,'报价']]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('links a verified row immediately after the worksheet closing parenthesis',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'quote',name:'quote.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:file.id,
  taskAttachmentObservedSheets:['报价'],taskAttachmentObservedSheetRows:[{sheet:'报价',row:47}]}];
 const text='quote.xlsx（工作表：报价）第 47 行有报价。quote.xlsx（工作表：报价）第 36 行未核对。quote.xlsx（工作表：报价）第 47 行、第 48 行存在差异。'
  +'\n\n`quote.xlsx`（工作表：报价）第 47 行。\n`quote.xlsx`（工作表：报价）第 36 行未核对。\n`quote.xlsx`（工作表：未知）第 47 行。';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['工作表 报价 第 47 行','工作表 报价','工作表 报价','工作表 报价 第 47 行','工作表 报价']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,{sheet:'报价',row:47}],[file,'报价'],[file,'报价'],[file,{sheet:'报价',row:47}],[file,'报价']]);
  expect(host.querySelectorAll('code:not(button code)')).toHaveLength(1);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('links the observed row when a report bullet repeats its annotated worksheet after a colon',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'quote',name:'sparse.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const other={...file,id:'other',name:'other.xlsx'};
 const reads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:file.id,taskAttachmentObservedSheets:['报价','备注'],
   taskAttachmentObservedSheetRows:[{sheet:'报价',row:47},{sheet:'备注',row:47}]},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:other.id,taskAttachmentObservedSheets:['报价'],
   taskAttachmentObservedSheetRows:[{sheet:'报价',row:46}]},
 ];
 const text=[
  '- **sparse.xlsx（工作表：报价）**：工作表：报价 第 47 行 依次为 ROW-47-KEEP、2500、EUR，来源为该行原表内容。',
  '- **sparse.xlsx（工作表：报价）**：工作表：报价 第 46 行未核对。',
  '- **sparse.xlsx（工作表：报价）**：工作表：备注 第 47 行内容另述。',
  '- **sparse.xlsx（工作表：报价）**：工作表：报价 第 47 行、第 48 行待比较。',
 ].join('\n');
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file,other]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['工作表 报价 第 47 行','工作表 报价','工作表 报价','工作表 报价']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,{sheet:'报价',row:47}],[file,'报价'],[file,'报价'],[file,'报价']]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it.each(['报价 第 47 行','报价第47行'])('keeps a worksheet-level link when the repeated name is actually %s',async longer=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'quote',name:'sparse.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:file.id,
  taskAttachmentObservedSheets:['报价',longer],taskAttachmentObservedSheetRows:[{sheet:'报价',row:47}]}];
 const text=`- **sparse.xlsx（工作表：报价）**：工作表：${longer}，可核对数据见原表。`;
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(button=>button.title)).toEqual(['工作表 报价']);
  await act(async()=>buttons[0].click());
  expect(preview).toHaveBeenCalledExactlyOnceWith(file,'报价');
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('opens exact observed worksheet rows and keeps other rows at worksheet level',async()=>{
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const file={id:'workbook',name:'quote.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const reads=[{at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:file.id,
  taskAttachmentObservedSheets:['报价'],taskAttachmentObservedSheetRows:[{sheet:'报价',row:23}]}];
 const text='### quote.xlsx\n\n- 工作表：报价 第 23 行：原币金额。\n- 工作表：报价 第 99 行：未核对。\n\nquote.xlsx（工作表：报价 第 23 行）';
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[file]} attachmentReads={reads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button[title]')];
  expect(buttons.map(button=>button.getAttribute('title'))).toEqual(['工作表 报价 第 23 行','工作表 报价','工作表 报价 第 23 行']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[file,{sheet:'报价',row:23}],[file,'报价'],[file,{sheet:'报价',row:23}]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('opens exact observed worksheet names and keeps unread or other-file tabs at workbook level',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 const first={id:'first',name:'报价.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:100};
 const second={...first,id:'second'};
 const text=[
  '**报价.xlsx（1）**（工作表：核对结果）',
  '报价.xlsx（1）(worksheet Details)',
  '报价.xlsx（1）（工作表：只在名称列表里）',
  '报价.xlsx（2）（工作表：核对结果）',
 ].join('\n\n');
 const attachmentReads=[
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:first.id,taskAttachmentObservedSheets:['核对结果','Details']},
  {at:'',kind:'read' as const,label:'读取附件',taskAttachmentId:second.id,taskAttachmentObservedSheets:['只在名称列表里']},
 ];
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={attachmentReads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons).toHaveLength(4);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,'核对结果'],[first,'Details'],[first],[second]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});


it('links evidenced pages inside an unambiguous PDF section without guessing for the section heading',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();document.body.append(host);
 const first={id:'first',name:'quote.pdf',mimeType:'application/pdf',size:100};
 const second={...first,id:'second'};
 const text=[
  '**quote.pdf（1）**',
  '- 第 23 页有交期。\n- **第 22 页**无法核对。\n- 第 22 页至第 23 页不是单页。\n- 第 21 页未核实。\n- 第 23 页见 [另一原件](https://example.invalid/other.pdf)。',
  '### quote.pdf（2）',
  '第 21 页有日期。',
  '### 其他资料',
  '- 第 23 页与上一个原件无关。',
  '**quote.pdf**',
  '- 第 23 页无法区分原件。',
 ].join('\n\n');
 const attachmentReads=[
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'first',taskAttachmentObservedPages:[22,23],taskAttachmentPageRange:{from:20,to:23}},
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'second',taskAttachmentObservedPages:[21]},
 ];
 try{
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={attachmentReads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(button=>button.textContent)).toEqual(['quote.pdf（1）','第 23 页','第 22 页','quote.pdf（2）','第 21 页']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first],[first,23],[first,22],[second],[second,21]]);
 }finally{await act(async()=>root.unmount());host.remove();}
});


it('opens an observed worksheet from separate report details without choosing an ambiguous or unread sheet', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();
 document.body.append(host);
 const first={id:'a',name:'报价.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:120};
 const second={...first,id:'b'};
 const text=[
  '### 报价.xlsx（1）',
  '- 工作表：核对结果：报价正确。\n- 工作表：**核对结果 2026**\n- 工作表：核对结果、趋势。\n- 工作表：**核对结果**、趋势。\n- 工作表：内部底表。\n- 工作表：趋势见另一份.xlsx。',
  '**报价.xlsx（2）**',
  'worksheet: Details',
  '**报价.xlsx**',
  '工作表：核对结果。',
 ].join('\n\n');
 const attachmentReads=[
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'a',taskAttachmentObservedSheets:['核对结果','核对结果 2026','趋势']},
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'b',taskAttachmentObservedSheets:['Details','内部底表']},
 ];
 try {
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,second]} attachmentReads={attachmentReads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(button=>button.textContent)).toEqual(['报价.xlsx（1）','工作表：核对结果','核对结果 2026','报价.xlsx（2）','worksheet: Details']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first],[first,'核对结果'],[first,'核对结果 2026'],[second],[second,'Details']]);
 } finally {
  await act(async()=>root.unmount());
  host.remove();
 }
});


it('opens independent verified references on later lines inside the same report paragraph', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();
 document.body.append(host);
 const pdf={id:'pdf',name:'long.pdf',mimeType:'application/pdf',size:200};
 const sheet={id:'xlsx',name:'报价.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:400};
 const text=[
  '### long.pdf',
  '第 26 页：核对末页。\n**第 3 页**：无可提取文字。  \n第 26 页及第 3 页一起概括。\n第 26 页及\n第 3 页作为一组。\n第 10 页仍未核对。\n**第 12 页：第一条。\n第 13 页：第二条。**',
  '### 报价.xlsx',
  '工作表：报价草案：原币 USD。\n工作表：**确认报价**：原币 EUR。\n工作表：**报价草案**、确认报价。\n工作表：内部底表。\n见 [另一原件](https://example.invalid/other.xlsx)。\n工作表：报价草案：归属已不明确。',
 ].join('\n\n');
 const attachmentReads=[
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:pdf.id,taskAttachmentObservedPages:[3,12,13,26]},
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:sheet.id,taskAttachmentObservedSheets:['报价草案','确认报价']},
 ];
 try {
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[pdf,sheet]} attachmentReads={attachmentReads} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll('button')];
  expect(buttons.map(button=>button.textContent)).toEqual(['long.pdf','第 26 页','第 3 页','第 12 页','第 13 页','报价.xlsx','工作表：报价草案','确认报价']);
  expect(host.querySelector('br')).not.toBeNull();
  expect(host.querySelector('strong > button')?.textContent).toBe('第 3 页');
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[pdf],[pdf,26],[pdf,3],[pdf,12],[pdf,13],[sheet],[sheet,'报价草案'],[sheet,'确认报价']]);
 } finally {
  await act(async()=>root.unmount());host.remove();
 }
});


it('links verified pages under a PDF reading sentence without crossing the declared source range', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host),preview=vi.fn();
 document.body.append(host);
 const first={id:'a',name:'long.pdf',mimeType:'application/pdf',size:200};
 const other={...first,id:'b',name:'other.pdf'};
 const text=[
  '已按指定范围只读取 **long.pdf** 第 11 至 15 页；第 1 至 10 页均未读。',
  '- 第 11 页原文。\n- 第 15 页内容。\n- 第 12 页尚无证据。\n- 第 3 页不在本段。\n- 第 11–15 页列表不选单页。',
  '未读取 long.pdf 第 11 至 15 页。',
  '- 第 11 页不能核对。',
  '已读取 long.pdf 第 11 至 15 页，与 other.pdf 比较。',
  '- 第 15 页归属不明确。',
  '已读取 long.pdf 第 11 至 15 页。',
  '- 第 15 页请参见 other.pdf。\n- 第 11 页归属不明确。',
  'I read other.pdf pages 12–14.',
  '- Page 12 has the evidence.',
 ].join('\n\n');
 const evidence=[
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'a',taskAttachmentObservedPages:[3,11,15]},
  {at:'',kind:'read' as const,label:'已读',taskAttachmentId:'b',taskAttachmentObservedPages:[12]},
 ];
 try {
  await act(async()=>root.render(<XiaozhuMarkdown text={text} index={[]} onOpen={vi.fn()} attachments={[first,other]} attachmentReads={evidence} onOpenAttachment={preview}/>));
  const buttons=[...host.querySelectorAll<HTMLButtonElement>('button[title]')];
  expect(buttons.map(v=>v.title)).toEqual(['第 11 页','第 15 页','第 12 页']);
  await act(async()=>buttons.forEach(button=>button.click()));
  expect(preview.mock.calls).toEqual([[first,11],[first,15],[other,12]]);
 } finally {
  await act(async()=>root.unmount());host.remove();
 }
});
