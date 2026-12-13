import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import * as contract from '../shared/mistWorkspace';
import * as mistSignatures from '../shared/mistSignatures';
import { prepareGeneratedSnapshot, prepareShipmentDocumentSnapshot } from '../shared/mistDocumentGeneration';
import { mistMoneyMinor } from '../shared/mistWorkspacePure';
import { MistRepository, type MistCommandRequest } from './repository';
import { MistPrivateFiles } from './files';
import { MistApiError } from './errors';
import { buildTrimTaskNotice, renderTrimTaskNoticeHtml } from './trimTaskNoticePrint';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import { fixture } from './__tests__/professionalFulfillment';
import { TEST_SIGNATURE } from './__tests__/signature';

vi.mock('./context', () => ({ mistApprovalAuthority: async () => ({ supplier: {}, orderReviewerIds: { garment: ['owner'], fabric: ['owner'] } }) }));

const now = '2026-10-16T08:00:00.000Z';
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** 生成互相不同字节内容与不同长度的合法 PNG（便于区分每个图片是否被嵌入）。 */
function makePng(tag: string): Buffer {
  const base = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201a3b0d1c20000000049454e44ae426082',
    'hex',
  );
  return Buffer.concat([base, Buffer.from(`--${tag}--`)]);
}

const COMPANY_PROFILE = {
  legalName: '杭州竹语服饰有限公司',
  englishName: 'Hangzhou Bamboo Apparel Co., Ltd.',
  address: '杭州市西湖区 1 号',
  englishAddress: '1 West Lake Rd, Hangzhou',
  phone: '0571-88880000',
  email: 'doc@example.com',
  taxId: '91330100000000000X',
  customsCode: '3301960000',
  bankName: 'Bank of China',
  bankAccount: '1234567890',
  swift: 'BKCHCNBJ',
  defaultCurrency: 'USD',
};

const memberActor = (id: string, companyId?: string) => ({
  userId: id,
  displayName: id,
  roles: [],
  departmentIds: [],
  authorizationLoaded: true,
  permissions: [],
  ...(companyId ? { companyId } : {}),
}) as any;

const blobsIn = async (directory: string, workspaceId: string) =>
  (await readdir(path.join(directory, workspaceId)).catch(() => [] as string[])).filter(name => !name.includes('.preview-'));

const parseMoneyCents = (formatted: string): number => {
  const clean = formatted.replace(/^[A-Z]{3}\s+/, '').replace(/\s+[A-Z]{3}$/, '').replace(/,/g, '').trim();
  return mistMoneyMinor(clean);
};

