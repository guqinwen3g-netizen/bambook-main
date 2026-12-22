import{expect,it}from'vitest';
import{compactPlatformTaskSteps,isBatchableSafeDraftPlan,isParallelReadBatch,newPlatformTaskStep,parsePlatformTaskBatch,parsePlatformTaskPlan,PLATFORM_TASK_BATCH_LIMIT,PLATFORM_TASK_DRAFT_BATCH_LIMIT,PLATFORM_TASK_FOLD_CHUNK_SIZE,PLATFORM_TASK_HISTORY_BUDGET,PLATFORM_TASK_RESULT_LIMIT,platformTaskHistory,resolvePlatformFileContinuation,shortPdfTailPlan}from'./platformTaskPlan';
import{platformReasoning}from'../ai/platformModel';

it('accepts only a bound business tool decision, without thoughts, owner impersonation or model request IDs',()=>{
  expect(parsePlatformTaskPlan('{"name":"bambook_query","arguments":{"type":"email"}}')).toEqual({name:'bambook_query',arguments:{type:'email'}});
  expect(parsePlatformTaskPlan('{"name":"bambook_manual","arguments":{"query":"分段委外 结算"}}')).toEqual({name:'bambook_manual',arguments:{query:'分段委外 结算'}});
  expect(()=>parsePlatformTaskPlan('{"name":"bambook_workspaces","arguments":{}}')).toThrow();
  expect(()=>parsePlatformTaskPlan('{"name":"bambook_get","arguments":{"workspaceId":"other"}}')).toThrow('MODEL_PLAN_SCOPE');
  expect(()=>parsePlatformTaskPlan('{"name":"bambook_task","arguments":{"action":"resume"}}')).toThrow();
  expect(()=>parsePlatformTaskPlan('{"name":"bambook_query","arguments":{},"reasoning":"private"}')).toThrow();
  const plan=parsePlatformTaskPlan('{"name":"bambook_execute","arguments":{"requestId":"model-id","command":{"type":"email.flag","payload":{}}}}'),step=newPlatformTaskStep(plan,0);
  expect(step.plan.arguments.requestId).toBe(step.id);expect(step.plan.arguments.requestId).not.toBe('model-id');
  expect(parsePlatformTaskPlan('{"name":"bambook_audit","arguments":{"requestId":"mcp-original-receipt"}}').arguments.requestId).toBe('mcp-original-receipt');
});
it('labels omitted results while retaining stable operation references for recovery',()=>{
  const plan={name:'bambook_query',arguments:{type:'email'}},old={...newPlatformTaskStep(plan,0),result:{body:'x'.repeat(150_000)}},latest={...newPlatformTaskStep(plan,1),result:{revision:3,body:'y'.repeat(150_000),results:[{id:'mail'}]}};
  const history=platformTaskHistory([old,latest]);expect(history.omitted).toBe(1);expect(history.recent).toHaveLength(1);expect(history.operations.map(x=>x.operationId)).toEqual([old.id,latest.id]);
});
it('rejects a concatenated future read and completion instead of treating proposed operations as executed facts',()=>{
 const status=JSON.stringify({name:'bambook_task',arguments:{action:'status'}}),read=JSON.stringify({name:'bambook_get',arguments:{type:'email',id:'original-mail'}}),finish=JSON.stringify({name:'bambook_task',arguments:{action:'finish',outcome:'succeeded',result:'Already reread and verified.'}});
 expect(()=>parsePlatformTaskPlan(status+read+finish)).toThrow('MODEL_PLAN_INVALID');
 expect(()=>parsePlatformTaskPlan(read+'\nAlready verified the original record.')).toThrow('MODEL_PLAN_INVALID');
 expect(parsePlatformTaskPlan(JSON.stringify({name:'bambook_task',arguments:{action:'wait',delaySeconds:60,summary:'Read the original record after the scheduled time.'}})).arguments.action).toBe('wait');
});
it('bounds completed history without altering an unacknowledged write or losing operation references',()=>{
 const plan={name:'bambook_execute',arguments:{command:{type:'email.draft.save',payload:{body:'a'.repeat(20_000)}}}},completed=Array.from({length:8},(_,i)=>({...newPlatformTaskStep(plan,i),result:{receipt:{requestId:'mcp-'+i,result:{id:'draft-'+i}},body:'b'.repeat(140_000)}})),pending=newPlatformTaskStep(plan,9),steps=compactPlatformTaskSteps([...completed,pending]);
 expect(JSON.stringify(steps).length).toBeLessThanOrEqual(600_000);expect(steps.at(-1)).toEqual(pending);expect(steps.map(s=>s.id)).toEqual([...completed,pending].map(s=>s.id));expect(steps.slice(0,-1).every(s=>s.result!==undefined)).toBe(true);expect(steps.some(s=>s.compacted)).toBe(true);
});
it('uses a dedicated platform task reasoning profile while retaining the existing override mechanism',()=>{
 expect(platformReasoning('agent-task',{})).toBe('low');expect(platformReasoning('agent-task',{BAMBOOK_PLATFORM_REASONING_AGENT_TASK:'medium'})).toBe('medium');
});


