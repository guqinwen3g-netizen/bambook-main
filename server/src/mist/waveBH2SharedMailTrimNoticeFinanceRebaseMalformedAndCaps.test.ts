import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistCommand,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { applyReportScheduleCommand } from '../shared/mistReportSchedules';
import { createOrderGovernance } from '../shared/mistOrderGovernance';
import { quoteCostModelVersion } from '../shared/mistQuotationCosting';
import { fabricOutcome } from '../shared/mistQcInspection';
import { applyGarmentTrimTask, prepareTrimTaskNotice } from '../shared/mistGarmentTrimTasks';
import { MAX_EMAIL_LINKS_PER_MESSAGE, MAX_EMAIL_MESSAGES_PER_ACCOUNT } from '../shared/mistEmail';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { erpReadKeys, MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase } from './__tests__/support';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-29T09:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999993';

function makeState(seed: 'empty' | 'demo' = 'demo'): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bh2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, seed);
}

function makeActor(id: string, permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    ...overrides,
  } as TokenPayload;
}

function makeRepo(db: MemoryMistDatabase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh2-files-'));
  const files = new MistPrivateFiles(dir);
  return new MistRepository(
    db as any,
    { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
    files,
    async (_db, prior) => prior,
    () => new Date(NOW),
  );
}

describe('Wave BH2: report schedule margin perm, markup/product read projections, shared mail write protection, trim notice gate, finance rebase keys, malformed guards & caps', () => {
  it('BH1-02 (server): report.schedule.save/sent for margin requires sensitive:profit while report.schedule.stop remains allowed', async () => {
    const state = makeState('empty');
    let seq = 0;
    const fullCtx: MistContext = { id: () => `rs-${++seq}`, actorId: 'u-1', actorName: '主管', now: NOW, can: () => true };
    const noProfitCtx: MistContext = {
      id: () => `rs-${++seq}`, actorId: 'u-1', actorName: '主管', now: NOW,
      can: (perm: string) => perm === 'reports:read' || perm === 'reports:admin',
    };
    // Without sensitive:profit cannot create margin schedule
    expect(() => applyReportScheduleCommand(state, {
      type: 'report.schedule.save',
      payload: { kind: 'margin', every: 'week', day: 1, to: 'boss@demo.local' },
    }, noProfitCtx)).toThrow(/毛利/);

    // With full perms creates margin schedule
    const created = applyReportScheduleCommand(state, {
      type: 'report.schedule.save',
      payload: { kind: 'margin', every: 'week', day: 1, to: 'boss@demo.local' },
    }, fullCtx);

    // After losing sensitive:profit, cannot edit or mark sent, but CAN stop own active schedule
    expect(() => applyReportScheduleCommand(state, {
      type: 'report.schedule.save',
      payload: { id: created.id, kind: 'sales', every: 'week', day: 1, to: 'boss@demo.local' },
    }, noProfitCtx)).toThrow(/毛利/);
    expect(() => applyReportScheduleCommand(state, {
      type: 'report.schedule.sent',
      payload: { id: created.id, period: '2026-12-28' },
    }, noProfitCtx)).toThrow(/毛利/);
    const stopped = applyReportScheduleCommand(state, {
      type: 'report.schedule.stop',
      payload: { id: created.id },
    }, noProfitCtx);
    expect(stopped.id).toBe(created.id);
    expect(state.reportSchedules?.find(s => s.id === created.id)?.active).toBe(false);
  });

  it('BH1-04 & BH1-05 (server projections): emits internalSupply.markupMasked without sensitive:profit and product.hasApprovedCost only when cost > 0', () => {
    const state = makeState('demo');
    const order = state.orders[0] as any;
    order.governance = {
      status: 'draft',
      effectiveVersion: 0,
      rounds: [],
      contract: {
        kind: 'internal',
        poNumber: '',
        confirmationFileIds: [],
        internalPurpose: '成衣大货',
        receiver: '',
        paymentMethod: 'OTHER',
        depositPercent: 0,
        paymentNote: '',
        incoterm: '内部交接',
        deliveryPlace: '',
        internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 12.5 },
      },
    };
    const pPositive = state.market.products[0];
    pPositive.cost = '28.50';
    const pZero = { ...pPositive, id: 'p-zero-bh2', sku: 'SKU-ZERO', cost: '0' };
    state.market.products.push(pZero);

    const lowActor = makeActor('u-low', ['orders:read', 'products:read']);
    const projected = projectState(state, lowActor, () => makeState('empty')).state;
    const pOrder = projected.orders.find(o => o.id === order.id) as any;
    expect(pOrder.governance.contract.internalSupply.markupPercent).toBeUndefined();
    expect(pOrder.governance.contract.internalSupply.markupMasked).toBe(true);
    expect(projected.market.products.find(p => p.id === pPositive.id)?.hasApprovedCost).toBe(true);
    expect(projected.market.products.find(p => p.id === pZero.id)?.hasApprovedCost).toBeUndefined();
  });

  it('BH2-01: blocks shared-mailbox draft overwrite, delete, and extraction submit when content is masked for actor', async () => {
    const db = new MemoryMistDatabase();
    const state = makeState('demo');
    const sharedAccId = 'acc-shared-bh2';
    state.email.accounts.push({
      id: sharedAccId,
      address: 'sales-shared@demo.local',
      displayName: '共享销售箱',
      kind: 'shared',
      ownerName: '管理员',
      ownerId: 'owner-1',
      memberNames: ['低权业务员'],
      memberIds: ['u-low'],
      aliases: [],
      signature: '',
      connection: 'connected',
      lastSyncAt: NOW,
      failedFolders: [],
      example: false,
      credentialSet: true,
    } as any);
    state.email.drafts.push({
      id: 'draft-secret-bh2',
      accountId: sharedAccId,
      to: [{ name: 'Client', address: 'client@demo.local' }],
      cc: [],
      subject: '报价确认',
      body: '我司核算成本 USD 18.50，目标毛利率 28%',
      fileIds: [],
      createdAt: NOW,
      updatedAt: NOW,
      updatedBy: '管理员',
    } as any);
    state.email.drafts.push({
      id: 'draft-plain-bh2',
      accountId: sharedAccId,
      to: [{ name: 'Client', address: 'client@demo.local' }],
      cc: [],
      subject: '发货通知',
      body: '样品已寄出，请查收。',
      fileIds: [],
      createdAt: NOW,
      updatedAt: NOW,
      updatedBy: '管理员',
    } as any);
    const custId = state.customers[0].id;
    state.email.messages.push({
      id: 'msg-secret-bh2',
      accountId: sharedAccId,
      folder: 'inbox',
      threadId: 'msg-secret-bh2',
      from: { name: 'Client', address: 'client@demo.local' },
      to: [{ name: 'Shared', address: 'sales-shared@demo.local' }],
      cc: [],
      subject: '确认下单',
      body: '请按成本 USD 18.50 确认，目标毛利率 26%',
      at: NOW,
      attachments: [],
      read: false,
      starred: false,
      important: false,
      category: { label: '询盘', source: 'rule', detail: '' },
      analysis: { id: 'an-1', sourceHash: 'a'.repeat(64), summary: '目标毛利率 26%', at: NOW, by: 'AI' },
      extractionReview: { id: 'rev-1', analysisId: 'an-1', reviewedAt: NOW, reviewedBy: '管理员', status: 'approved' },
      extracted: [{ id: 'ex-1', kind: 'note', label: '毛利说明', value: '毛利率 26%', confidence: 0.9 }],
      links: [{ kind: 'customer', id: custId }],
      followUpTaskIds: [],
      submissions: [],
      example: false,
    } as any);
    const wsId = '88888888-8888-4888-8888-888888888891';
    db.companies.push({ id: COMPANY_A, name: '演示公司' });
    db.accounts.set('u-low', { displayName: '低权业务员', status: 'active' });
    db.companyMembers.push({ companyId: COMPANY_A, userId: 'u-low', status: 'active' });
    db.workspaces.set(wsId, {
      id: wsId, companyId: COMPANY_A, ownerId: 'owner-1', slug: 'company', name: '演示公司',
      revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });
    const repo = makeRepo(db);
    const lowActor = makeActor('u-low', ['emails:read', 'emails:write', 'relations:read']);

    await expect(repo.execute(lowActor, wsId, {
      requestId: 'req-draft-save-secret',
      expectedRevision: 1,
      command: {
        type: 'email.draft.save',
        payload: {
          id: 'draft-secret-bh2',
          input: { accountId: sharedAccId, to: ['client@demo.local'], subject: '覆盖', body: '覆盖内容' },
        },
      },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(repo.execute(lowActor, wsId, {
      requestId: 'req-draft-del-secret',
      expectedRevision: 1,
      command: { type: 'email.draft.delete', payload: { id: 'draft-secret-bh2' } },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(repo.execute(lowActor, wsId, {
      requestId: 'req-submit-secret',
      expectedRevision: 1,
      command: { type: 'email.submitExtraction', payload: { id: 'msg-secret-bh2', link: { kind: 'customer', id: custId } } },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // BH-B1: email.template.save blocked when template contains masked content
    (state.email.templates ||= []).push({
      id: 'tpl-secret-bh2',
      name: '报价模板',
      category: '报价',
      subject: '报价确认',
      body: '我司核算成本 USD 18.50，目标毛利率 28%',
      active: true,
      createdAt: NOW,
      updatedAt: NOW,
    } as any);
    await expect(repo.execute(lowActor, wsId, {
      requestId: 'req-tpl-secret',
      expectedRevision: 1,
      command: {
        type: 'email.template.save',
        payload: { id: 'tpl-secret-bh2', name: '报价模板', category: '报价', subject: '覆盖', body: '覆盖内容', active: true },
      },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // BH-B1: email.server.send.begin carrying masked shared draftId is blocked 403
    await expect(repo.executeMail(lowActor, wsId, {
      type: 'email.server.send.begin',
      payload: {
        mode: 'new',
        requestKey: 'reqkey_bhb1_0001',
        messageId: '<bhb1-0001@demo.local>',
        draftId: 'draft-secret-bh2',
        input: { accountId: sharedAccId, from: 'sales-shared@demo.local', to: ['client@demo.local'], subject: '测试', body: '测试' },
      },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Unmasked shared draft can still be edited by shared member
    const ok = await repo.execute(lowActor, wsId, {
      requestId: 'req-draft-save-plain',
      expectedRevision: 1,
      command: {
        type: 'email.draft.save',
        payload: {
          id: 'draft-plain-bh2',
          input: { accountId: sharedAccId, from: 'sales-shared@demo.local', to: ['client@demo.local'], subject: '发货通知更新', body: '单号已补充。' },
        },
      },
    });
    expect(ok.receipt.result.id).toBe('draft-plain-bh2');
  });

  it('BH2-02 & BH2-08 (code): development.trimTask.notice requires suppliers:read and 200-cap throws LIMIT_EXCEEDED', async () => {
    const state = makeState('demo');
    const dev = state.devs.find(d => d.values?.domain === 'garment') || state.devs[0];
    dev.values = { ...(dev.values || {}), domain: 'garment' };
    (dev as any).ownerId = 'u-1';
    const sup = state.market.suppliers[0];
    dev.trimTasks = [{
      id: 'tt-1',
      code: 'DEV-TL01',
      requirements: '金属拉链',
      supplierId: sup.id,
      supplierName: sup.name,
      contact: '张工',
      quantity: '100',
      unit: '条',
      dueDate: '2026-12-31',
      fileIds: [],
      notices: [],
    }];
    const noSupCtx: MistContext = {
      id: () => 'id-1', actorId: 'u-1', actorName: '业务员', now: NOW,
      can: (p: string) => p !== 'suppliers:read',
    };
    expect(() => prepareTrimTaskNotice(state, { devId: dev.id, taskId: 'tt-1' }, noSupCtx)).toThrow(/供应商资料读取权限/);
    expect(() => applyGarmentTrimTask(state, { type: 'development.trimTask.notice', payload: { devId: dev.id, taskId: 'tt-1' } }, noSupCtx)).toThrow(/供应商资料读取权限/);

    // Repository fails fast with 403 before PDF pre-render
    const db = new MemoryMistDatabase();
    const wsId = '88888888-8888-4888-8888-888888888892';
    db.companies.push({ id: COMPANY_A, name: '演示公司' });
    db.accounts.set('u-1', { displayName: '业务员', status: 'active' });
    db.companyMembers.push({ companyId: COMPANY_A, userId: 'u-1', status: 'active' });
    db.workspaces.set(wsId, {
      id: wsId, companyId: COMPANY_A, ownerId: 'owner-1', slug: 'company', name: '演示公司',
      revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });
    const repo = makeRepo(db);
    const noSupActor = makeActor('u-1', ['products:read', 'products:write']);
    await expect(repo.execute(noSupActor, wsId, {
      requestId: 'req-trim-notice-403',
      expectedRevision: 1,
      command: { type: 'development.trimTask.notice', payload: { devId: dev.id, taskId: 'tt-1' } },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 200-cap throws LIMIT_EXCEEDED (not VALIDATION)
    const fullCtx: MistContext = { id: () => 'id-2', actorId: 'u-1', actorName: '业务员', now: NOW, can: () => true };
    dev.trimTasks[0].notices = Array.from({ length: 200 }, (_, i) => ({ fileId: `f-${i}`, noticeNo: `N-${i}`, generatedAt: NOW, snapshot: {} as any }));
    let capErr: any;
    try {
      applyGarmentTrimTask(state, { type: 'development.trimTask.notice', payload: { devId: dev.id, taskId: 'tt-1' } }, fullCtx);
    } catch (e) { capErr = e; }
    expect(capErr?.code).toBe('LIMIT_EXCEEDED');
  });

  it('BH2-03: erpReadKeys covers periodCloses/fxRevaluations and linked ledgers across 7 finance/FX/rebate commands', () => {
    const state = makeState('demo');
    const receipt = state.receipts[0];
    const invoice = state.invoices[0];
    if (receipt && invoice) receipt.suggest = invoice.id;
    const keysAccept = erpReadKeys(state, { type: 'finance.acceptSuggestions', payload: { receiptIds: [receipt.id] } } as any);
    expect(keysAccept).toContainEqual(['k:periodCloses']);
    expect(keysAccept).toContainEqual(['k:fxRevaluations']);
    expect(keysAccept).toContainEqual(['k:receipts', 'i:' + receipt.id]);

    const keysFxAlloc = erpReadKeys(state, { type: 'finance.fx.allocate', payload: { id: 'fx-1', receipts: [{ receiptId: receipt.id, amount: 10 }] } } as any);
    expect(keysFxAlloc).toContainEqual(['k:periodCloses']);
    expect(keysFxAlloc).toContainEqual(['k:fxRevaluations']);
    expect(keysFxAlloc).toContainEqual(['k:receipts', 'i:' + receipt.id]);
    // BH-B3: no overly broad whole-table locks on unrelated claims/funding/rebate
    expect(keysFxAlloc).not.toContainEqual(['k:exportRebate', 'k:claims']);
    expect(keysFxAlloc).not.toContainEqual(['k:orderFunding', 'k:assignments']);
    expect(keysFxAlloc).not.toContainEqual(['k:platform', 'k:claims']);

    state.fxRecords = [{ id: 'fx-settle', kind: 'settlement', lockId: 'fx-lock', receipts: [{ receiptId: receipt.id, amount: 10 }] } as any];
    const keysFxRev = erpReadKeys(state, { type: 'finance.fx.reverse', payload: { id: 'fx-settle' } } as any);
    expect(keysFxRev).toContainEqual(['k:periodCloses']);
    expect(keysFxRev).toContainEqual(['k:fxRecords', 'i:fx-lock']);
    expect(keysFxRev).toContainEqual(['k:receipts', 'i:' + receipt.id]);

    // BH-B2: finance.payment.reverse includes self payment key, credits, and claims
    state.platform.credits.push({ id: 'cr-bh2', claimId: 'cl-bh2-rev' } as any);
    state.platform.creditApplications.push({ id: 'ca-bh2', paymentId: 'pay-1', creditId: 'cr-bh2' } as any);
    const keysPayRev = erpReadKeys(state, { type: 'finance.payment.reverse', payload: { paymentId: 'pay-1' } } as any);
    expect(keysPayRev).toContainEqual(['k:periodCloses']);
    expect(keysPayRev).toContainEqual(['k:fxRevaluations']);
    expect(keysPayRev).toContainEqual(['k:payables', 'k:prepaymentMoves']);
    expect(keysPayRev).toContainEqual(['k:payments', 'i:pay-1']);
    expect(keysPayRev).toContainEqual(['k:platform', 'k:credits', 'i:cr-bh2']);
    expect(keysPayRev).toContainEqual(['k:platform', 'k:claims', 'i:cl-bh2-rev']);

    const keysWo = erpReadKeys(state, { type: 'finance.receivable.writeoff', payload: { invoiceId: invoice.id } } as any);
    expect(keysWo).toContainEqual(['k:periodCloses']);
    expect(keysWo).toContainEqual(['k:fxRevaluations']);
    if (invoice.orderId) expect(keysWo).toContainEqual(['k:orders', 'i:' + invoice.orderId]);

    const keysBc = erpReadKeys(state, { type: 'finance.receivable.bankCharge', payload: { invoiceId: invoice.id, receiptId: receipt.id } } as any);
    expect(keysBc).toContainEqual(['k:periodCloses']);
    expect(keysBc).toContainEqual(['k:fxRevaluations']);
    expect(keysBc).toContainEqual(['k:fxRecords']);

    state.exportRebate = { claims: [{ id: 'rc-1', customsId: 'cu-1', lines: [{ billId: 'bill-1' }] } as any] };
    const keysReb = erpReadKeys(state, { type: 'rebate.claim.approve', payload: { id: 'rc-1' } } as any);
    expect(keysReb).toContainEqual(['k:periodCloses']);
    expect(keysReb).toContainEqual(['k:payables', 'k:bills', 'i:bill-1']);
  });

  it('BH2-04: malformed payloads throw MistCommandError VALIDATION instead of uncaught TypeError', () => {
    const state = makeState('empty');
    const ctx: MistContext = { id: () => 'm-1', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
    state.email.accounts.push({
      id: 'acc-1', address: 'u@demo.local', displayName: '箱', kind: 'personal', ownerId: 'owner-1',
      ownerName: '管理员', memberNames: [], aliases: [], signature: '', connection: 'connected',
      lastSyncAt: null, failedFolders: [], example: false, credentialSet: true,
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'email.server.sync',
      payload: { accountId: 'acc-1', observations: [null], messages: [], folders: [], files: [] } as any,
    }, ctx)).toThrow(/格式无效/);
    expect(() => applyMistCommand(state, {
      type: 'email.server.sync',
      payload: { accountId: 'acc-1', messages: [null], folders: [], files: [] } as any,
    }, ctx)).toThrow(/格式无效/);
    expect(() => createOrderGovernance(ctx, [] as any)).toThrow(/格式无效/);
    expect(quoteCostModelVersion({ components: [null] } as any)).toBe('quote-cost-v3');
    expect(() => fabricOutcome({ widthInches: 60, limit: 24, rolls: [null] } as any)).toThrow(/格式无效/);
  });

  it('BH2-05, BH2-06 & BH2-07: enforces create/append-only JSONB LIMIT_EXCEEDED caps while keeping return/unlink paths unblocked', () => {
    const state = makeState('demo');
    const ctx: MistContext = { id: () => `cap-${Math.random().toString(36).slice(2, 8)}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };

    // BH2-06: sampleMovements cap blocks lend/move/send at 50000, but NEVER blocks return
    const sample = state.fulfillment.samples[0];
    if (sample) {
      sample.quantity = 6;
      sample.available = 5;
      sample.positions = [{ location: 'A1', available: 5 }];
      const loanId = 'loan-bh2';
      state.fulfillment.sampleMovements = Array.from({ length: 50000 }, (_, i) => ({
        id: i === 0 ? loanId : `sm-${i}`,
        sampleId: sample.id,
        kind: i === 0 ? 'lend' : 'move',
        quantity: 1,
        person: '张三',
        at: NOW,
        actor: '管理员',
      })) as any;
      expect(() => applyMistCommand(state, {
        type: 'fulfillment.samples.move',
        payload: { id: sample.id, kind: 'lend', quantity: 1, person: '李四', location: 'A1', note: '' },
      }, ctx)).toThrow(/已达上限/);
      const returned = applyMistCommand(state, {
        type: 'fulfillment.samples.move',
        payload: { id: sample.id, kind: 'return', quantity: 1, person: '张三', location: 'A1', note: '', loanId },
      }, ctx);
      expect(returned.result.id).toBeTruthy();
      // BH-B4: scrap cleanup path is also unblocked at cap
      const scrapped = applyMistCommand(returned.state, {
        type: 'fulfillment.samples.move',
        payload: { id: sample.id, kind: 'scrap', quantity: 1, person: '管理员', location: 'A1', note: '破损报废' },
      }, ctx);
      expect(scrapped.result.id).toBeTruthy();
    }

    // BH2-07: email row.links cap blocks email.link at 50, never blocks email.unlink
    const emailState = makeState('empty');
    emailState.customers.push({ id: 'c-cap', name: '客户A', code: 'CA', country: '', city: '', industry: '', owner: '管理员', ownerId: 'owner-1', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
    emailState.email.accounts.push({
      id: 'acc-cap', address: 'cap@demo.local', displayName: '箱', kind: 'personal', ownerId: 'owner-1',
      ownerName: '管理员', memberNames: [], aliases: [], signature: '', connection: 'connected',
      lastSyncAt: null, failedFolders: [], example: false, credentialSet: true,
    } as any);
    emailState.email.messages.push({
      id: 'msg-cap', accountId: 'acc-cap', folder: 'inbox', threadId: 'msg-cap',
      from: { name: 'A', address: 'a@demo.local' }, to: [], cc: [], subject: 'S', body: 'B', at: NOW,
      attachments: [], read: true, starred: false, important: false,
      category: { label: '', source: 'none', detail: '' }, extracted: [],
      links: Array.from({ length: MAX_EMAIL_LINKS_PER_MESSAGE }, (_, i) => ({ kind: 'customer', id: `c-other-${i}` })),
      followUpTaskIds: [], submissions: [], example: false,
    } as any);
    expect(() => applyMistCommand(emailState, {
      type: 'email.link',
      payload: { id: 'msg-cap', link: { kind: 'customer', id: 'c-cap' } },
    }, ctx)).toThrow(/已达上限/);
    const unlinked = applyMistCommand(emailState, {
      type: 'email.unlink',
      payload: { id: 'msg-cap', link: { kind: 'customer', id: 'c-other-0' } },
    }, ctx);
    expect(unlinked.state.email.messages[0].links).toHaveLength(MAX_EMAIL_LINKS_PER_MESSAGE - 1);

    // BH2-07: email.server.sync per-account cap blocks new message at 5000
    emailState.email.messages = Array.from({ length: MAX_EMAIL_MESSAGES_PER_ACCOUNT }, (_, i) => ({
      id: `m-${i}`, accountId: 'acc-cap', folder: 'inbox', threadId: `m-${i}`,
      from: { name: 'A', address: 'a@demo.local' }, to: [], cc: [], subject: 'S', body: 'B', at: NOW,
      attachments: [], read: true, starred: false, important: false,
      category: { label: '', source: 'none', detail: '' }, extracted: [], links: [],
      followUpTaskIds: [], submissions: [], example: false,
    })) as any;
    expect(() => applyMistCommand(emailState, {
      type: 'email.server.sync',
      payload: {
        accountId: 'acc-cap',
        messages: [{
          folder: 'inbox',
          remote: { folder: 'INBOX', uid: 999999, uidValidity: 1 },
          from: { name: 'New', address: 'new@demo.local' },
          to: [], cc: [], subject: 'New', body: 'Body', at: NOW, attachments: [],
        }],
        folders: [],
        files: [],
      } as any,
    }, ctx)).toThrow(/已达上限/);
  });

  it('BH2-08: agentGet quotation uses shared stripApprovalMarginDetails to mask trial net cost without sensitive:profit', () => {
    const state = makeState('demo');
    const q = state.market.quotations[0] as any;
    q.lines[0].pricingTrialId = 'trial-secret-1';
    q.approval = {
      id: 'ap-bh2',
      status: 'pending',
      requesterId: 'u-1',
      reviewerId: 'u-2',
      submittedAt: NOW,
      note: '按试算净成本 USD 14.80 核定',
      details: [
        { label: '试算说明', value: '试算净成本 USD 14.80，按标准执行' },
        { label: '报价总额', value: 'USD 100' },
      ],
      pricingTrialRefs: [{ trialId: 'trial-secret-1' }],
    };
    const lowActor = makeActor('u-low', ['quotations:read', 'pricing:read']);
    const view = agentGet(state, lowActor, 'quotation', q.id).data as any;
    expect(view.approval.pricingTrialRefs).toBeUndefined();
    expect(view.approval.note).not.toContain('14.80');
    expect(JSON.stringify(view.approval.details)).not.toContain('14.80');
  });
});