describe('P1-6A: generatedDocumentImages 受限附件与电子公章越界嵌图封堵', () => {
  let directory: string;
  let db: MemoryMistDatabase;
  let files: MistPrivateFiles;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let wid: string;
  let htmls: string[];

  const renderPdf = vi.fn(async (html: string) => {
    htmls.push(html);
    const pdf = Buffer.from('%PDF-1.4\n' + digest(Buffer.from(html)) + '\n%%EOF');
    return { pdf, sha: digest(pdf), bytes: pdf.length, generatedAt: now, format: 'A4' };
  });

  const state = () => db.workspaces.get(wid).state as contract.MistState;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'w34-doc-privacy-'));
    db = new MemoryMistDatabase();
    files = new MistPrivateFiles(directory);
    auth = testAuthority();
    htmls = [];
    renderPdf.mockClear();

    auth.users.get('owner')!.permissions.push(
      'marketing:read', 'marketing:write', 'products:read', 'products:write',
      'users:write', 'customs:read', 'customs:write', 'orders:read', 'orders:write',
      'sensitive:tax_base', 'procurement:write',
    );
    auth.users.set('marketer', { active: true, permissions: ['marketing:read', 'marketing:write', 'products:read'] });
    auth.users.set('write-only', { active: true, permissions: ['marketing:write'] });

    repo = new MistRepository(db, contract, files, auth.authorize, () => new Date(now), undefined, renderPdf);
    wid = (await repo.create(testActor(), { name: '画册隐私隔离', seed: 'empty' })).id;

    const s = state();
    s.settings.companyProfile = { ...COMPANY_PROFILE };
    s.memberIds = ['marketer', 'write-only'];
    s.members = [
      { userId: 'owner', name: 'Owner' },
      { userId: 'marketer', name: 'Marketer' },
      { userId: 'write-only', name: 'WriteOnly' },
    ] as any;
    s.customers.push({
      id: 'cust-1',
      code: 'C-01',
      name: 'Nordic Buyer',
      country: 'Sweden',
      city: 'Stockholm',
      ownerId: 'owner',
      tier: 'A',
      terms: 'T/T',
      currency: 'USD',
      note: '',
    } as any);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('无权限用户生成画册 PDF 时绝不嵌入增值税专票原件、同摘要副本、采购原件或电子公章图片', async () => {
    const ordinaryBytes = makePng('ordinary-product-photo');
    const vatBytes = makePng('secret-vat-invoice-image-payload');
    const poBytes = makePng('secret-procurement-doc-image');
    const activeSealBytes = makePng('active-company-seal-png');
    const disabledSealBytes = makePng('disabled-company-seal-png');

    const ordinary = await files.write(wid, { bytes: ordinaryBytes, name: 'coat.png', mimeType: 'image/png' }, now);
    const vatOrig = await files.write(wid, { bytes: vatBytes, name: 'vat-special.png', mimeType: 'image/png' }, now);
    const vatAlias = { ...await files.write(wid, { bytes: vatBytes, name: 'reupload-vat.png', mimeType: 'image/png' }, now), uploadedBy: 'owner' };
    const poOrig = await files.write(wid, { bytes: poBytes, name: 'po-original.png', mimeType: 'image/png' }, now);
    const activeSeal = await files.write(wid, { bytes: activeSealBytes, name: 'seal-active.png', mimeType: 'image/png' }, now);
    const activeSealAlias = { ...await files.write(wid, { bytes: activeSealBytes, name: 'seal-copy.png', mimeType: 'image/png' }, now), uploadedBy: 'owner' };
    const disabledSeal = await files.write(wid, { bytes: disabledSealBytes, name: 'seal-disabled.png', mimeType: 'image/png' }, now);

    const s = state();
    s.files.push(ordinary, vatOrig, vatAlias, poOrig, activeSeal, activeSealAlias, disabledSeal);
    s.payables!.bills.push({
      id: 'bill-vat', code: 'AP-1', supplierId: 'sup-1', supplier: 'Supplier',
      invoiceType: 'vat-special', invoiceNo: 'INV-VAT', invoiceDate: '2026-10-16',
      currency: 'CNY', amount: 10000, taxAmount: 1150, taxRate: '13%',
      lines: [], terms: [], due: '2026-11-16', dueBasis: 'Contract',
      fileIds: [vatOrig.id], note: '', state: 'open', registeredAt: now, registeredBy: 'Finance',
    } as any);
    s.fulfillment.purchases.push({
      id: 'po-1', code: 'CG-1', supplierId: 'sup-1', supplier: 'Supplier',
      offlineSend: { at: now, evidence: 'sent', fileIds: [poOrig.id] },
      documents: [], amendments: [],
    } as any);
    s.seals = [
      { id: 'seal-1', name: '公章', kind: 'company', fileId: activeSeal.id, userIds: ['owner', 'marketer'], status: 'active', createdAt: now, createdBy: 'Owner', updatedAt: now },
      { id: 'seal-2', name: '旧章', kind: 'contract', fileId: disabledSeal.id, userIds: ['owner'], status: 'disabled', createdAt: now, createdBy: 'Owner', updatedAt: now, disabledAt: now, disabledBy: 'Owner', disabledReason: '换章' },
    ];
    s.market.lookbooks.push({
      id: 'lb-1',
      name: 'AW27 隐私画册',
      customerId: 'cust-1',
      productIds: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
      status: 'Prepared',
      preparedAt: now,
      fileIds: [],
      note: '',
      createdAt: now,
      updatedAt: now,
      snapshots: [
        { id: 'p1', sku: 'SKU-OK', name: '普通产品', specification: '100% Wool', imageFileId: ordinary.id },
        { id: 'p2', sku: 'SKU-VAT', name: '专票原件', specification: 'x', imageFileId: vatOrig.id },
        { id: 'p3', sku: 'SKU-VAT-ALIAS', name: '专票副本', specification: 'x', imageFileId: vatAlias.id },
        { id: 'p4', sku: 'SKU-PO', name: '采购原件', specification: 'x', imageFileId: poOrig.id },
        { id: 'p5', sku: 'SKU-SEAL', name: '启用公章', specification: 'x', imageFileId: activeSeal.id },
        { id: 'p6', sku: 'SKU-SEAL-COPY', name: '公章副本', specification: 'x', imageFileId: activeSealAlias.id },
        { id: 'p7', sku: 'SKU-SEAL-OFF', name: '停用公章', specification: 'x', imageFileId: disabledSeal.id },
      ],
    } as any);

    const readSpy = vi.spyOn(files, 'read');
    await repo.execute(memberActor('marketer'), wid, {
      requestId: 'lb-doc-marketer',
      expectedRevision: db.workspaces.get(wid).revision,
      command: { type: 'market.lookbook.document', payload: { id: 'lb-1' } },
    });

    const rendered = htmls[0];
    expect(rendered.match(/class="doc-thumb"/g)).toHaveLength(1);
    expect(rendered).toContain(ordinaryBytes.toString('base64'));
    for (const secret of [vatBytes, poBytes, activeSealBytes, disabledSealBytes]) {
      expect(rendered).not.toContain(secret.toString('base64'));
    }
    const readIds = readSpy.mock.calls.map(call => call[1].id);
    expect(readIds).toEqual([ordinary.id]);
  });

  it('即使是公司所有者 / 印章维护人与用印人，生成画册 PDF 时也绝不嵌入任何公章及其副本', async () => {
    const ordinaryBytes = makePng('owner-ordinary-photo');
    const sealBytes = makePng('owner-company-seal-secret');
    const disabledSealBytes = makePng('owner-disabled-seal-secret');

    const ordinary = await files.write(wid, { bytes: ordinaryBytes, name: 'coat.png', mimeType: 'image/png' }, now);
    const sealFile = await files.write(wid, { bytes: sealBytes, name: 'seal.png', mimeType: 'image/png' }, now);
    const sealCopy = { ...await files.write(wid, { bytes: sealBytes, name: 'seal-alias.png', mimeType: 'image/png' }, now), uploadedBy: 'owner' };
    const disabledSeal = await files.write(wid, { bytes: disabledSealBytes, name: 'old-seal.png', mimeType: 'image/png' }, now);

    const s = state();
    s.files.push(ordinary, sealFile, sealCopy, disabledSeal);
    s.seals = [
      { id: 'seal-1', name: '公司公章', kind: 'company', fileId: sealFile.id, userIds: ['owner'], status: 'active', createdAt: now, createdBy: 'Owner', updatedAt: now },
      { id: 'seal-2', name: '旧公章', kind: 'company', fileId: disabledSeal.id, userIds: ['owner'], status: 'disabled', createdAt: now, createdBy: 'Owner', updatedAt: now, disabledAt: now, disabledBy: 'Owner', disabledReason: '作废' },
    ];
    s.market.lookbooks.push({
      id: 'lb-owner',
      name: '所有者画册',
      customerId: 'cust-1',
      productIds: ['p1', 'p2', 'p3', 'p4'],
      status: 'Prepared',
      preparedAt: now,
      fileIds: [],
      note: '',
      createdAt: now,
      updatedAt: now,
      snapshots: [
        { id: 'p1', sku: 'SKU-1', name: '大衣', specification: 'Wool', imageFileId: ordinary.id },
        { id: 'p2', sku: 'SKU-2', name: '企图嵌公章', specification: 'x', imageFileId: sealFile.id },
        { id: 'p3', sku: 'SKU-3', name: '企图嵌公章副本', specification: 'x', imageFileId: sealCopy.id },
        { id: 'p4', sku: 'SKU-4', name: '企图嵌停用公章', specification: 'x', imageFileId: disabledSeal.id },
      ],
    } as any);

    // 确认 owner 自己在普通投影里确实看得到印章文件（用于设置页管理），但画册嵌图仍必须屏蔽
    const ownerView = await repo.get(testActor(), wid);
    expect(ownerView.state.files.some(f => f.id === sealFile.id)).toBe(true);

    await repo.execute(testActor(), wid, {
      requestId: 'lb-doc-owner',
      expectedRevision: db.workspaces.get(wid).revision,
      command: { type: 'market.lookbook.document', payload: { id: 'lb-owner' } },
    });

    const rendered = htmls[0];
    expect(rendered.match(/class="doc-thumb"/g)).toHaveLength(1);
    expect(rendered).toContain(ordinaryBytes.toString('base64'));
    expect(rendered).not.toContain(sealBytes.toString('base64'));
    expect(rendered).not.toContain(disabledSealBytes.toString('base64'));
  });

  it('仅有 marketing:write 而无 marketing:read 权限的账号无法通过画册 PDF 导出任何私密图片', async () => {
    const photoBytes = makePng('marketing-only-photo');
    const photo = await files.write(wid, { bytes: photoBytes, name: 'photo.png', mimeType: 'image/png' }, now);
    const s = state();
    s.files.push(photo);
    s.market.lookbooks.push({
      id: 'lb-hidden',
      name: '受限画册',
      customerId: 'cust-1',
      productIds: ['p1'],
      status: 'Prepared',
      preparedAt: now,
      fileIds: [],
      note: '',
      createdAt: now,
      updatedAt: now,
      snapshots: [{ id: 'p1', sku: 'SKU-H', name: '产品', specification: 'Spec', imageFileId: photo.id }],
    } as any);

    await repo.execute(memberActor('write-only'), wid, {
      requestId: 'lb-doc-write-only',
      expectedRevision: db.workspaces.get(wid).revision,
      command: { type: 'market.lookbook.document', payload: { id: 'lb-hidden' } },
    });

    expect(htmls[0]).not.toContain('class="doc-thumb"');
    expect(htmls[0]).not.toContain(photoBytes.toString('base64'));
  });
});