it('accepts a bounded public progress update without forwarding it to the tool',()=>{
  const plan=parsePlatformTaskPlan(JSON.stringify({name:'bambook_get',arguments:{type:'order',id:'so-demo'},progress:'先核对订单中的交期，再与附件对照。'}));
  expect(plan.progress).toBe('先核对订单中的交期，再与附件对照。');
  expect(plan.arguments).toEqual({type:'order',id:'so-demo'});
  expect(parsePlatformTaskPlan(JSON.stringify({...plan,progress:'Bearer abcdef1234567890'}))).not.toHaveProperty('progress');
  expect(parsePlatformTaskPlan(JSON.stringify({...plan,progress:'字'.repeat(300)})).progress).toHaveLength(240);
});


it('sends identical read bodies once while keeping each operation and changed revisions distinct',()=>{
  const plan={name:'bambook_get',arguments:{type:'order',id:'so'}};
  const result={revision:63,object:{data:{id:'so',text:'条款'.repeat(2000)}}};
  const first={...newPlatformTaskStep(plan,1000),result};
  const repeated={...newPlatformTaskStep(plan,2000),result:structuredClone(result)};
  const changed={...newPlatformTaskStep(plan,3000),result:{...result,revision:64}};
  const history=platformTaskHistory([first,repeated,changed]);
  expect(history.recent.map(step=>step.operationId)).toEqual([first.id,repeated.id,changed.id]);
  expect(history.recent[0].result).toEqual(result);
  expect(history.recent[1].result).toMatchObject({duplicateOf:first.id});
  expect(history.recent[2].result).toEqual({...result,revision:64});
  expect(repeated.result).toEqual(result);
});


it('uses the last verified continuation for the same file and only exposes a short cursor to the model',()=>{
 const read=(fileId:string)=>({name:'bambook_file_text',arguments:{fileId}});
 const next=(fileId:string)=>({name:'bambook_file_text',arguments:{fileId,cursor:'next',maxChars:7000}});
 const first={...newPlatformTaskStep(read('first'),1),result:{hasMore:true,nextCursor:'aft1.original-first',sourceHash:'source-one'}};
 const other={...newPlatformTaskStep(read('other'),2),result:{hasMore:true,nextCursor:'aft1.original-other'}};
 const failed={...newPlatformTaskStep(next('first'),3),result:{error:true}};
 const history=platformTaskHistory([first,other,failed]);
 expect(history.recent[0].result).toMatchObject({nextCursor:'next',sourceHash:'source-one'});
 expect(JSON.stringify(history)).not.toContain('aft1.original');
 expect(first.result.nextCursor).toBe('aft1.original-first');
 expect(resolvePlatformFileContinuation(next('first'),[first,other,failed]).arguments).toEqual({fileId:'first',cursor:'aft1.original-first',maxChars:7000});
 expect(resolvePlatformFileContinuation(next('missing'),[first,other])).toEqual(next('missing'));
 const done={...newPlatformTaskStep(next('first'),4),result:{hasMore:false}};
 expect(resolvePlatformFileContinuation(next('first'),[first,other,done])).toEqual(next('first'));
});

it('limits automatic PDF continuation to one short page window without a prior continuation attempt', () => {
 const file={id:'pdf',name:'sample.pdf',mimeType:'application/pdf',size:1500};
 const plan={name:'bambook_file_text',arguments:{fileId:file.id}};
 const result={kind:'pdf',pages:24,range:{pageFrom:1,pageTo:20},hasMore:true,nextPageFrom:21,nextCursor:'aft1.original'};
 const first={...newPlatformTaskStep(plan,0),result};
 expect(shortPdfTailPlan([file],[first])?.arguments).toEqual({fileId:file.id,cursor:'aft1.original',maxChars:3500});
 expect(shortPdfTailPlan([file,{...file,id:'another-pdf'}],[first])).toBeUndefined();
 expect(shortPdfTailPlan([file],[{...first,result:{...result,pages:25}}])).toBeUndefined();
 expect(shortPdfTailPlan([file],[{...first,result:{...result,nextPageFrom:undefined}}])).toBeUndefined();
 expect(shortPdfTailPlan([file],[{...first,compacted:true}])).toBeUndefined();
 const failed={...newPlatformTaskStep({...plan,arguments:{...plan.arguments,cursor:result.nextCursor}},1),result:{error:true}};
 expect(shortPdfTailPlan([file],[first,failed])).toBeUndefined();
});

it('identifies the full quotation amount and the exact converted line amounts in a complete read', () => {
  const plan={name:'bambook_get',arguments:{type:'quotation',id:'quote'}};
  const object={type:'quotation',id:'quote',label:'QT-8',truncated:false,data:{
    currency:'EUR',total:'28158.00',lines:[
      {amount:'78.00',conversion:{orderId:'batch-a',orderCode:'SO-A'}},
      {amount:'28080.00',conversion:{orderId:'batch-b',orderCode:'SO-B'}},
      {amount:'0.00'},
    ],
  }};
  const complete={...newPlatformTaskStep(plan,0),result:{revision:4,object}};
  const duplicate={...newPlatformTaskStep(plan,1),result:complete.result};
  const incomplete={...newPlatformTaskStep(plan,2),result:{revision:4,object:{...object,truncated:true}}};
  const compacted={...newPlatformTaskStep(plan,3),result:complete.result,compacted:true};
  const recent=platformTaskHistory([complete,duplicate,incomplete,compacted]).recent;
  expect(recent[0]).toMatchObject({quotationAmountScope:{currency:'EUR',fullQuotationTotal:'28158.00',convertedLines:[
    {lineNumber:1,orderCode:'SO-A',quotationLineAmount:'78.00'},
    {lineNumber:2,orderCode:'SO-B',quotationLineAmount:'28080.00'},
  ]}});
  expect(recent[1]).not.toHaveProperty('quotationAmountScope');
  expect(recent[1].result).toMatchObject({duplicateOf:complete.id});
  expect(recent[2]).not.toHaveProperty('quotationAmountScope');
  expect(recent[3]).not.toHaveProperty('quotationAmountScope');
  expect(complete.result.object.data).toEqual(object.data);
});

