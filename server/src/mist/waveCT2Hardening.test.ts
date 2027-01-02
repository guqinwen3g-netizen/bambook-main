import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createMistState } from '../shared/mistWorkspace';
import { projectState } from './access';
import { customerGeneratedDocumentFileIds, restrictedSensitiveFiles } from './filePrivacy';
import { mistChangeKeys } from './changeKeys';
import { agentGet, registerAgentReadCompanyBankHints, registerAgentReadHiddenPartyHints, registerAgentReadSupplierBankHints } from './agentRead';
import { runMistAssistant } from './assistant';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { quotationCostingTarget } from '../shared/mistQuotationCosting';
import { createAuthService, type TokenPayload } from '../auth/service';
import { createAdminRouter } from '../admin/route';
import { createOrganizationDepartment } from '../hr/organizationService';
import { addExistingTeamMember } from '../hr/teamMembershipService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createCrmService } from '../crm/crmService';
import { createSystemConfigService } from '../config/systemConfigService';
import { createDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { createHrService } from '../hr/hrService';
import { lockMoqBasisRows } from '../moq/moqApprovalBasis';

const SRC_DIR = path.resolve(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');

function actorWith(permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-ct2',
    displayName: '测试人',
    roles: ['staff'],
    permissions,
    departmentIds: [],
    ...extra,
  };
}

describe('Wave CT2 Backend 0-DDL Hardening (CT2-01..CT2-10)', () => {
  it('CT2-01: customerGeneratedDocumentFileIds blocks customer-bound lookbook/order/shipment PDFs without relations:read while exempting generic lookbooks & internal orders', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    state.files.push(
      { id: 'f-lb-cust-doc', name: '客户画册.pdf', mimeType: 'application/pdf', size: 101, storageKey: 'k1', createdAt: '2027-01-01' },
      { id: 'f-lb-cust-att', name: '客户附件.jpg', mimeType: 'image/jpeg', size: 102, storageKey: 'k2', createdAt: '2027-01-01' },
      { id: 'f-lb-generic-doc', name: '通用画册.pdf', mimeType: 'application/pdf', size: 103, storageKey: 'k3', createdAt: '2027-01-01' },
      { id: 'f-ord-ext-pi', name: 'SO-001-PI.pdf', mimeType: 'application/pdf', size: 104, storageKey: 'k4', createdAt: '2027-01-01' },
      { id: 'f-ord-int-doc', name: 'INT-001.pdf', mimeType: 'application/pdf', size: 105, storageKey: 'k5', createdAt: '2027-01-01' },
      { id: 'f-ship-ci', name: 'CI-001.pdf', mimeType: 'application/pdf', size: 106, storageKey: 'k6', createdAt: '2027-01-01' },
      { id: 'f-ship-raw', name: '签回CI原件.pdf', mimeType: 'application/pdf', size: 107, storageKey: 'k7', createdAt: '2027-01-01' },
      { id: 'f-quot-pdf', name: '秘密客户A-报价单.pdf', mimeType: 'application/pdf', size: 108, storageKey: 'k8', createdAt: '2027-01-01' },
    );
    state.market.lookbooks.push(
      { id: 'lb-cust', name: '客户专版', customerId: 'c1', fileIds: ['f-lb-cust-att'], documents: [{ id: 'd1', fileId: 'f-lb-cust-doc', fileName: '客户画册.pdf' }] } as any,
      { id: 'lb-gen', name: '2027通用画册', customerId: '', fileIds: [], documents: [{ id: 'd2', fileId: 'f-lb-generic-doc', fileName: '通用画册.pdf' }] } as any,
    );
    state.market.quotations.push(
      { id: 'q-ext', code: 'QT-001', customerId: 'c1', documents: [{ id: 'qd1', fileId: 'f-quot-pdf', fileName: '秘密客户A-报价单.pdf', revision: 1, snapshot: { customer: { id: 'c1', name: '秘密客户A', country: 'US', city: 'LA' }, note: '给秘密客户A' } }] } as any,
    );
    state.orders.push(
      { id: 'o-ext', code: 'SO-001', customerId: 'c1', customer: '秘密客户A', documents: [{ id: 'od1', fileId: 'f-ord-ext-pi', fileName: '秘密客户A-PI.pdf', number: 'PI-001' }] } as any,
      { id: 'o-int', code: 'INT-001', customerId: '', customer: '内部仓', governance: { contract: { kind: 'internal' } }, documents: [{ id: 'od2', fileId: 'f-ord-int-doc', fileName: 'INT-001.pdf', number: 'INT-001' }] } as any,
    );
    state.fulfillment.documents.push(
      { id: 'fd1', orderId: 'o-ext', number: 'CI-001', fileIds: ['f-ship-raw'], generated: [{ id: 'g1', fileId: 'f-ship-ci', fileName: '秘密客户A-CI.pdf', number: 'CI-001' }] } as any,
    );

    const custDocIds = customerGeneratedDocumentFileIds(state);
    expect(custDocIds.has('f-lb-cust-doc')).toBe(true);
    expect(custDocIds.has('f-lb-cust-att')).toBe(true);
    expect(custDocIds.has('f-ord-ext-pi')).toBe(true);
    expect(custDocIds.has('f-ship-ci')).toBe(true);
    expect(custDocIds.has('f-ship-raw')).toBe(true);
    expect(custDocIds.has('f-quot-pdf')).toBe(true);
    expect(custDocIds.has('f-lb-generic-doc')).toBe(false);
    expect(custDocIds.has('f-ord-int-doc')).toBe(false);

    const noRelActor = actorWith(['orders:read', 'marketing:read', 'customs:read', 'quotations:read']);
    const denied = restrictedSensitiveFiles(state, noRelActor);
    expect(denied.has('f-lb-cust-doc')).toBe(true);
    expect(denied.has('f-lb-cust-att')).toBe(true);
    expect(denied.has('f-ord-ext-pi')).toBe(true);
    expect(denied.has('f-ship-ci')).toBe(true);
    expect(denied.has('f-ship-raw')).toBe(true);
    expect(denied.has('f-quot-pdf')).toBe(true);
    expect(denied.has('f-lb-generic-doc')).toBe(false);
    expect(denied.has('f-ord-int-doc')).toBe(false);

    const withRelActor = actorWith(['relations:read', 'orders:read', 'marketing:read', 'customs:read', 'quotations:read']);
    const allowed = restrictedSensitiveFiles(state, withRelActor);
    expect(allowed.has('f-lb-cust-doc')).toBe(false);
    expect(allowed.has('f-ord-ext-pi')).toBe(false);
    expect(allowed.has('f-ship-ci')).toBe(false);
    expect(allowed.has('f-ship-raw')).toBe(false);
    expect(allowed.has('f-quot-pdf')).toBe(false);

    const { state: projected } = projectState(state, noRelActor, () => createMistState({ id: () => 'e', now: '2027-01-02T08:00:00Z', actorName: '空' }, 'empty'));
    const pCustLb = projected.market.lookbooks.find(x => x.id === 'lb-cust') as any;
    const pGenLb = projected.market.lookbooks.find(x => x.id === 'lb-gen') as any;
    const pExtOrd = projected.orders.find(x => x.id === 'o-ext') as any;
    const pIntOrd = projected.orders.find(x => x.id === 'o-int') as any;
    const pShipDoc = projected.fulfillment.documents.find(x => x.id === 'fd1') as any;
    const pQuot = projected.market.quotations.find(x => x.id === 'q-ext') as any;
    expect(pCustLb.fileIds).toEqual([]);
    expect(pCustLb.documents[0].fileId).toBe('');
    expect(pGenLb.documents[0].fileId).toBe('f-lb-generic-doc');
    expect(pExtOrd.documents[0].fileId).toBe('');
    expect(pIntOrd.documents[0].fileId).toBe('f-ord-int-doc');
    expect(pShipDoc.fileIds).toEqual([]);
    expect(pShipDoc.generated[0].fileId).toBe('');
    expect(pQuot.documents[0].fileId).toBe('');
    expect(pQuot.documents[0].fileName).not.toContain('秘密客户A');
    expect(pQuot.documents[0].snapshot.customer.name).toBe('已隐藏');
  });

  it('CT2-02: mistChangeKeys tracks payables.{allocations,bills,settlements} and emits supplierPaymentId parent keys', () => {
    const before = {
      payables: {
        allocations: [],
        bills: [],
        settlements: [],
      },
    };
    const after = {
      payables: {
        allocations: [{ id: 'al-1', billId: 'b-1', supplierPaymentId: 'sp-1' }],
        bills: [{ id: 'b-2', lines: [{ purchaseId: 'po-2', settlementId: 'st-2' }] }],
        settlements: [{ id: 'st-3', purchaseId: 'po-3' }],
      },
    };
    const keys = mistChangeKeys(before, after) ?? [];
    const serialized = new Set(keys.map(k => JSON.stringify(k)));
    expect(serialized.has(JSON.stringify(['k:payables', 'k:bills', 'i:b-1']))).toBe(true);
    expect(serialized.has(JSON.stringify(['k:payables', 'k:payments', 'i:sp-1']))).toBe(true);
    expect(serialized.has(JSON.stringify(['k:fulfillment', 'k:purchases', 'i:po-2']))).toBe(true);
    expect(serialized.has(JSON.stringify(['k:payables', 'k:settlements', 'i:st-2']))).toBe(true);
    expect(serialized.has(JSON.stringify(['k:fulfillment', 'k:purchases', 'i:po-3']))).toBe(true);
  });

  it('CT2-03 & CT2-05: agentRead merges registered supplierBankHints on projected state and closes 4 cross-permission leaks', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    // 模拟已被 aiReadView 剥离银行信息的 projected state，仅通过 registerAgentReadSupplierBankHints 注入银行提示
    registerAgentReadSupplierBankHints(state, { accountNos: ['6222021234567890'], swifts: ['BKCHCNBJ300'] });
    registerAgentReadHiddenPartyHints(state, { customerNames: ['绝密客户X'], supplierNames: ['隐藏织造厂Y'] });

    state.devs.push({
      id: 'dev-1', code: 'DEV-1', name: '样衣', factory: '隐藏织造厂Y',
      trimTasks: [{
        id: 'tt-1', supplierId: 's1', supplierName: '隐藏织造厂Y', contact: '张厂长',
        fileIds: ['trim-secret-file'], requirements: '由隐藏织造厂Y提供拉链',
        confirmed: { name: '隐藏织造厂Y专用扣', specification: '规格A', color: '黑', fileIds: ['trim-conf-file'] },
        notices: [{ id: 'n1', fileId: 'notice-file', snapshot: { supplier: '隐藏织造厂Y', contact: '张', devName: '隐藏织造厂Y款', requirements: '隐藏织造厂Y加急' } }],
      }],
    } as any);
    state.orders.push({
      id: 'o-1', code: 'SO-1', customerId: 'c1', customer: '绝密客户X',
      documents: [{ id: 'od-1', number: 'PI-1', fileId: 'bank-pdf-1', fileName: '隐藏织造厂Y-PI.pdf', externalRef: '绝密客户X-PO' }],
    } as any);
    state.fulfillment.documents.push({
      id: 'sd-1', orderId: 'o-1', number: 'CI-1', title: '单据',
      content: '汇款至 6222021234567890 / BKCHCNBJ300',
      externalRef: '隐藏织造厂Y-REF',
      generated: [{ id: 'g1', kind: 'ci', number: 'CI-1', fileId: 'ci-file-1', fileName: '隐藏织造厂Y-CI.pdf' }],
    } as any);
    state.invoices.push({
      id: 'inv-1', code: 'INV-1', customerId: 'c1', customer: '绝密客户X',
      note: '关联绝密客户X与隐藏织造厂Y',
    } as any);
    state.fulfillment.shipments.push({
      id: 'sh-1', code: 'SHP-1', customer: '绝密客户X', consignee: '隐藏织造厂Y码头',
      portOfDischarge: '隐藏织造厂Y专用港', note: '给绝密客户X和隐藏织造厂Y', state: 'planned', lines: [],
    } as any);
    state.tasks.push({
      id: 't-1', title: '核对 6222021234567890 与 BKCHCNBJ300', state: 'open',
      assigneeIds: ['u-ct2'],
    } as any);

    const limitedHuman = actorWith(['orders:read', 'products:read', 'development:read', 'customs:read', 'invoices:read', 'shipments:read', 'tasks:read']);
    const docRes = agentGet(state, limitedHuman, 'shipment_document', 'sd-1') as any;
    expect(docRes.data.content).not.toContain('6222021234567890');
    expect(docRes.data.content).not.toContain('BKCHCNBJ300');
    expect(docRes.data.generated[0].fileId).toBe('');
    expect(docRes.data.generated[0].fileName).not.toContain('隐藏织造厂Y');
    expect(docRes.data.externalRef).not.toContain('隐藏织造厂Y');

    const devRes = agentGet(state, limitedHuman, 'development', 'dev-1') as any;
    expect(devRes.data.trimTasks[0].fileIds).toEqual([]);
    expect(devRes.data.trimTasks[0].requirements).not.toContain('隐藏织造厂Y');
    expect(devRes.data.trimTasks[0].confirmed.fileIds).toEqual([]);
    expect(devRes.data.trimTasks[0].confirmed.name).not.toContain('隐藏织造厂Y');
    expect(devRes.data.trimTasks[0].notices[0].snapshot.devName).not.toContain('隐藏织造厂Y');

    const ordRes = agentGet(state, limitedHuman, 'order', 'o-1') as any;
    expect(ordRes.data.documents[0].fileId).toBe('');
    expect(ordRes.data.documents[0].fileName).not.toContain('隐藏织造厂Y');
    expect(ordRes.data.documents[0].externalRef).not.toContain('绝密客户X');

    const invRes = agentGet(state, limitedHuman, 'invoice', 'inv-1') as any;
    expect(invRes.data.note).not.toContain('绝密客户X');
    expect(invRes.data.note).not.toContain('隐藏织造厂Y');

    const shpRes = agentGet(state, limitedHuman, 'shipment', 'sh-1') as any;
    expect(shpRes.data.note).not.toContain('绝密客户X');
    expect(shpRes.data.note).not.toContain('隐藏织造厂Y');
    expect(shpRes.data.portOfDischarge).not.toContain('隐藏织造厂Y');

    const taskRes = agentGet(state, limitedHuman, 'todo_task', 't-1') as any;
    expect(taskRes.data.title).not.toContain('6222021234567890');
    expect(taskRes.data.title).not.toContain('BKCHCNBJ300');
  });

  it('CT2-04: runMistAssistant and runQuoteCostAdvisor mask supplierBankHints & full hidden counterparty hints', async () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    const actor = actorWith(['ai:chat', 'quotations:read', 'quotations:write', 'pricing:read']);
    const workspace: any = { id: 'ws-1', name: '测试公司', revision: 1, ownerId: actor.userId, state, access: { role: 'member', canManageMembers: false, hidden: [] } };

    let sentAssistantPrompt = '';
    const streamedChunks: string[] = [];
    const assistOut = await runMistAssistant(
      {
        workspace,
        actor,
        body: { message: '查看当前待办，确认是否含银行号', sourceIds: [] },
        supplierBankHints: { accountNos: ['6222029988776655'], swifts: ['ICBKCNBJSHI'] },
        hiddenPartyHints: { customerNames: ['私密买家Z'], supplierNames: ['隐藏染厂W'] },
        onDelta: (chunk) => streamedChunks.push(chunk),
      },
      {
        configured: true,
        complete: async (input) => {
          sentAssistantPrompt = JSON.stringify(input.messages);
          const reply = '数量 100000 件 HS 6205200090 给私密买家Z 账户 6222029988776655 SWIFT ICBKCNBJSHI 合作 隐藏染厂W';
          // 刻意在敏感词中间切分流式分片，验证 SSE 增量流同样脱敏且不破坏合法 6 位业务数字
          for (let i = 0; i < reply.length; i += 4) input.onDelta?.(reply.slice(i, i + 4));
          return reply;
        },
      },
    );
    const streamedText = streamedChunks.join('');
    expect(sentAssistantPrompt).not.toContain('6222029988776655');
    expect(assistOut.text).toContain('100000');
    expect(assistOut.text).toContain('6205200090');
    expect(assistOut.text).not.toContain('6222029988776655');
    expect(assistOut.text).not.toContain('ICBKCNBJSHI');
    expect(assistOut.text).not.toContain('私密买家Z');
    expect(assistOut.text).not.toContain('隐藏染厂W');
    expect(streamedText).toContain('100000');
    expect(streamedText).toContain('6205200090');
    expect(streamedText).not.toContain('6222029988776655');
    expect(streamedText).not.toContain('ICBKCNBJSHI');
    expect(streamedText).not.toContain('私密买家Z');
    expect(streamedText).not.toContain('隐藏染厂W');

    // quoteCostAdvisor consumes collectHiddenPartyNamesForActor + supplierBankHints
    const quote: any = {
      id: 'q1', code: 'Q-001', status: 'Draft', currency: 'USD', customerId: 'c1',
      deliveryTerms: 'FOB', paymentTerms: 'T/T 6222029988776655', validUntil: '2027-02-01', season: '27SS',
      lines: [{ id: 'l1', style: 'ST-1', name: '衬衫', specification: '隐藏染厂W面料', qty: 100, unit: '件', price: 10 }],
    };
    state.market.quotations.push(quote);
    const expectedTarget = quotationCostingTarget(quote, quote.lines[0], { hideTrialCost: true });
    let sentAdvisorPrompt = '';
    const advOut = await runQuoteCostAdvisor(
      {
        workspace,
        actor,
        supplierBankHints: { accountNos: ['6222029988776655'], swifts: ['ICBKCNBJSHI'] },
        hiddenPartyHints: { customerNames: ['私密买家Z'], supplierNames: ['隐藏染厂W'] },
        body: {
          quotationId: 'q1',
          lineId: 'l1',
          expectedTarget,
          expectedRevision: 1,
          consent: true,
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: '件',
            sourceSpecification: '隐藏染厂W 规格',
            supplierId: '',
            supplierPrice: '',
            sourceDate: '2027-01-02',
            sourceValidUntil: '',
            sourceTerms: 'FOB',
            basis: '联系隐藏染厂W 汇款6222029988776655 ICBKCNBJSHI 给私密买家Z',
            fileIds: [],
            components: [
              {
                kind: 'cmt',
                description: '隐藏染厂W 加工费',
                quantity: '1',
                unit: '件',
                unitPrice: '6',
                lossPercent: '0',
                basis: '隐藏染厂W',
                outsideSupplierPrice: false,
              },
            ],
            method: 'markup',
            targetPercent: '20',
            strategyBasis: '私密买家Z 目标价',
            proposedPrice: '10',
          },
        },
      },
      {
        configured: true,
        complete: async (input) => {
          sentAdvisorPrompt = JSON.stringify(input.messages);
          return JSON.stringify({
            summary: '针对私密买家Z与隐藏染厂W账户6222029988776655 ICBKCNBJSHI 的核价建议，数量100000件 HS 6205200090',
            risks: ['隐藏染厂W 账户 6222029988776655 风险'],
            questions: ['请确认私密买家Z 交期'],
            evidenceIds: ['quote-line:q1:l1'],
            strategy: null,
          });
        },
      },
    );
    expect(sentAdvisorPrompt).not.toContain('6222029988776655');
    expect(sentAdvisorPrompt).not.toContain('ICBKCNBJSHI');
    expect(sentAdvisorPrompt).not.toContain('隐藏染厂W');
    expect(sentAdvisorPrompt).not.toContain('私密买家Z');
    expect(advOut.advice.summary).toContain('100000');
    expect(advOut.advice.summary).toContain('6205200090');
    expect(advOut.advice.summary).not.toContain('6222029988776655');
    expect(advOut.advice.summary).not.toContain('ICBKCNBJSHI');
    expect(advOut.advice.summary).not.toContain('隐藏染厂W');
    expect(advOut.advice.summary).not.toContain('私密买家Z');

    // A-5: Agent actor merges registered company + supplier bank hints even when holding vouchers:read
    const agentState = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    registerAgentReadCompanyBankHints(agentState, { accountNos: ['6217001122334455'], swifts: ['CMBCCNBS'] });
    registerAgentReadSupplierBankHints(agentState, { accountNos: ['6222029988776655'], swifts: ['ICBKCNBJSHI'] });
    agentState.tasks.push({ id: 't-agent', title: '打款 6217001122334455 CMBCCNBS / 6222029988776655 ICBKCNBJSHI', state: 'open', assigneeIds: ['u-ct2'] } as any);
    const agentActor = actorWith(['orders:read', 'vouchers:read', 'invoices:write'], { actorKind: 'agent' as any });
    const agentTaskRes = agentGet(agentState, agentActor, 'todo_task', 't-agent') as any;
    expect(agentTaskRes.data.title).not.toContain('6217001122334455');
    expect(agentTaskRes.data.title).not.toContain('CMBCCNBS');
    expect(agentTaskRes.data.title).not.toContain('6222029988776655');
    expect(agentTaskRes.data.title).not.toContain('ICBKCNBJSHI');
  });

  it('CT2-06: organization, teamMembership, and admin role writes reject inactive Company with 409', async () => {
    const cid = '22222222-2222-4222-8222-222222222222';
    const txInactiveCompany: any = {
      $queryRaw: vi.fn(async () => [{ id: cid, status: 'suspended' }]),
      department: { findUnique: vi.fn(async () => ({ id: 'root', companyId: cid, parentId: null, status: 'active' })) },
      company: { findUnique: vi.fn(async () => ({ id: cid, status: 'suspended' })) },
    };
    const prismaInactive: any = { ...txInactiveCompany, $transaction: vi.fn(async (fn: any) => fn(txInactiveCompany)) };

    await expect(
      runWithCompanyContext(cid, () => createOrganizationDepartment(prismaInactive, { parentId: 'root', name: '设计部' })),
    ).rejects.toMatchObject({ status: 409, code: 'COMPANY_INACTIVE' });

    await expect(
      runWithCompanyContext(cid, () => addExistingTeamMember(prismaInactive, 'team-1', 'user-1')),
    ).rejects.toMatchObject({ status: 409, code: 'COMPANY_INACTIVE' });

    const ownerJwt = createAuthService().signToken({
      userId: 'owner-1',
      displayName: '老板',
      roles: ['owner'],
      companyId: cid,
      permissions: ['*'],
      departmentIds: [],
    } as any);
    const txAdminInactive: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: cid, status: 'suspended' })) },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'owner-1', status: 'active', deletedAt: null, platformRole: null, metadata: {} })) },
      role: { findMany: vi.fn(async () => []), create: vi.fn(async () => ({})) },
      permission: { findMany: vi.fn(async () => [{ id: 'p1', scope: 'orders:read' }]) },
    };
    const prismaAdmin: any = { ...txAdminInactive, $transaction: vi.fn(async (fn: any) => fn(txAdminInactive)) };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma: prismaAdmin }));
    const res = await request(app)
      .post('/admin/roles')
      .set('Authorization', `Bearer ${ownerJwt}`)
      .send({ name: '新建岗位', permissions: ['orders:read'] });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('COMPANY_INACTIVE');

    const orgSrc = readSrc('hr/organizationService.ts');
    expect(orgSrc).toContain('orderBy:{id:\'asc\'},take:51');
    expect(orgSrc).toContain('where: { departmentId: id, ...(companyId ? { role: { companyId } } : {}) }');
  });

  it('CT2-07: crmService & relationServiceV2 enforce lock 73, reject soft-deleted relation, remove .catch(), and bound queries', async () => {
    const txDeleted: any = {
      $executeRaw: vi.fn(async () => 0),
      relation: { findUnique: vi.fn(async () => ({ id: 'rel-del', deletedAt: new Date() })) },
    };
    const prismaDel: any = { ...txDeleted, $transaction: vi.fn(async (fn: any) => fn(txDeleted)) };
    const crm = createCrmService(prismaDel);
    await expect(
      crm.setCreditLimit('rel-del', { totalLimit: 50000, validFrom: '2027-01-02' }, 'u-1'),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });

    const crmSrc = readSrc('crm/crmService.ts');
    expect(crmSrc).not.toContain('.catch(() => undefined)');
    expect(crmSrc).toContain('where: { id: relationId, deletedAt: null }');
    expect(crmSrc).toContain('hashtextextended(${initial.relationId}, 73)');

    const relSrc = readSrc('relations/relationServiceV2.ts');
    expect(relSrc).toContain('hashtextextended(${relationId}, 73)');
    expect(relSrc).toContain('hashtextextended(${id}, 73)');
    expect(relSrc).toContain('take: 501');
    expect(relSrc).toContain('take: 1');
  });

  it('CT2-08: fabricBatchHistory & developmentVersionGate use take: 51 with 503 AUDIT_EVIDENCE_OVERFLOW', () => {
    const batchSrc = readSrc('development/fabricBatchHistory.ts');
    expect(batchSrc).not.toContain('take: 50,');
    expect(batchSrc).not.toContain('take: 50 }');
    expect(batchSrc.match(/AUDIT_EVIDENCE_OVERFLOW/g)?.length).toBeGreaterThanOrEqual(2);
    expect(batchSrc.indexOf('const matched = rows.find')).toBeLessThan(batchSrc.indexOf("code: 'AUDIT_EVIDENCE_OVERFLOW'"));

    const gateSrc = readSrc('development/developmentVersionGate.ts');
    expect(gateSrc).toContain('take: 51');
    expect(gateSrc).toContain('AUDIT_EVIDENCE_OVERFLOW');
    expect(gateSrc.indexOf('const matched = rows.find')).toBeLessThan(gateSrc.indexOf("code: 'AUDIT_EVIDENCE_OVERFLOW'"));
  });

  it('CT2-09: claimApprovalFact orders FOR UPDATE lock and moqApprovalBasis bounds & chunks IN locks', async () => {
    const claimSrc = readSrc('claims/claimApprovalFact.ts');
    expect(claimSrc).toContain('ORDER BY id ASC FOR UPDATE');
    const moqSrc = readSrc('moq/moqApprovalBasis.ts');
    expect(moqSrc).toContain('ORDER BY "productAssetId" ASC, id ASC FOR UPDATE');

    const tooManyLines = Array.from({ length: 2001 }, (_, i) => ({ productAssetId: `pa-${i}` }));
    const txOverflow = { $queryRaw: vi.fn(async () => []) };
    await expect(lockMoqBasisRows(txOverflow, tooManyLines)).rejects.toMatchObject({
      code: 'MOQ_SOURCE_UNAVAILABLE',
      statusCode: 503,
      message: 'MOQ 商品条目数量超出单次安全锁定上限',
    });
    expect(txOverflow.$queryRaw).not.toHaveBeenCalled();

    const chunkLines = Array.from({ length: 450 }, (_, i) => ({ productAssetId: `pa-${String(i).padStart(4, '0')}` }));
    const txChunk = { $queryRaw: vi.fn(async () => []) };
    await lockMoqBasisRows(txChunk, chunkLines, 'rel-1');
    // 450 / 200 = 3 chunks * 3 tables + 1 Relation lock = 10 raw lock queries
    expect(txChunk.$queryRaw).toHaveBeenCalledTimes(10);
  });

  it('CT2-10: bounded CAP+1 503 checks, tie-breakers, and chunked IN across hr/config/dict/exception/crm services', async () => {
    const cfgPrisma: any = {
      systemConfig: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `c-${i}` }))) },
    };
    await expect(createSystemConfigService(cfgPrisma).listByGroup()).rejects.toMatchObject({
      code: 'CONFIG_QUERY_CAP_EXCEEDED',
      statusCode: 503,
    });

    const dictPrisma: any = {
      dataDictionary: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ id: `d-${i}`, entries: [] }))) },
    };
    await expect(createDataDictionaryService(dictPrisma).listDictionaries()).rejects.toMatchObject({
      code: 'DICT_QUERY_CAP_EXCEEDED',
      statusCode: 503,
    });

    const hrPrisma: any = {
      attendanceRecord: {
        findMany: vi.fn(async () => Array.from({ length: 1001 }, (_, i) => ({ id: `a-${i}`, userId: `u-${i}`, date: '2027-01-02', status: 'Normal' }))),
      },
      userAccount: { findMany: vi.fn(async () => []) },
    };
    await expect(createHrService(hrPrisma).listAttendance({ month: '2027-01' })).rejects.toMatchObject({
      code: 'HR_QUERY_CAP_EXCEEDED',
      statusCode: 503,
    });

    const excSrc = readSrc('exceptions/exceptionService.ts');
    expect(excSrc.match(/orderBy:\s*\[\{\s*createdAt:\s*'desc'\s*\},\s*\{\s*id:\s*'desc'\s*\}\]/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