describe('P1-6B: 双文件落盘 storedBlobs 在 409 / 异常回滚时的完整孤儿清理', () => {
  let directory: string;
  let db: MemoryMistDatabase;
  let files: MistPrivateFiles;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let wid: string;
  let shipmentId: string;
  let orderId: string;

  const renderPdf = vi.fn(async (html: string) => {
    const pdf = Buffer.from('%PDF-1.4\n' + digest(Buffer.from(html)) + '\n%%EOF');
    return { pdf, sha: digest(pdf), bytes: pdf.length, generatedAt: now, format: 'A4' };
  });

  const state = () => db.workspaces.get(wid).state as contract.MistState;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'w34-stored-blobs-'));
    db = new MemoryMistDatabase();
    files = new MistPrivateFiles(directory);
    auth = testAuthority();
    renderPdf.mockClear();
    auth.users.get('owner')!.permissions.push(
      'customs:read', 'customs:write', 'shipments:read', 'orders:read', 'orders:write', 'invoices:read', 'users:write',
      'ai:chat', 'ai:write:low', 'ai:write:medium', 'ai:write:high',
    );
    repo = new MistRepository(db, contract, files, auth.authorize, () => new Date(now), undefined, renderPdf, async () => true);
    wid = (await repo.create(testActor(), { name: '双文件清理', seed: 'empty' })).id;

    const f = fixture();
    const { productionId, purchaseId } = f.released();
    f.receiveAndComplete(productionId, purchaseId);
    shipmentId = f.shipment(productionId);
    orderId = f.orderId;
    const s = f.state;
    s.settings.companyProfile = { ...COMPANY_PROFILE };
    s.members = [{ userId: 'owner', name: 'Owner' }] as any;
    db.workspaces.get(wid).state = s;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('同事务先后落盘单据 PDF 与手写签字 SVG 后触发 409 并发冲突时，两份文件全部清理且磁盘 0 孤儿残留', async () => {
    // 构造确认 Agent 提议且提议来源已过期的真实 409 路径（L2137）：
    // 先后落盘 PI 单据 PDF（L2049）与手写签字 SVG（L2117），随后命中 sourceRevision 并发冲突回滚。
    const staleRev = db.workspaces.get(wid).revision;
    const nextRev = staleRev + 1;
    state().agentProposals = [{
      id: 'prop-dual-409',
      ownerId: 'owner',
      owner: 'Owner',
      command: { type: 'order.document.generate', payload: { orderId, kind: 'PI' } },
      summary: ['生成形式发票'],
      createdAt: now,
      state: 'pending',
      sourceRevision: staleRev,
    } as any];
    db.workspaces.get(wid).revision = nextRev;
    db.receipts.set(`${wid}:mist-revision:${nextRev}`, {
      id: randomUUID(),
      workspaceId: wid,
      requestId: `mist-revision:${nextRev}`,
      actorId: 'owner',
      inputHash: 'mist-revision-change-keys:v1',
      expectedRevision: staleRev,
      result: { revision: nextRev, keys: [['k:orders', `i:${orderId}`, 'k:documents']] },
    });

    const origRequireSig = mistSignatures.mistCommandRequiresSignature;
    vi.spyOn(mistSignatures, 'mistCommandRequiresSignature').mockImplementation(cmd =>
      cmd?.type === 'order.document.generate' ? true : origRequireSig(cmd),
    );
    const writeSpy = vi.spyOn(files, 'write');
    const beforeBlobs = await blobsIn(directory, wid);

    await expect(
      repo.execute(testActor(), wid, {
        requestId: 'dual-blob-409',
        expectedRevision: nextRev,
        command: { type: 'agent.proposal.confirm', payload: { id: 'prop-dual-409' } },
        reauth: { password: 'ok' },
        signature: TEST_SIGNATURE,
      } as any),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(await blobsIn(directory, wid)).toEqual(beforeBlobs);
  });

  it('盖章签发 PDF 与手写签字 SVG 同事务写入后因回执写入失败回滚时，两份文件全部清理', async () => {
    const sealImg = await repo.upload(
      testActor(),
      wid,
      { requestId: 'up-seal', expectedRevision: db.workspaces.get(wid).revision },
      { bytes: makePng('seal-for-dual-rollback'), name: 'seal.png', mimeType: 'image/png' },
    );
    const sealFileId = String(sealImg.receipt.result.fileId || sealImg.receipt.result.id);
    const savedSeal = await repo.execute(testActor(), wid, {
      requestId: 'save-seal',
      expectedRevision: db.workspaces.get(wid).revision,
      command: { type: 'seal.save', payload: { name: '合同章', kind: 'contract', fileId: sealFileId, userIds: ['owner'] } },
    });
    const sealId = String(savedSeal.receipt.result.id);
    const gen = await repo.execute(testActor(), wid, {
      requestId: 'gen-ci',
      expectedRevision: db.workspaces.get(wid).revision,
      command: { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId, dueDate: '2026-12-01' } },
    });
    const docId = String(gen.receipt.result.id);

    const beforeBlobs = await blobsIn(directory, wid);
    const origRequireSig = mistSignatures.mistCommandRequiresSignature;
    vi.spyOn(mistSignatures, 'mistCommandRequiresSignature').mockImplementation(cmd =>
      cmd?.type === 'fulfillment.documents.issue' ? true : origRequireSig(cmd),
    );
    const writeSpy = vi.spyOn(files, 'write');
    db.failReceipt = true;

    await expect(
      repo.execute(testActor(), wid, {
        requestId: 'issue-seal-and-sign-fail',
        expectedRevision: db.workspaces.get(wid).revision,
        command: { type: 'fulfillment.documents.issue', payload: { id: docId, sealId, sealReason: '清关用印' } },
        signature: TEST_SIGNATURE,
      } as MistCommandRequest),
    ).rejects.toThrow('transaction failed');

    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(await blobsIn(directory, wid)).toEqual(beforeBlobs);
    expect(state().fulfillment.documents.find(d => d.id === docId)!.status).toBe('draft');
  });

  it('单文件清理失败时不中断其余新建文件的清理，并阻止未确认清理时的盲目重试', async () => {
    const beforeBlobs = await blobsIn(directory, wid);
    const origRequireSig = mistSignatures.mistCommandRequiresSignature;
    vi.spyOn(mistSignatures, 'mistCommandRequiresSignature').mockImplementation(cmd =>
      cmd?.type === 'order.document.generate' ? true : origRequireSig(cmd),
    );
    const writeSpy = vi.spyOn(files, 'write');

    // 拦截第一次 mistCommandReceipt.create 抛出可重试序列化失败 P2034
    const origTx = db.$transaction.bind(db);
    vi.spyOn(db, '$transaction').mockImplementation(async (run: any) => {
      return origTx(async (tx: any) => {
        const origCreate = tx.mistCommandReceipt.create;
        tx.mistCommandReceipt.create = async () => {
          throw Object.assign(new Error('serialization failure'), { code: 'P2034' });
        };
        try {
          return await run(tx);
        } finally {
          tx.mistCommandReceipt.create = origCreate;
        }
      });
    });

    const origRemove = files.remove.bind(files);
    let removeCall = 0;
    const removedIds: string[] = [];
    vi.spyOn(files, 'remove').mockImplementation(async (w, file) => {
      removeCall += 1;
      removedIds.push(file.id);
      if (removeCall === 1) throw new Error('EACCES first blob remove failed');
      return origRemove(w, file);
    });

    await expect(
      repo.execute(testActor(), wid, {
        requestId: 'partial-remove-fail',
        expectedRevision: db.workspaces.get(wid).revision,
        command: { type: 'order.document.generate', payload: { orderId, kind: 'SC' } },
        signature: TEST_SIGNATURE,
      } as MistCommandRequest),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

    // 仅执行了 1 次尝试（未在 blobSettled=false 时盲目重试），且两个新写文件都尝试了清理
    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(removedIds).toHaveLength(2);
    const firstWrittenId = (await writeSpy.mock.results[0].value).id;
    const secondWrittenId = (await writeSpy.mock.results[1].value).id;
    expect(removedIds).toEqual([firstWrittenId, secondWrittenId]);
    // 第二个文件已从磁盘成功删除，仅首个模拟 EACCES 的文件留在磁盘
    const remaining = await blobsIn(directory, wid);
    expect(remaining).not.toContain(secondWrittenId);
    expect(remaining.filter(id => !beforeBlobs.includes(id))).toEqual([firstWrittenId]);
  });

  it('可重试冲突且竞争副本已提交同 requestId 时，仅清理本尝试的双文件而不误删竞争副本已提交附件', async () => {
    const competingBlob = await files.write(wid, { bytes: Buffer.from('%PDF-1.4\ncompeting\n%%EOF'), name: 'competing.pdf', mimeType: 'application/pdf' }, now);
    const beforeBlobs = await blobsIn(directory, wid);
    const origRequireSig = mistSignatures.mistCommandRequiresSignature;
    vi.spyOn(mistSignatures, 'mistCommandRequiresSignature').mockImplementation(cmd =>
      cmd?.type === 'order.document.generate' ? true : origRequireSig(cmd),
    );
    const writeSpy = vi.spyOn(files, 'write');

    const command = { type: 'order.document.generate', payload: { orderId, kind: 'PI' } };
    const reqId = 'competing-dual-replay';
    const expectedRev = db.workspaces.get(wid).revision;

    let injected = false;
    const origTx = db.$transaction.bind(db);
    vi.spyOn(db, '$transaction').mockImplementation(async (run: any) => {
      return origTx(async (tx: any) => {
        if (!injected) {
          const origCreate = tx.mistCommandReceipt.create;
          tx.mistCommandReceipt.create = async (args: any) => {
            injected = true;
            // 在外部主库写入竞争副本的回执与持久附件，然后让本尝试以 P2034 回滚
            const liveRow = db.workspaces.get(wid);
            liveRow.state.files.push(competingBlob);
            liveRow.revision = expectedRev + 1;
            db.receipts.set(`${wid}:${reqId}`, {
              id: randomUUID(),
              workspaceId: wid,
              requestId: reqId,
              actorId: 'owner',
              inputHash: args.data.inputHash,
              expectedRevision: expectedRev,
              result: { revision: expectedRev + 1, result: { id: orderId, fileId: competingBlob.id } },
            });
            throw Object.assign(new Error('serialization failure'), { code: 'P2034' });
          };
          try {
            return await run(tx);
          } finally {
            tx.mistCommandReceipt.create = origCreate;
          }
        }
        return run(tx);
      });
    });

    const replayed = await repo.execute(testActor(), wid, {
      requestId: reqId,
      expectedRevision: expectedRev,
      command,
      signature: TEST_SIGNATURE,
    } as MistCommandRequest);

    expect(replayed.replayed).toBe(true);
    expect(replayed.receipt.result.fileId).toBe(competingBlob.id);
    expect(writeSpy).toHaveBeenCalledTimes(2);
    // 本尝试写的 2 个文件全部被删，竞争副本已提交文件完好保留
    const afterBlobs = await blobsIn(directory, wid);
    expect(afterBlobs).toEqual(beforeBlobs);
    expect(afterBlobs).toContain(competingBlob.id);
  });
});