it('parses single-turn batch calls with read/draft limits, progress sanitization, and parallel read detection', () => {
  expect(parsePlatformTaskBatch('{"name":"bambook_query","arguments":{"type":"customer"}}')).toEqual({
    plans: [{ name: 'bambook_query', arguments: { type: 'customer' } }],
  });

  const readBatch = parsePlatformTaskBatch(JSON.stringify({
    progress: '并行查客户、供应商和布料成本',
    calls: [
      { name: 'bambook_query', arguments: { type: 'customer' } },
      { name: 'bambook_query', arguments: { type: 'supplier' } },
      { name: 'bambook_fabric_cost_calc', arguments: { gsm: 200, widthCm: 150, unitPrice: 30 } },
    ],
  }));
  expect(readBatch.plans).toHaveLength(3);
  expect(readBatch.plans[0].progress).toBe('并行查客户、供应商和布料成本');
  expect(readBatch.plans[1].progress).toBeUndefined();
  expect(isParallelReadBatch(readBatch.plans)).toBe(true);
  expect(isParallelReadBatch([readBatch.plans[0]])).toBe(false);

  expect(() => parsePlatformTaskBatch(JSON.stringify({ calls: [] }))).toThrow('MODEL_PLAN_INVALID');
  expect(() => parsePlatformTaskBatch(JSON.stringify({
    calls: [
      { name: 'bambook_query', arguments: { type: 'customer' } },
      { name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: 'done' } },
    ],
  }))).toThrow('MODEL_PLAN_INVALID');
  expect(() => parsePlatformTaskBatch(JSON.stringify({
    calls: Array.from({ length: PLATFORM_TASK_BATCH_LIMIT + 1 }, () => ({ name: 'bambook_query', arguments: { type: 'customer' } })),
  }))).toThrow('MODEL_PLAN_INVALID');

  const safeDraftCall = (i: number) => ({
    name: 'bambook_execute',
    arguments: { command: { type: 'development.saveDraft', payload: { values: { name: '草稿' + i }, fileIds: [] } } },
  });
  const tenDrafts = parsePlatformTaskBatch(JSON.stringify({
    calls: Array.from({ length: PLATFORM_TASK_DRAFT_BATCH_LIMIT }, (_, i) => safeDraftCall(i)),
  }));
  expect(tenDrafts.plans).toHaveLength(PLATFORM_TASK_DRAFT_BATCH_LIMIT);
  expect(tenDrafts.plans.every(isBatchableSafeDraftPlan)).toBe(true);
  expect(() => parsePlatformTaskBatch(JSON.stringify({
    calls: Array.from({ length: PLATFORM_TASK_DRAFT_BATCH_LIMIT + 1 }, (_, i) => safeDraftCall(i)),
  }))).toThrow('MODEL_PLAN_INVALID');

  const withBatchMore = parsePlatformTaskBatch(JSON.stringify({ ...safeDraftCall(1), batchMore: true }));
  expect(withBatchMore.batchMore).toBe(true);
  const previewDraft = parsePlatformTaskBatch(JSON.stringify({
    name: 'bambook_preview',
    arguments: { command: { type: 'development.saveDraft', payload: { values: { name: '预演' }, fileIds: [] } } },
    batchMore: true,
  }));
  expect(isBatchableSafeDraftPlan(previewDraft.plans[0])).toBe(false);
  expect(previewDraft.batchMore).toBeUndefined();
  const unsafeWithBatchMore = parsePlatformTaskBatch(JSON.stringify({
    name: 'bambook_execute',
    arguments: { command: { type: 'customer.update', payload: { id: 'c1', patch: { terms: 'T/T' } } } },
    batchMore: true,
  }));
  expect(isBatchableSafeDraftPlan(unsafeWithBatchMore.plans[0])).toBe(false);
  expect(unsafeWithBatchMore.batchMore).toBeUndefined();
});

it('expands safe draft batch limit to 25 (accepting >60KB multi-order batch JSON) and compacts older queued draft args, preview diff keys, and old large command catalogs', () => {
  expect(PLATFORM_TASK_DRAFT_BATCH_LIMIT).toBe(25);
  const largeOrderCall = (i: number) => ({
    name: 'bambook_execute',
    arguments: {
      command: {
        type: 'order.create',
        payload: {
          customerId: 'cust-1',
          currency: 'USD',
          governance: { poNumber: `PO-BATCH-${i}`, paymentNote: 'T/T 30% deposit '.repeat(40) },
          lines: Array.from({ length: 12 }, (_, k) => ({
            name: `面料条目-${i}-${k}`,
            style: `ST-${i}-${k}`,
            qty: 1000,
            price: 4.5,
            note: '标准大货要求 '.repeat(12),
          })),
        },
      },
    },
  });
  const bigBatchJson = JSON.stringify({ calls: Array.from({ length: 25 }, (_, i) => largeOrderCall(i)) });
  expect(bigBatchJson.length).toBeGreaterThan(60_000);
  const parsed = parsePlatformTaskBatch(bigBatchJson);
  expect(parsed.plans).toHaveLength(25);

  // Build history: old large command catalog -> old preview with internal changes -> 5 queued safe drafts -> latest query
  const oldCmds = {
    ...newPlatformTaskStep({ name: 'bambook_commands', arguments: { prefix: 'order.' } }, 1),
    result: { commands: Array.from({ length: 40 }, (_, i) => ({ type: `order.cmd.${i}`, payload: 'x'.repeat(120) })) },
  };
  const previewStep = {
    ...newPlatformTaskStep({ name: 'bambook_preview', arguments: { command: { type: 'order.create', payload: {} } } }, 2),
    result: { via: 'confirm', revision: 10, events: ['创建订单'], changes: [['k:orders', 'o-1'], ['k:events', 'e-1']] },
  };
  const draftSteps = Array.from({ length: 5 }, (_, i) => ({
    ...newPlatformTaskStep(largeOrderCall(i), 10 + i),
    result: { status: 'awaiting_confirmation', proposalId: `prop-${i}`, receipt: { requestId: `mcp-${i}`, result: { id: `prop-${i}` } } },
  }));
  const latestQuery = {
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order' } }, 20),
    result: { revision: 15, results: [] },
  };
  const allSteps = [oldCmds, previewStep, ...draftSteps, latestQuery];
  const history = platformTaskHistory(allSteps);

  // Single `order.` catalog survives even after queued writes and later steps when total history is within budget (W7-B1 P0-2)
  const cmdEntry = history.recent.find(e => e.operationId === oldCmds.id)!;
  expect(cmdEntry.result).not.toHaveProperty('compacted');
  expect((cmdEntry.result as { commands?: unknown[] }).commands).toHaveLength(40);

  // During pure read/discovery (0 writes and no newer command catalog), keep the latest command catalog unfolded to prevent amnesia loops
  const readOnlySteps = [
    oldCmds,
    ...Array.from({ length: 7 }, (_, i) => ({
      ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: `PO-${i}` } }, 30 + i),
      result: { revision: 15, results: [] },
    })),
  ];
  const readOnlyHistory = platformTaskHistory(readOnlySteps);
  const unfoldedCmd = readOnlyHistory.recent.find(e => e.operationId === oldCmds.id)!;
  expect(unfoldedCmd.result).not.toHaveProperty('compacted');
  expect((unfoldedCmd.result as { commands?: unknown[] }).commands).toHaveLength(40);

  // Internal diff keys (changes) are stripped from preview step
  const previewEntry = history.recent.find(e => e.operationId === previewStep.id)!;
  expect(previewEntry.result).not.toHaveProperty('changes');
  expect(previewEntry.result).toMatchObject({ via: 'confirm', revision: 10 });

  // Earlier queued safe draft (>= 4 steps back) compacts huge payload while preserving key identifiers and never mutating original step
  const earliestDraft = history.recent.find(e => e.operationId === draftSteps[0].id)!;
  expect(earliestDraft.arguments).toMatchObject({
    compactedArgs: true,
    command: { type: 'order.create', customerId: 'cust-1', poNumber: 'PO-BATCH-0', currency: 'USD', lineCount: 12 },
  });
  expect(earliestDraft.result).toEqual({ status: 'awaiting_confirmation', proposalId: 'prop-0' });
  expect((draftSteps[0].plan.arguments.command as any).payload.lines).toHaveLength(12);
});

it('recovers from fenced JSON with short preamble, answer shorthand JSON, and plain-text manual answers without weakening tool-plan security', () => {
  const fencedWithPreamble = '好的，为您整理操作步骤：\n```json\n{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"1. 进入定价与利润 → 面料工艺核价"}}\n```';
  expect(parsePlatformTaskBatch(fencedWithPreamble)).toEqual({
    plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: '1. 进入定价与利润 → 面料工艺核价' } }],
  });

  expect(parsePlatformTaskBatch('{"action":"answer","text":"请前往「定价与利润 → 面料工艺核价」维护原料参考价。"}')).toEqual({
    plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: '请前往「定价与利润 → 面料工艺核价」维护原料参考价。' } }],
  });
  expect(() => parsePlatformTaskBatch('{"action":"answer","text":"ok","reasoning":"leak"}')).toThrow('MODEL_PLAN_INVALID');

  const markdownAnswer = '### 面料工艺核价操作路径\n1. 进入「定价与利润 → 面料工艺核价」维护原料参考价。\n2. 试算并保存核价快照后回填报价单。';
  expect(() => parsePlatformTaskBatch(markdownAnswer)).toThrow('MODEL_PLAN_INVALID');
  expect(parsePlatformTaskBatch(markdownAnswer, { allowPlainTextFinish: true })).toEqual({
    plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: markdownAnswer } }],
  });

  // Never wrap truncated JSON, raw tool references, or leaked credentials as plain text even on fast-path.
  expect(() => parsePlatformTaskBatch('{"name":"bambook_task","arguments":', { allowPlainTextFinish: true })).toThrow('MODEL_PLAN_INVALID');
  expect(() => parsePlatformTaskBatch('先调用 bambook_manual 再回答用户。', { allowPlainTextFinish: true })).toThrow('MODEL_PLAN_INVALID');
  expect(() => parsePlatformTaskBatch('使用凭据 Bearer secret_token_123456 登录。', { allowPlainTextFinish: true })).toThrow('MODEL_PLAN_INVALID');
});