describe('P1-7: cancelAgentTask 冲突重试轻量化（revisionOf 替代全量 get）', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  let directory: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let workspaceId: string;
  const salesActor: any = {
    userId: 'demo-sales',
    displayName: '业务员',
    roles: [],
    departmentIds: [],
    companyId,
    authorizationLoaded: true,
  };
  const makeCredential = (w: string, i: string, g: string) => [w, i, g].join('.');

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'w34-cancel-task-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    auth.users.set(salesActor.userId, { active: true, permissions: ['ai:chat', 'orders:read'] });
    db.companyMembers.push({ companyId, userId: salesActor.userId, status: 'active' });
    const s = contract.createMistState({ id: randomUUID, now, actorName: '业务员', actorId: salesActor.userId } as any, 'empty');
    workspaceId = randomUUID();
    db.workspaces.set(workspaceId, {
      id: workspaceId,
      ownerId: 'boss',
      companyId,
      slug: `company@${companyId}`,
      name: '轻量化测试公司',
      revision: 3,
      state: s,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
    repo = new MistRepository(db, contract, new MistPrivateFiles(directory), auth.authorize, () => new Date(now));
    repo.setPlatformTaskRuntime(() => true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('正常取消任务走轻量 revisionOf 而绝不调用全量 get', async () => {
    const task = await repo.assignPersonalAgentTask(
      salesActor,
      workspaceId,
      { requestId: randomUUID(), name: '检查订单', instructions: '只读核对订单。' },
      makeCredential,
    );

    const getSpy = vi.spyOn(repo, 'get');
    const revSpy = vi.spyOn(repo, 'revisionOf');
    const reqId = randomUUID();

    const res = await repo.cancelAgentTask(salesActor, workspaceId, task.id, { requestId: reqId, version: task.version });
    expect(res.replayed).toBe(false);
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(1);
    expect((await repo.getAgentTask(salesActor, workspaceId, task.id)).state).toBe('cancelled');

    // 幂等重放复用已有回执 expectedRevision，同样 0 次 get 且无需重复 revisionOf
    revSpy.mockClear();
    const replay = await repo.cancelAgentTask(salesActor, workspaceId, task.id, { requestId: reqId, version: task.version });
    expect(replay.replayed).toBe(true);
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).not.toHaveBeenCalled();
  });

  it('遭遇并发 REVISION_CONFLICT 时通过 revisionOf 刷新版本号重试最多 3 次并最终安全取消；非 REVISION_CONFLICT 错误不重试', async () => {
    const task = await repo.assignPersonalAgentTask(
      salesActor,
      workspaceId,
      { requestId: randomUUID(), name: '并发停止任务', instructions: '只读核对。' },
      makeCredential,
    );

    const getSpy = vi.spyOn(repo, 'get');
    const revSpy = vi.spyOn(repo, 'revisionOf');
    const origExecute = repo.execute.bind(repo);
    const seenRevisions: number[] = [];
    let conflicts = 0;

    vi.spyOn(repo, 'execute').mockImplementation(async (prior, wid, input) => {
      seenRevisions.push(input.expectedRevision);
      if (conflicts < 2) {
        conflicts += 1;
        // 模拟并发写入推进了工作区版本
        db.workspaces.get(wid).revision += 1;
        throw new MistApiError('REVISION_CONFLICT', '其他人已修改同一记录', 409);
      }
      return origExecute(prior, wid, input);
    });

    await repo.cancelAgentTask(salesActor, workspaceId, task.id, { requestId: randomUUID(), version: task.version });
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(3);
    expect(seenRevisions).toEqual([3, 4, 5]);
    expect((await repo.getAgentTask(salesActor, workspaceId, task.id)).state).toBe('cancelled');

    // 任务 version 过期的并发冲突不会被吞掉或盲目重试
    const task2 = await repo.assignPersonalAgentTask(
      salesActor,
      workspaceId,
      { requestId: randomUUID(), name: '版本过期测试', instructions: '只读核对。' },
      makeCredential,
    );
    vi.restoreAllMocks();
    const revSpy2 = vi.spyOn(repo, 'revisionOf');
    await expect(
      repo.cancelAgentTask(salesActor, workspaceId, task2.id, { requestId: randomUUID(), version: task2.version + 99 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(revSpy2).toHaveBeenCalledTimes(1);
    expect((await repo.getAgentTask(salesActor, workspaceId, task2.id)).state).toBe('queued');
  });

  it('连续 3 次 REVISION_CONFLICT 后不再无限循环并正确抛出 REVISION_CONFLICT', async () => {
    const task = await repo.assignPersonalAgentTask(
      salesActor,
      workspaceId,
      { requestId: randomUUID(), name: '上限重试测试', instructions: '只读核对。' },
      makeCredential,
    );

    const getSpy = vi.spyOn(repo, 'get');
    const revSpy = vi.spyOn(repo, 'revisionOf');
    vi.spyOn(repo, 'execute').mockRejectedValue(new MistApiError('REVISION_CONFLICT', '持续冲突', 409));

    await expect(
      repo.cancelAgentTask(salesActor, workspaceId, task.id, { requestId: randomUUID(), version: task.version }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(3);
  });
});

describe('P1-6C: 辅料任务通知单版式修复与 XSS 转义', () => {
  const baseSnapshot = {
    title: '辅料开发通知单',
    noticeNo: 'DEV-G-1-TL01-N01',
    devCode: 'DEV-G-1',
    devName: '羊毛双面呢大衣',
    taskId: 'trim-1',
    taskCode: 'DEV-G-1-TL01',
    supplier: '恒盛辅料厂',
    contact: '林经理 13800000000',
    quantity: '200',
    unit: '粒',
    dueDate: '2026-11-20',
    requirements: '哑光天然牛角扣 22L\n四眼镭射刻字',
    attachments: [{ fileId: 'f1', name: '01-牛角扣色卡.pdf' }, { fileId: 'f2', name: '02-刻字图纸.png' }],
    issuer: { legalName: '杭州竹语服饰有限公司', address: '杭州市西湖区 1 号', phone: '0571-88880000' },
    generatedAt: '2026-10-16T18:30:00.000Z', // 北京时间 2026-10-17 02:30
    generatedBy: '开发员张三',
  };

  it('补齐 <title>、北京时间生成日期、tbody th 对齐内边距、<ol> 左内边距与规范双栏 .doc-footer', async () => {
    let rendered = '';
    const fakePdf = Buffer.from('%PDF-1.4\ntrim-notice\n%%EOF');
    const out = await buildTrimTaskNotice(baseSnapshot, async html => {
      rendered = html;
      return { pdf: fakePdf, bytes: fakePdf.length, sha: digest(fakePdf), generatedAt: now, format: 'A4' };
    });

    expect(out.name).toBe('辅料开发通知单-DEV-G-1-TL01-N01.pdf');
    expect(rendered).toContain('<head><title>辅料开发通知单 DEV-G-1-TL01-N01</title>');
    expect(rendered).toContain('<div>生成日期：2026-10-17</div>');
    expect(rendered).toContain('2026-10-17 02:30（北京时间）');
    // tbody th 与 docPrintBase 的 tbody td 对齐（同 padding:8px 10px 与底边线、顶部对齐）
    expect(rendered).toMatch(/table\.doc-table tbody th\{[^}]*padding:8px 10px;[^}]*border-bottom:1px solid #e2e8f0;[^}]*vertical-align:top/);
    // <ol> 合理左内边距防止序号在 * { padding: 0 } 下左溢裁切
    expect(rendered).toMatch(/ol,\.trim-attachments\{[^}]*padding-left:20px/);
    expect(rendered).toContain('<ol class="trim-attachments"><li>01-牛角扣色卡.pdf</li><li>02-刻字图纸.png</li></ol>');
    // 规范的双栏 .doc-footer 职务与签字确认栏
    expect(rendered).toContain('<div class="sig-label">制单</div><div class="sig-name">开发员张三</div>');
    expect(rendered).toContain('<div class="sig-label">供应商确认（签字 / 日期）</div><div class="sig-box"></div>');
    expect(rendered).toContain('tr,.doc-footer{break-inside:avoid;page-break-inside:avoid}');

    // generatedAt 缺失或非法时安全降级，不出现 NaN / Invalid Date
    const fallbackHtml = renderTrimTaskNoticeHtml({ ...baseSnapshot, generatedAt: '' });
    expect(fallbackHtml).toContain('<div>生成日期：—</div>');
    expect(fallbackHtml).not.toMatch(/NaN|Invalid Date/);
  });

  it('所有动态字段与单号 CSS 严格执行 esc() / escapeCssString() 防 XSS 与样式闭合注入', () => {
    const xss = '</title><script>alert(1)</script><img src=x onerror="alert(2)">';
    const cssInject = 'TRM-1"}\n</style><script>alert(3)</script>';
    const html = renderTrimTaskNoticeHtml({
      ...baseSnapshot,
      title: xss,
      noticeNo: cssInject,
      devCode: '<b>DEV</b>',
      devName: 'A & "B"',
      supplier: '<svg onload=alert(4)>',
      contact: "'contact'",
      requirements: 'Line1 <script>bad()</script>',
      attachments: [{ fileId: 'f1', name: '"><script>evil()</script>.pdf' }],
      issuer: { legalName: '<h1>Company</h1>', address: '<a href=x>', phone: '123&456' },
      generatedBy: '<iframe src=x>',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('</style><script>');
    expect(html).not.toContain('</title><script>');
    expect(html).toContain('&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;iframe src=x&gt;');
    expect(html).toContain('&quot;&gt;&lt;script&gt;evil()&lt;/script&gt;.pdf');
  });
});

describe('P1-6D: 商业单据子箱号不畸变与金额整数分守恒', () => {
  function readyShipment() {
    const f = fixture();
    const { productionId, purchaseId } = f.released();
    f.receiveAndComplete(productionId, purchaseId);
    const shipmentId = f.shipment(productionId);
    f.state.settings.companyProfile = { ...COMPANY_PROFILE };
    return { f, shipmentId };
  }

  it('装箱单 cartonRanges 不把 "1-1"/"1-2" 等子箱号或含连字符箱号拼成畸变区间，同时正常合并 "CTN01".."CTN03" 与 "1".."5"', () => {
    const { f, shipmentId } = readyShipment();
    const shipLine = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!.lines[0];
    const row = (carton: string) => ({
      lineId: shipLine.lineId,
      productionId: shipLine.productionId,
      carton,
      quantity: 10,
      netWeight: 5,
      grossWeight: 6,
      volume: 0.25,
      note: '',
    });

    // 1. 子箱号与已含分隔符/层级箱号绝不畸变合并
    const unmergeable = ['1-1', '1-2', '1-3', 'CTN1-1', 'CTN1-2', 'CTN-01', 'CTN-02', '1-10', '1-11', '1~1', '1~2', '1–1', '1–2', '1/1', '1/2', '1.1', '1.2', 'CTN01', 'CTN2'];
    f.state.fulfillment.packing = unmergeable.map((carton, idx) => ({ id: `u-${idx}`, shipmentId, ...row(carton) }));
    const plUnmerged = prepareGeneratedSnapshot(
      f.state,
      { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'PL' } },
      f.context,
    );
    expect(plUnmerged.table!.rows.map(r => r.carton)).toEqual(unmergeable);
    expect(plUnmerged.table!.rows.some(r => r.carton.includes('1-1-1-2'))).toBe(false);

    // 2. 常规单前缀连续箱号（CTN01..CTN03、CTN09..CTN11、1..5）正常合并并准确汇总数量/毛净重/体积
    f.state.fulfillment.packing = [
      'CTN01', 'CTN02', 'CTN03',
      'CTN09', 'CTN10', 'CTN11',
      '1', '2', '3', '4', '5',
    ].map((carton, idx) => ({ id: `m-${idx}`, shipmentId, ...row(carton) }));
    const plMerged = prepareGeneratedSnapshot(
      f.state,
      { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'PL' } },
      f.context,
    );
    expect(plMerged.table!.rows).toHaveLength(3);
    expect(plMerged.table!.rows[0]).toMatchObject({ carton: 'CTN01-CTN03', qty: '30 件 (3 × 10)', nw: '15.00', gw: '18.00', cbm: '0.75' });
    expect(plMerged.table!.rows[1]).toMatchObject({ carton: 'CTN09-CTN11', qty: '30 件 (3 × 10)', nw: '15.00', gw: '18.00', cbm: '0.75' });
    expect(plMerged.table!.rows[2]).toMatchObject({ carton: '1-5', qty: '50 件 (5 × 10)', nw: '25.00', gw: '30.00', cbm: '1.25' });
  });

  it('CI / DFT / PI / SC 在 0.1+0.2 及多行浮点敏感场景下按整数分精确累加，严格满足行汇总 === 总金额守恒', () => {
    const { f, shipmentId } = readyShipment();
    const order = f.state.orders.find(o => o.id === f.orderId)!;
    const shipment = f.state.fulfillment.shipments.find(s => s.id === shipmentId)!;
    const baseLine = f.state.orderLines.find(l => l.orderId === order.id)!;

    // 场景 A：经典 0.1 + 0.2（JS 浮点直接相加为 0.30000000000000004）
    const lineA = { ...structuredClone(baseLine), id: 'line-01', style: 'ST-01', name: '辅料A', qty: 1, price: 0.1 };
    const lineB = { ...structuredClone(baseLine), id: 'line-02', style: 'ST-02', name: '辅料B', qty: 1, price: 0.2 };
    f.state.orderLines = [lineA, lineB];
    shipment.lines = [
      { orderId: order.id, lineId: lineA.id, productionId: 'p-01', quantity: 1 },
      { orderId: order.id, lineId: lineB.id, productionId: 'p-02', quantity: 1 },
    ];
    order.governance!.approvedSnapshot!.lines = [
      { lineId: lineA.id, style: lineA.style, name: lineA.name, qty: 1, unit: lineA.unit, price: 0.1 },
      { lineId: lineB.id, style: lineB.style, name: lineB.name, qty: 1, unit: lineB.unit, price: 0.2 },
    ] as any;

    const ciPair = prepareShipmentDocumentSnapshot(
      f.state,
      { shipmentId, type: 'CI', orderId: order.id, dueDate: '2026-12-01' },
      f.context,
    );
    expect(ciPair.total).toBe(0.3);
    expect(ciPair.snapshot.table!.rows.map(r => r.amount)).toEqual(['0.10', '0.20']);
    expect(ciPair.snapshot.table!.totals!.amount).toBe('USD 0.30');
    expect(ciPair.snapshot.amountInWords).toBe('SAY TOTAL US DOLLARS ZERO AND CENTS THIRTY ONLY');

    for (const kind of ['PI', 'SC'] as const) {
      const doc = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: order.id, kind } }, f.context);
      expect(doc.table!.rows.map(r => r.amount)).toEqual(['0.10', '0.20']);
      expect(doc.table!.totals!.amount).toBe('USD 0.30');
      expect(doc.amountInWords).toBe('SAY TOTAL US DOLLARS ZERO AND CENTS THIRTY ONLY');
    }

    // 场景 B：大批量多行浮点敏感金额（100×0.10 + 100×0.20 + 50×(3×0.07) + 33.3333×0.03 + 7×19.99）
    const specs: Array<{ qty: number; price: number }> = [
      ...Array.from({ length: 100 }, () => ({ qty: 1, price: 0.1 })),
      ...Array.from({ length: 100 }, () => ({ qty: 1, price: 0.2 })),
      ...Array.from({ length: 50 }, () => ({ qty: 3, price: 0.07 })),
      { qty: 33.3333, price: 0.03 },
      ...Array.from({ length: 7 }, () => ({ qty: 1, price: 19.99 })),
    ];
    // 理论整数分：100*10 + 100*20 + 50*21 + 100 + 7*1999 = 1000 + 2000 + 1050 + 100 + 13993 = 18143 分 = 181.43 USD
    const expectedCents = 18143;

    f.state.orderLines = specs.map((item, idx) => ({
      ...structuredClone(baseLine),
      id: `bulk-${idx}`,
      style: `ST-${idx}`,
      name: `商品-${idx}`,
      qty: item.qty,
      price: item.price,
    }));
    shipment.lines = f.state.orderLines.map((line, idx) => ({
      orderId: order.id,
      lineId: line.id,
      productionId: `prod-${idx}`,
      quantity: line.qty,
    }));
    order.governance!.approvedSnapshot!.lines = f.state.orderLines.map(line => ({
      lineId: line.id,
      style: line.style,
      name: line.name,
      qty: line.qty,
      unit: line.unit,
      price: line.price,
    })) as any;

    const ciBulk = prepareShipmentDocumentSnapshot(
      f.state,
      { shipmentId, type: 'CI', orderId: order.id, dueDate: '2026-12-01' },
      f.context,
    );
    const ciRowCentsSum = ciBulk.snapshot.table!.rows.reduce((sum, row) => sum + parseMoneyCents(row.amount), 0);
    expect(ciRowCentsSum).toBe(expectedCents);
    expect(parseMoneyCents(ciBulk.snapshot.table!.totals!.amount)).toBe(ciRowCentsSum);
    expect(ciBulk.total).toBe(181.43);

    // 签发 CI 后验证 DFT（汇票）总金额同样守恒
    f.state.fulfillment.documents.push({
      id: 'issued-ci',
      shipmentId,
      orderId: order.id,
      type: 'CI',
      number: 'CI-BULK-01',
      version: 1,
      title: 'CI',
      dueDate: '2026-12-01',
      content: '',
      fileIds: ['contract'],
      status: 'issued',
      createdAt: now,
      actor: 'ops',
    } as any);
    const dftBulk = prepareShipmentDocumentSnapshot(
      f.state,
      { shipmentId, type: 'DFT', orderId: order.id },
      f.context,
    );
    expect(dftBulk.total).toBe(181.43);
    expect(dftBulk.snapshot.facts.find(fact => fact.label.en === 'Amount')?.value).toBe('USD 181.43');

    for (const kind of ['PI', 'SC'] as const) {
      const orderDoc = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: order.id, kind } }, f.context);
      const rowCentsSum = orderDoc.table!.rows.reduce((sum, row) => sum + parseMoneyCents(row.amount), 0);
      expect(rowCentsSum).toBe(expectedCents);
      expect(parseMoneyCents(orderDoc.table!.totals!.amount)).toBe(rowCentsSum);
      expect(orderDoc.table!.totals!.amount).toBe('USD 181.43');
    }
  });
});