it('W69-Fix-B P2-6 compacts oversized step histories incrementally in linear time', () => {
  const steps = Array.from({ length: 160 }, (_, i) => ({
    ...newPlatformTaskStep({ name: 'bambook_get', arguments: { type: 'order', id: `ord-${i}` } }, i),
    result: { ok: true, revision: i + 1, body: 'x'.repeat(5000) },
  }));
  const started = Date.now();
  const compacted = compactPlatformTaskSteps(steps);
  const elapsedMs = Date.now() - started;
  expect(elapsedMs).toBeLessThan(2000);
  expect(compacted.slice(0, 40).every(s => s.compacted === true)).toBe(true);
  expect(compacted.at(-1)?.compacted).toBeUndefined();
  expect(JSON.stringify(compacted).length).toBeLessThanOrEqual(600_000);
});

it('W88-Fix-A blocks bms1_/BMS1_ and aft1./AFT1. in progress/answer/plain-text outputs while keeping SK-/Bearer trade terms', () => {
  const blocked = [
    'bms1_00000000-0000-0000-0000-000000000000_secret999',
    'BMS1_11111111-1111-1111-1111-111111111111_SECRET999',
    'aft1.eyJ2IjoxLCJwYWdlIjoxfQ',
    'AFT1.eyJ2IjoxLCJwYWdlIjoxfQ',
  ];
  for (const token of blocked) {
    expect(parsePlatformTaskPlan(JSON.stringify({ name: 'bambook_query', arguments: {}, progress: `进度 ${token}` })), token).not.toHaveProperty('progress');
    expect(() => parsePlatformTaskBatch(JSON.stringify({ action: 'answer', text: `结果含 ${token}` })), token).toThrow('MODEL_PLAN_INVALID');
    expect(() => parsePlatformTaskBatch(`这里是说明文本，包含 ${token} 不应放行。`, { allowPlainTextFinish: true }), token).toThrow('MODEL_PLAN_INVALID');
  }

  // W87-Fix-A regression guard: trade style codes and documentary terms pass through intact.
  const tradeText = '核对款号 SK-20261107 与 SK-PO2026001，条款涉及 Bearer instrument 及 Bearer document。';
  expect(parsePlatformTaskPlan(JSON.stringify({ name: 'bambook_query', arguments: {}, progress: tradeText })).progress).toBe(tradeText);
  expect(parsePlatformTaskBatch(JSON.stringify({ action: 'answer', text: tradeText }))).toEqual({
    plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: tradeText } }],
  });
  expect(parsePlatformTaskBatch(tradeText, { allowPlainTextFinish: true })).toEqual({
    plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: tradeText } }],
  });
});

it('W118 bounds history at 120k while keeping the latest step and folds earlier drafts on stable step-index chunks for KV cache', () => {
  expect(PLATFORM_TASK_HISTORY_BUDGET).toBe(120_000);
  expect(PLATFORM_TASK_FOLD_CHUNK_SIZE).toBe(4);

  // Budget check: total accumulated history stops at ~120k, never dropping the latest single result.
  const mkQuery = (i: number, len: number) => ({
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: `Q-${i}` } }, i),
    result: { revision: i, body: 'z'.repeat(len) },
  });
  const manySteps = Array.from({ length: 6 }, (_, i) => mkQuery(i, 35_000));
  const bounded = platformTaskHistory(manySteps);
  expect(bounded.recent.length).toBeGreaterThanOrEqual(3);
  expect(bounded.recent.length).toBeLessThan(6);
  expect(bounded.omitted).toBe(6 - bounded.recent.length);
  expect(bounded.recent.at(-1)?.operationId).toBe(manySteps.at(-1)?.id);

  // Chunk stability check: for totals 8, 9, 10, 11 (same frozen boundary=4), steps 0..3 stay byte-identical.
  const mkDraft = (i: number) => ({
    ...newPlatformTaskStep({
      name: 'bambook_execute',
      arguments: {
        command: {
          type: 'order.create',
          payload: {
            customerId: `cust-${i}`,
            currency: 'USD',
            governance: { poNumber: `PO-CHUNK-${i}`, note: 'detail '.repeat(60) },
            lines: [{ name: `item-${i}`, qty: 100, price: 2 }],
          },
        },
      },
    }, i),
    result: { status: 'awaiting_confirmation', proposalId: `prop-${i}`, receipt: { requestId: `mcp-${i}`, result: { id: `prop-${i}` } } },
  });
  const baseDrafts = Array.from({ length: 12 }, (_, i) => mkDraft(i));
  const h8 = platformTaskHistory(baseDrafts.slice(0, 8));
  const h9 = platformTaskHistory(baseDrafts.slice(0, 9));
  const h10 = platformTaskHistory(baseDrafts.slice(0, 10));
  const h11 = platformTaskHistory(baseDrafts.slice(0, 11));
  const h12 = platformTaskHistory(baseDrafts.slice(0, 12));

  // Steps 0..3 are frozen at total=8..11, and step 4 stays unfolded until total reaches 12 (next chunk).
  expect(JSON.stringify(h8.recent.slice(0, 4))).toBe(JSON.stringify(h9.recent.slice(0, 4)));
  expect(JSON.stringify(h9.recent.slice(0, 4))).toBe(JSON.stringify(h10.recent.slice(0, 4)));
  expect(JSON.stringify(h10.recent.slice(0, 4))).toBe(JSON.stringify(h11.recent.slice(0, 4)));
  expect(h11.recent[4].arguments).not.toHaveProperty('compactedArgs');
  expect(h12.recent[4].arguments).toHaveProperty('compactedArgs', true);
  expect(JSON.stringify(h11.recent.slice(0, 4))).toBe(JSON.stringify(h12.recent.slice(0, 4)));

  // Single latest step exceeding 120k budget (< PLATFORM_TASK_RESULT_LIMIT) is still retained, omitting older history.
  const olderSmall = mkQuery(100, 1000);
  const singleOversized = mkQuery(101, 130_000);
  const oversizedHistory = platformTaskHistory([olderSmall, singleOversized]);
  expect(oversizedHistory.recent).toHaveLength(1);
  expect(oversizedHistory.recent[0].operationId).toBe(singleOversized.id);
  expect(oversizedHistory.omitted).toBe(1);
});

it('W151-P1-4: forward dedup keeps prefix KV-cache bytes stable and repairs dangling duplicateOf after budget trimming', () => {
  const readPlan = { name: 'bambook_get', arguments: { type: 'order', id: 'so-kv' } };
  const body = { revision: 12, object: { data: { id: 'so-kv', text: '条款'.repeat(1500) } } };
  const s1 = { ...newPlatformTaskStep(readPlan, 1000), result: body };
  const s2 = { ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'customer' } }, 2000), result: { revision: 12, results: [{ id: 'c-1' }] } };
  const s3Dup = { ...newPlatformTaskStep(readPlan, 3000), result: structuredClone(body) };

  const before = platformTaskHistory([s1, s2]);
  const after = platformTaskHistory([s1, s2, s3Dup]);
  // Prefix entries stay byte-for-byte identical when a later duplicate arrives
  expect(JSON.stringify(after.recent.slice(0, 2))).toBe(JSON.stringify(before.recent));
  expect(after.recent[2].result).toMatchObject({ duplicateOf: s1.id });

  // When S_old is pushed out of PLATFORM_TASK_HISTORY_BUDGET, the earliest kept duplicate is promoted back to full payload (no dangling duplicateOf)
  const filler = { ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'pad' } }, 2500), result: { revision: 12, blob: 'z'.repeat(119_500) } };
  const s4Dup = { ...newPlatformTaskStep(readPlan, 4000), result: structuredClone(body) };
  const trimmed = platformTaskHistory([s1, filler, s3Dup, s4Dup]);
  const keptIds = new Set(trimmed.recent.map(r => r.operationId));
  expect(keptIds.has(s1.id)).toBe(false);
  expect(keptIds.has(s3Dup.id)).toBe(true);
  expect(keptIds.has(s4Dup.id)).toBe(true);
  const s3Entry = trimmed.recent.find(r => r.operationId === s3Dup.id)!;
  const s4Entry = trimmed.recent.find(r => r.operationId === s4Dup.id)!;
  expect(s3Entry.result).toEqual(body);
  expect(s4Entry.result).toMatchObject({ duplicateOf: s3Dup.id });
  for (const entry of trimmed.recent) {
    const dup = (entry.result as { duplicateOf?: string } | undefined)?.duplicateOf;
    if (dup) expect(keptIds.has(dup)).toBe(true);
  }

  // Case A: promoted entry at index 0 is evicted while promoting a later key -> promotedByKey must be cleared so subsequent duplicates don't dangle
  const bodyA = { revision: 20, object: { data: { id: 'so-a', text: '甲'.repeat(20_000) } } };
  const bodyB = { revision: 20, object: { data: { id: 'so-b', text: '乙'.repeat(20_000) } } };
  const planA = { name: 'bambook_get', arguments: { type: 'order', id: 'so-a' } };
  const planB = { name: 'bambook_get', arguments: { type: 'order', id: 'so-b' } };
  const pad = { ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'pad2' } }, 10), result: { revision: 20, blob: 'p'.repeat(118_000) } };
  const a0 = { ...newPlatformTaskStep(planA, 1), result: bodyA };
  const b0 = { ...newPlatformTaskStep(planB, 2), result: bodyB };
  const a1 = { ...newPlatformTaskStep(planA, 20), result: structuredClone(bodyA) };
  const b1 = { ...newPlatformTaskStep(planB, 21), result: structuredClone(bodyB) };
  const a2 = { ...newPlatformTaskStep(planA, 22), result: structuredClone(bodyA) };
  const evicted = platformTaskHistory([a0, b0, pad, a1, b1, a2]);
  const evictedIds = new Set(evicted.recent.map(r => r.operationId));
  for (const entry of evicted.recent) {
    const dup = (entry.result as { duplicateOf?: string } | undefined)?.duplicateOf;
    if (dup) expect(evictedIds.has(dup)).toBe(true);
  }

  // Case B: unpromotable stale stub at i === 0 when kept.length > 1 (latest entry consumes almost whole budget)
  const bigBody = { revision: 30, object: { data: { id: 'so-big', text: '丙'.repeat(60_000) } } };
  const planBig = { name: 'bambook_get', arguments: { type: 'order', id: 'so-big' } };
  const bigOld = { ...newPlatformTaskStep(planBig, 1), result: bigBody };
  const bigDup = { ...newPlatformTaskStep(planBig, 2), result: structuredClone(bigBody) };
  const latestHeavy = { ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'heavy' } }, 3), result: { revision: 30, blob: 'h'.repeat(119_500) } };
  const droppedStub = platformTaskHistory([bigOld, bigDup, latestHeavy]);
  const droppedStubIds = new Set(droppedStub.recent.map(r => r.operationId));
  expect(droppedStubIds.has(bigDup.id)).toBe(false);
  expect(droppedStubIds.has(latestHeavy.id)).toBe(true);
  for (const entry of droppedStub.recent) {
    const dup = (entry.result as { duplicateOf?: string } | undefined)?.duplicateOf;
    if (dup) expect(droppedStubIds.has(dup)).toBe(true);
  }

  // Case C (R2 reverse cascading eviction): [S1(50KB), X1(50KB), X2(dup X1), S2(dup S1), Pad(69KB)]
  // Promoting S2 evicts X1 after X2 already pointed to X1 -> convergence loop must repair X2 as well.
  const bodyS = { revision: 40, blob: 's'.repeat(50_000) };
  const bodyX = { revision: 40, blob: 'x'.repeat(50_000) };
  const planS = { name: 'bambook_get', arguments: { type: 'order', id: 'so-s' } };
  const planX = { name: 'bambook_get', arguments: { type: 'order', id: 'so-x' } };
  const s1c = { ...newPlatformTaskStep(planS, 1), result: bodyS };
  const x1c = { ...newPlatformTaskStep(planX, 2), result: bodyX };
  const x2c = { ...newPlatformTaskStep(planX, 3), result: structuredClone(bodyX) };
  const s2c = { ...newPlatformTaskStep(planS, 4), result: structuredClone(bodyS) };
  const padC = { ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'padC' } }, 5), result: { revision: 40, blob: 'k'.repeat(69_000) } };
  const cascaded = platformTaskHistory([s1c, x1c, x2c, s2c, padC]);
  const cascadedIds = new Set(cascaded.recent.map(r => r.operationId));
  expect(cascadedIds.has(s1c.id)).toBe(false);
  expect(cascadedIds.has(x1c.id)).toBe(false);
  expect(cascadedIds.has(padC.id)).toBe(true);
  for (const entry of cascaded.recent) {
    const dup = (entry.result as { duplicateOf?: string } | undefined)?.duplicateOf;
    if (dup) expect(cascadedIds.has(dup)).toBe(true);
  }
});

it('W5-A P0-4 & P1-2: preserves file/object/locator fields during step compaction, tightens result limit <= 64KB, and keeps exact remaining budget', () => {
  // 1) P1-2: result limit strictly tighter than history budget (<= 64_000)
  expect(PLATFORM_TASK_RESULT_LIMIT).toBeLessThanOrEqual(64_000);
  expect(PLATFORM_TASK_RESULT_LIMIT).toBeLessThan(PLATFORM_TASK_HISTORY_BUDGET);

  // 2) P0-4: compactPlatformTaskSteps preserves key locator arguments & result fields (preventing attachment re-read loops)
  const fileStep = {
    ...newPlatformTaskStep({ name: 'bambook_file_text', arguments: { fileId: 'file-att-1', cursor: 'c1', prefix: 'p', action: 'read' } }, 1),
    result: {
      truncated: false,
      status: 'ok',
      revision: 12,
      sourceHash: 'hash-abc',
      range: { start: 0, end: 8000, total: 8000 },
      file: { id: 'file-att-1', name: 'po-sheet.pdf', extraBlob: 'x'.repeat(250_000) },
      text: 'T'.repeat(250_000),
    },
  };
  const getStep = {
    ...newPlatformTaskStep({ name: 'bambook_get_orders', arguments: { ids: ['ord-1', 'ord-2'], relatedType: 'shipment', type: 'order', id: 'ord-1', commandType: 'order.update', requestId: 'req-1' } }, 2),
    result: {
      status: 'ok',
      revision: 13,
      proposalId: 'prop-99',
      receipt: { id: 'rc-1' },
      object: { type: 'order', id: 'ord-1', label: 'SO-W5-1', data: { huge: 'Y'.repeat(250_000) } },
    },
  };
  const tailSteps = Array.from({ length: 10 }, (_, idx) => ({
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: `q-${idx}` } }, 10 + idx),
    result: { revision: 14, blob: 'Z'.repeat(55_000) },
  }));
  const compacted = compactPlatformTaskSteps([fileStep, getStep, ...tailSteps]);
  expect(compacted[0].plan.arguments).toMatchObject({ fileId: 'file-att-1', prefix: 'p', action: 'read' });
  expect(compacted[0].result).toMatchObject({
    truncated: true,
    status: 'ok',
    revision: 12,
    sourceHash: 'hash-abc',
    range: { start: 0, end: 8000, total: 8000 },
    file: { id: 'file-att-1', name: 'po-sheet.pdf' },
  });
  expect((compacted[0].result as any).file.extraBlob).toBeUndefined();
  expect(compacted[1].plan.arguments).toMatchObject({
    ids: ['ord-1', 'ord-2'],
    relatedType: 'shipment',
    type: 'order',
    id: 'ord-1',
    commandType: 'order.update',
    requestId: 'req-1',
  });
  expect(compacted[1].result).toMatchObject({
    truncated: true,
    proposalId: 'prop-99',
    object: { type: 'order', id: 'ord-1', label: 'SO-W5-1' },
  });
  expect((compacted[1].result as any).object.data).toBeUndefined();

  // 3) P1-2: remaining budget is not inflated when latest step exceeds budget
  const smallEarlier = {
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'small' } }, 1),
    result: { revision: 1, results: [{ id: 'ord-small' }] },
  };
  const hugeLatest = {
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'huge' } }, 2),
    result: { revision: 2, blob: 'H'.repeat(PLATFORM_TASK_HISTORY_BUDGET + 5_000) },
  };
  const hist = platformTaskHistory([smallEarlier, hugeLatest]);
  expect(hist.recent).toHaveLength(1);
  expect(hist.recent[0].operationId).toBe(hugeLatest.id);
  expect(hist.omitted).toBe(1);
});

it('W7-B1 P0-2: keeps latest bambook_commands per distinct (prefix, query) key across cross-module calls and writes; folds only superseded or over-budget catalogs', () => {
  const makeCatalog = (prefix: string, query: string | undefined, at: number, tag: string) => ({
    ...newPlatformTaskStep(
      { name: 'bambook_commands', arguments: { prefix, ...(query !== undefined ? { query } : {}) } },
      at,
    ),
    result: { commands: Array.from({ length: 40 }, (_, i) => ({ type: `${prefix}${tag}.${i}`, payload: 'x'.repeat(120) })) },
  });
  const orderOld = makeCatalog('order.', undefined, 1, 'v1');
  const fulfillment = makeCatalog('fulfillment.', undefined, 2, 'v1');
  const writeStep = {
    ...newPlatformTaskStep({ name: 'bambook_execute', arguments: { command: { type: 'order.create', payload: {} } } }, 3),
    result: { status: 'awaiting_confirmation', proposalId: 'prop-1' },
  };
  const tailQueries = Array.from({ length: 6 }, (_, i) => ({
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: `Q-${i}` } }, 10 + i),
    result: { revision: 10 + i, results: [] },
  }));

  // Case 1: `order.` survives after a later `fulfillment.` catalog and `bambook_execute` past frozen chunk boundary
  const h1 = platformTaskHistory([orderOld, fulfillment, writeStep, ...tailQueries]);
  const orderEntry1 = h1.recent.find(e => e.operationId === orderOld.id)!;
  const fulfEntry1 = h1.recent.find(e => e.operationId === fulfillment.id)!;
  expect(orderEntry1.result).not.toHaveProperty('compacted');
  expect((orderEntry1.result as { commands?: unknown[] }).commands).toHaveLength(40);
  expect(fulfEntry1.result).not.toHaveProperty('compacted');
  expect((fulfEntry1.result as { commands?: unknown[] }).commands).toHaveLength(40);

  // Case 2: A newer `order.` catalog (same normalized prefix/query) supersedes the older `order.` catalog, while `fulfillment.` remains intact
  const orderNew = makeCatalog('ORDER.', '  ', 4, 'v2');
  const h2 = platformTaskHistory([orderOld, fulfillment, orderNew, ...tailQueries]);
  expect(h2.recent.find(e => e.operationId === orderOld.id)!.result).toMatchObject({
    compacted: true,
    prefix: 'order.',
    commandCount: 40,
  });
  expect(h2.recent.find(e => e.operationId === orderNew.id)!.result).not.toHaveProperty('compacted');
  expect(h2.recent.find(e => e.operationId === fulfillment.id)!.result).not.toHaveProperty('compacted');

  // Case 3: Safety budget fallback trims the oldest distinct catalog when total history exceeds PLATFORM_TASK_HISTORY_BUDGET
  const hugeOrder = {
    ...newPlatformTaskStep({ name: 'bambook_commands', arguments: { prefix: 'order.' } }, 1),
    result: { commands: Array.from({ length: 40 }, (_, i) => ({ type: `order.big.${i}`, payload: 'B'.repeat(1_200) })) },
  };
  const bigBusiness = {
    ...newPlatformTaskStep({ name: 'bambook_query', arguments: { type: 'order', q: 'all' } }, 2),
    result: { revision: 2, blob: 'D'.repeat(PLATFORM_TASK_HISTORY_BUDGET - 20_000) },
  };
  const h3 = platformTaskHistory([hugeOrder, bigBusiness]);
  expect(h3.recent.find(e => e.operationId === hugeOrder.id)!.result).toMatchObject({ compacted: true, prefix: 'order.' });
  expect(h3.recent.find(e => e.operationId === bigBusiness.id)).toBeDefined();

  // W7-B1 RT P1-2: Safety budget fallback MUST NOT fold the current active step at completedTotal - 1
  const h4 = platformTaskHistory([bigBusiness, hugeOrder]);
  expect(h4.recent.find(e => e.operationId === hugeOrder.id)!.result).not.toHaveProperty('compacted');

  // W7-B1 RT P1-3: Identical S_old + S_new bambook_commands folds S_old while preserving FULL S_new (never duplicateOf S_old)
  const orderSameNew = makeCatalog('order.', '', 4, 'v1');
  const h5 = platformTaskHistory([orderOld, fulfillment, orderSameNew, ...tailQueries]);
  expect(h5.recent.find(e => e.operationId === orderOld.id)!.result).toMatchObject({ compacted: true, prefix: 'order.' });
  const latestSame = h5.recent.find(e => e.operationId === orderSameNew.id)!.result as Record<string, unknown>;
  expect(latestSame).not.toHaveProperty('compacted');
  expect(latestSame).not.toHaveProperty('duplicateOf');
  expect(Array.isArray(latestSame.commands)).toBe(true);
});
