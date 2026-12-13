import { describe, expect, it } from 'vitest';
import { createMistState, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { generatedDocumentIssueProblem, prepareGeneratedSnapshot } from './mistDocumentGeneration';
import { amountInWords, generatedDocFingerprint } from './mistGeneratedDocument';
import { customerStatementContent, CUSTOMER_STATEMENT_TEMPLATE_VERSION } from './mistCustomerStatement';
import { renderGeneratedDocumentHtml } from '../templates/generatedDocument';
import { renderCustomerStatementHtml } from '../templates/customerStatement';
import { renderQuotationDocumentHtml } from '../templates/quotationDocument';
import { fixture } from '../mist/__tests__/professionalFulfillment';

const baseCompany = {
  legalName: '杭州竹语服饰有限公司',
  englishName: 'Hangzhou Bamboo Apparel Co., Ltd.',
  address: '杭州市西湖区 1 号',
  englishAddress: '1 West Lake Rd, Hangzhou',
  phone: '0571-88880000',
  email: 'doc@example.com',
  taxId: '91330100MA123456',
  customsCode: '3301960000',
  bankName: 'Bank of China Hangzhou Branch',
  bankAddress: '321 Fengqi Rd, Hangzhou, China',
  bankAccount: '3753 5832 0011',
  swift: 'BKCHCNBJ910',
  defaultCurrency: 'USD',
};

function generate(f: ReturnType<typeof fixture>, command: MistCommand, ctx: MistContext = f.context) {
  const snapshot = prepareGeneratedSnapshot(f.state, command, ctx);
  const fileId = `file-${Math.random().toString(36).slice(2)}`;
  const file = { id: fileId, name: `${snapshot.number}.pdf`, mimeType: 'application/pdf', size: 10, storageKey: `ws/${fileId}`, createdAt: ctx.now };
  const record = {
    id: `rec-${fileId}`,
    kind: snapshot.kind,
    number: snapshot.number,
    fileId,
    fileName: file.name,
    sha256: 'x',
    bytes: 10,
    templateVersion: 1,
    snapshotFingerprint: generatedDocFingerprint(snapshot),
    snapshot,
    generatedAt: ctx.now,
    generatedBy: ctx.actorName,
  };
  return { result: f.run(command, { ...ctx, generatedDocument: { requestId: 'r', record, file } } as MistContext), snapshot, fileId };
}

function readyShipment() {
  const f = fixture();
  const { productionId, purchaseId } = f.released();
  f.receiveAndComplete(productionId, purchaseId);
  const shipmentId = f.shipment(productionId);
  (f.state as MistState).settings.companyProfile = { ...baseCompany };
  return { f, shipmentId };
}

describe('Wave 32 Track 3: 对客 PDF 单证引擎全维度加固', () => {
  describe('1. PI / SC / 常规收费 CI 卖方收款银行信息', () => {
    it('优先选取同币种在用默认/首个银行账户，无则回退同币种 companyProfile 并渲染可电汇信息', () => {
      const { f, shipmentId } = readyShipment();
      f.state.bankAccounts = [];

      // 1) 无 bankAccounts 台账时，回退 companyProfile（含 bankAddress 与 SWIFT）
      for (const kind of ['PI', 'SC'] as const) {
        const snap = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: f.orderId, kind } }, f.context);
        const bankPara = snap.paragraphs.find(p => p.title?.en === 'Beneficiary bank details');
        expect(bankPara?.text).toContain('Hangzhou Bamboo Apparel Co., Ltd.');
        expect(bankPara?.text).toContain('Bank of China Hangzhou Branch');
        expect(bankPara?.text).toContain('321 Fengqi Rd, Hangzhou, China');
        expect(bankPara?.text).toContain('3753 5832 0011');
        expect(bankPara?.text).toContain('BKCHCNBJ910');
        const html = renderGeneratedDocumentHtml(snap);
        expect(html).toContain('Beneficiary bank details');
        expect(html).toContain('3753 5832 0011');
      }
      const fallbackCi = prepareGeneratedSnapshot(
        f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01' } },
        f.context,
      );
      expect(fallbackCi.paragraphs.find(p => p.title?.en === 'Beneficiary bank details')?.text).toContain('321 Fengqi Rd, Hangzhou, China');

      // 2) bankAccounts 中有已销户 USD 户、异币种 EUR 户与两个活跃 USD 户（其中 BA-002 与 companyProfile 匹配）时，优先选默认匹配户并带 SWIFT/地址
      f.state.bankAccounts = [
        { id: 'ba-closed', code: 'BA-000', name: 'Closed USD', bankName: 'Closed Bank', accountNo: '0000-CLOSED', currency: 'USD', openingDate: '2026-01-01', openingBalance: 999999, createdAt: f.context.now, actor: '财务', closed: { date: '2026-06-01', at: f.context.now, actor: '财务', reason: '已销户' } },
        { id: 'ba-eur', code: 'BA-001', name: 'EUR Primary', bankName: 'Deutsche Bank', accountNo: 'DE89-EUR-01', currency: 'EUR', openingDate: '2026-01-01', openingBalance: 555555, createdAt: f.context.now, actor: '财务' },
        { id: 'ba-usd-alt', code: 'BA-002', name: 'USD Backup', bankName: 'HSBC HK', accountNo: '808-111-222', currency: 'USD', openingDate: '2026-01-01', openingBalance: 777777, createdAt: f.context.now, actor: '财务' },
        { id: 'ba-usd-default', code: 'BA-003', name: 'USD Default', bankName: 'Bank of China Hangzhou Branch', accountNo: '375358320011', currency: 'USD', openingDate: '2026-01-01', openingBalance: 888888, createdAt: f.context.now, actor: '财务' },
      ];
      const piMatched = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: f.orderId, kind: 'PI' } }, f.context);
      const matchedText = piMatched.paragraphs.find(p => p.title?.en === 'Beneficiary bank details')?.text || '';
      expect(matchedText).toContain('375358320011');
      expect(matchedText).toContain('BKCHCNBJ910');
      expect(matchedText).toContain('321 Fengqi Rd, Hangzhou, China');
      expect(matchedText).not.toContain('0000-CLOSED');
      expect(matchedText).not.toContain('DE89-EUR-01');
      // 严禁泄露银行台账内部期初余额
      expect(renderGeneratedDocumentHtml(piMatched)).not.toContain('888888');

      // 3) 若活跃同币种账户均不匹配 companyProfile，则按 code 稳定选首个活跃户且绝不误挂别的银行的 SWIFT/地址
      f.state.bankAccounts = f.state.bankAccounts.filter(a => a.id !== 'ba-usd-default');
      const ciFirstActive = prepareGeneratedSnapshot(
        f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01' } },
        f.context,
      );
      const firstActiveText = ciFirstActive.paragraphs.find(p => p.title?.en === 'Beneficiary bank details')?.text || '';
      expect(firstActiveText).toContain('HSBC HK');
      expect(firstActiveText).toContain('808-111-222');
      expect(firstActiveText).not.toContain('BKCHCNBJ910');
      expect(firstActiveText).not.toContain('321 Fengqi Rd');
    });

    it('严守同币种与已销户防线：绝不把 USD 抬头银行误印到 EUR 单据，也不复活已销户账号', () => {
      const { f, shipmentId } = readyShipment();
      f.state.bankAccounts = [];
      const order = f.state.orders.find(o => o.id === f.orderId)!;
      order.currency = 'EUR';
      order.governance!.approvedSnapshot!.currency = 'EUR';

      // companyProfile.defaultCurrency 是 USD，EUR 订单无 EUR 账户时不跨币种错印 USD 账号
      const eurPi = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: f.orderId, kind: 'PI' } }, f.context);
      const eurCi = prepareGeneratedSnapshot(
        f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01' } },
        f.context,
      );
      expect(eurPi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);
      expect(eurCi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);

      // 切回 USD，但把与 companyProfile 同账号的 USD 户销户后，绝不借回退复活已销户账号
      order.currency = 'USD';
      order.governance!.approvedSnapshot!.currency = 'USD';
      f.state.bankAccounts = [
        { id: 'ba-usd-closed', code: 'BA-USD-1', name: 'Old USD', bankName: baseCompany.bankName, accountNo: baseCompany.bankAccount, currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, createdAt: f.context.now, actor: '财务', closed: { date: '2026-09-01', at: f.context.now, actor: '财务', reason: '更换账户' } },
      ];
      const closedPi = prepareGeneratedSnapshot(f.state, { type: 'order.document.generate', payload: { orderId: f.orderId, kind: 'PI' } }, f.context);
      expect(closedPi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);
    });

    it('不破坏 L/C 信用证、免费补发与零金额免费样 CI 语义：三者均不注入电汇收款银行', () => {
      // 1) L/C 信用证 CI
      const lcSetup = readyShipment();
      const lcOrder = lcSetup.f.state.orders.find(o => o.id === lcSetup.f.orderId)!;
      Object.assign(lcOrder.governance!.contract, { paymentMethod: 'LC', paymentNote: '100% L/C at sight', depositPercent: 0, preShipmentPercent: 0 });
      lcSetup.f.run({
        type: 'lc.save',
        payload: {
          input: {
            lcNo: 'LC-2026-99',
            orderIds: [lcOrder.id],
            issuingBank: 'HSBC London',
            availableBy: 'sight',
            currency: 'USD',
            amount: '1000',
            issueDate: '2026-10-01',
            latestShipmentDate: '2026-10-30',
            expiryDate: '2026-11-20',
            presentationDays: 15,
          },
        },
      });
      const lcCi = prepareGeneratedSnapshot(
        lcSetup.f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId: lcSetup.shipmentId, type: 'CI', orderId: lcOrder.id } },
        lcSetup.f.context,
      );
      expect(lcCi.facts.some(x => x.label.en === 'L/C no.' && x.value.includes('LC-2026-99'))).toBe(true);
      expect(lcCi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);

      // 2) 免费补发 CI
      const repSetup = readyShipment();
      const repOrder = repSetup.f.state.orders.find(o => o.id === repSetup.f.orderId)! as any;
      repOrder.replacementSource = { claimId: 'cl-1', dispositionId: 'disp-1', sourceOrderId: 'src-1' };
      const repLineId = repSetup.f.state.orderLines.find(l => l.orderId === repOrder.id)!.id;
      repSetup.f.state.fulfillment.customs.push({
        id: 'cus-rep',
        shipmentId: repSetup.shipmentId,
        code: 'CUS-REP',
        status: 'draft',
        channel: 'general',
        declarationNo: '',
        broker: '报关行',
        hsCode: '',
        origin: '中国',
        tradeMode: '无代价抵偿',
        declaredAt: '',
        clearedAt: '',
        evidence: '',
        fileIds: [],
        note: '',
        replacementReviews: [{ schemaVersion: 1, orderId: repOrder.id, lineId: repLineId, unitPrice: 10, originalDeclarationNo: 'OLD', returnReference: 'RET', taxHandling: 'OK', basis: '原出口价', fileIds: [], at: repSetup.f.context.now, actor: '单证', actorId: 'doc' }],
      } as any);
      const repCi = prepareGeneratedSnapshot(
        repSetup.f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId: repSetup.shipmentId, type: 'CI', orderId: repOrder.id } },
        repSetup.f.context,
      );
      expect(renderGeneratedDocumentHtml(repCi)).toMatch(/no charge/i);
      expect(repCi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);

      // 3) 0 元免费样 CI
      const zeroSetup = readyShipment();
      zeroSetup.f.state.orderLines[0].price = 0;
      const zeroCi = prepareGeneratedSnapshot(
        zeroSetup.f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId: zeroSetup.shipmentId, type: 'CI', orderId: zeroSetup.f.orderId, dueDate: '2026-12-01' } },
        zeroSetup.f.context,
      );
      expect(zeroCi.table!.totals!.amount).toBe('USD 0.00');
      expect(zeroCi.paragraphs.some(p => p.title?.en === 'Beneficiary bank details')).toBe(false);
    });

    it('收款银行信息变更后，禁止直接签发携带旧收款账号的 T/T CI 草稿并允许重开新版 PI', () => {
      const { f, shipmentId } = readyShipment();
      const orderCode = f.state.orders.find(o => o.id === f.orderId)!.code;
      const pi1 = generate(f, { type: 'order.document.generate', payload: { orderId: f.orderId, kind: 'PI' } });
      expect(pi1.snapshot.number).toBe(`PI-${orderCode}`);

      const ci = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01' },
      });

      // 财务变更收款账号
      f.state.settings.companyProfile!.bankAccount = '9999 8888 7777';

      // CI 签发被一致性校验拦截，必须重新生成 CI 草稿
      expect(generatedDocumentIssueProblem(f.state, f.state.fulfillment.documents.find(d => d.id === ci.result.id)!)).toBe('业务资料已更新，请重新生成CI草稿');
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: ci.result.id! } })).toThrow('重新生成CI草稿');

      // 重新生成 CI 后即可顺利签发
      const ci2 = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01' },
      });
      expect(ci2.snapshot.paragraphs.find(p => p.title?.en === 'Beneficiary bank details')?.text).toContain('9999 8888 7777');
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: ci.result.id! } })).not.toThrow();

      // PI 也可按新银行信息生成 V2
      const pi2 = generate(f, { type: 'order.document.generate', payload: { orderId: f.orderId, kind: 'PI' } });
      expect(pi2.snapshot.number).toBe(`PI-${orderCode}-V2`);
      expect(pi2.snapshot.paragraphs.find(p => p.title?.en === 'Beneficiary bank details')?.text).toContain('9999 8888 7777');
    });
  });

  describe('2. CI PDF 快照与重签一致性校验纳入 externalRef', () => {
    it('将 externalRef 写入 ciSnapshot.facts 与渲染 HTML，修改或清空后强制拦截签发直至重签刷新', () => {
      const { f, shipmentId } = readyShipment();
      const first = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01', externalRef: '  LC-INV-2026-888  ' },
      });
      const docId = first.result.id!;
      expect(first.snapshot.facts).toContainEqual({
        label: { zh: '外部发票号', en: 'External invoice no.' },
        value: 'LC-INV-2026-888',
      });
      const firstHtml = renderGeneratedDocumentHtml(first.snapshot);
      expect(firstHtml).toContain('External invoice no.');
      expect(firstHtml).toContain('LC-INV-2026-888');
      expect(f.state.fulfillment.documents.find(d => d.id === docId)!.content).toContain('外部发票号：LC-INV-2026-888');

      // 1) 未修改 externalRef 时一致性校验通过
      expect(generatedDocumentIssueProblem(f.state, f.state.fulfillment.documents.find(d => d.id === docId)!)).toBe('');

      // 2) 重开草稿但未传 externalRef 时保留原有草稿 externalRef，快照与草稿保持一致，可直接签发
      const preserved = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-02' },
      });
      expect(preserved.snapshot.facts).toContainEqual({
        label: { zh: '外部发票号', en: 'External invoice no.' },
        value: 'LC-INV-2026-888',
      });
      expect(generatedDocumentIssueProblem(f.state, f.state.fulfillment.documents.find(d => d.id === docId)!)).toBe('');

      // 3) 通过 documents.save 修改 externalRef 但未重新生成 PDF -> 拦截签发且 state 零污染
      const draft = f.state.fulfillment.documents.find(d => d.id === docId)!;
      f.run({
        type: 'fulfillment.documents.save',
        payload: {
          id: docId,
          shipmentId,
          orderId: f.orderId,
          type: 'CI',
          number: draft.number,
          externalRef: 'LC-INV-2026-999',
          title: draft.title,
          dueDate: draft.dueDate,
          content: draft.content,
          fileIds: draft.fileIds,
        },
      });
      const beforeBlocked = structuredClone(f.state);
      expect(generatedDocumentIssueProblem(f.state, f.state.fulfillment.documents.find(d => d.id === docId)!)).toBe('业务资料已更新，请重新生成CI草稿');
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: docId } })).toThrow('重新生成CI草稿');
      expect(f.state).toEqual(beforeBlocked);

      // 4) 重开刷新 PDF 后快照反映新 externalRef，签发通过并带入应收发票
      const refreshed = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-02', externalRef: 'LC-INV-2026-999' },
      });
      expect(refreshed.snapshot.facts).toContainEqual({
        label: { zh: '外部发票号', en: 'External invoice no.' },
        value: 'LC-INV-2026-999',
      });
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: docId } })).not.toThrow();
      expect(f.state.invoices.find(inv => inv.sourceDocumentId === docId)?.externalRef).toBe('LC-INV-2026-999');
    });

    it('清空草稿 externalRef 后未重生成 PDF 同样拦截签发，经空白重开清除后方可签发', () => {
      const { f, shipmentId } = readyShipment();
      const first = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01', externalRef: 'EXT-CLEAR-ME' },
      });
      const docId = first.result.id!;
      const draft = f.state.fulfillment.documents.find(d => d.id === docId)!;

      // 通过 save 清空 externalRef，但保留旧 PDF -> 拦截签发
      f.run({
        type: 'fulfillment.documents.save',
        payload: {
          id: docId,
          shipmentId,
          orderId: f.orderId,
          type: 'CI',
          number: draft.number,
          externalRef: '',
          title: draft.title,
          dueDate: draft.dueDate,
          content: draft.content,
          fileIds: draft.fileIds,
        },
      });
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: docId } })).toThrow('重新生成CI草稿');

      // 传空白重开刷新 PDF -> 快照移除外部发票号并签发成功
      const cleared = generate(f, {
        type: 'fulfillment.documents.generate',
        payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01', externalRef: '   ' },
      });
      expect(cleared.snapshot.facts.some(x => x.label.en === 'External invoice no.')).toBe(false);
      expect(() => f.run({ type: 'fulfillment.documents.issue', payload: { id: docId } })).not.toThrow();
    });
  });

  describe('3. amountInWords 大额 TRILLION 与超高额安全防 undefined', () => {
    it('支持 TRILLION 级日元/韩元/印尼盾金额并彻底杜绝 undefined', () => {
      expect(amountInWords(0, 'USD')).toBe('SAY TOTAL US DOLLARS ZERO ONLY');
      expect(amountInWords(1_000_000_000_000, 'JPY')).toBe('SAY TOTAL JAPANESE YEN ONE TRILLION ONLY');
      // 历史越界触发点 2e13（此前输出 "undefined HUNDRED BILLION"）
      expect(amountInWords(20_000_000_000_000, 'JPY')).toBe('SAY TOTAL JAPANESE YEN TWENTY TRILLION ONLY');
      expect(amountInWords(1_234_567_890_123.45, 'IDR')).toBe(
        'SAY TOTAL IDR ONE TRILLION TWO HUNDRED AND THIRTY-FOUR BILLION FIVE HUNDRED AND SIXTY-SEVEN MILLION EIGHT HUNDRED AND NINETY THOUSAND ONE HUNDRED AND TWENTY-THREE AND CENTS FORTY-FIVE ONLY',
      );
      const maxTrillion = amountInWords(999_999_999_999_999, 'KRW');
      expect(maxTrillion).toBe(
        'SAY TOTAL KRW NINE HUNDRED AND NINETY-NINE TRILLION NINE HUNDRED AND NINETY-NINE BILLION NINE HUNDRED AND NINETY-NINE MILLION NINE HUNDRED AND NINETY-NINE THOUSAND NINE HUNDRED AND NINETY-NINE ONLY',
      );
      expect(maxTrillion).not.toContain('undefined');
    });

    it('超出 1e15 - 1 及非有限数/负数提供安全回退，绝不出现 undefined 或 NaN', () => {
      for (const [value, currency, expected] of [
        [1e15, 'IDR', 'SAY TOTAL IDR 1,000,000,000,000,000.00 ONLY'],
        [999_999_999_999_999.99, 'USD', 'SAY TOTAL US DOLLARS 1,000,000,000,000,000.00 ONLY'],
        [2.5e16, 'KRW', 'SAY TOTAL KRW 25,000,000,000,000,000.00 ONLY'],
        [1e20, 'IDR', 'SAY TOTAL IDR 100,000,000,000,000,000,000.00 ONLY'],
        [Number.NaN, 'USD', 'SAY TOTAL US DOLLARS ZERO ONLY'],
        [Number.POSITIVE_INFINITY, 'JPY', 'SAY TOTAL JAPANESE YEN ZERO ONLY'],
        [-0.001, 'USD', 'SAY TOTAL US DOLLARS ZERO ONLY'],
        [-123.45, 'USD', 'SAY TOTAL US DOLLARS MINUS ONE HUNDRED AND TWENTY-THREE AND CENTS FORTY-FIVE ONLY'],
      ] as const) {
        const words = amountInWords(value, currency);
        expect(words).toBe(expected);
        expect(words).not.toMatch(/undefined|NaN|Infinity/i);
      }
    });
  });

  describe('4. A4 纵向打印 .doc-table .mono 换行防裁切与 XSS 转义', () => {
    it('customerStatement 与 quotationDocument 的 .doc-table .mono 允许断词换行且不破坏 .num 数值列', () => {
      const ctx: MistContext = { id: () => 'soa-css', now: '2026-10-20T04:00:00.000Z', actorId: 'fin', actorName: '林舒' };
      const s = createMistState(ctx, 'empty');
      s.settings.companyProfile = {
        ...baseCompany,
        bankName: 'Bank <script>alert(1)</script>',
        bankAccount: 'IBAN-SUPERLONG-00001111222233334444555566667777<img src=x onerror=1>',
        swift: 'BKCH<svg/onload=1>',
      };
      s.customers = [{ id: 'c1', code: 'C1', name: 'Buyer Co.', currency: 'USD' }] as MistState['customers'];
      s.invoices.push({
        id: 'inv-1',
        code: 'INV-EXT-SUPERLONG-2026-0000000000000001',
        orderId: '',
        customerId: 'c1',
        customer: 'Buyer Co.',
        currency: 'USD',
        amount: 500,
        open: 500,
        issuedAt: '2026-10-01',
        due: '2026-10-31',
        financeStatus: 'confirmed',
      } as any);

      const content = customerStatementContent(s, 'c1', '2026-10-20');
      expect(content.sections[0].remit).toHaveLength(1);
      const soaHtml = renderCustomerStatementHtml({
        ...content,
        statementNo: 'SOA-2026-0001',
        seq: 1,
        templateVersion: CUSTOMER_STATEMENT_TEMPLATE_VERSION,
        generatedAt: ctx.now,
        generatedBy: ctx.actorName,
        generatedById: ctx.actorId!,
      });
      expect(soaHtml).toContain(".doc-table .mono,.mono{font-family:'Bambook Document CJK',ui-monospace,Menlo,monospace;font-size:10px;overflow-wrap:anywhere;word-break:break-word}");
      expect(soaHtml).not.toMatch(/\.doc-table \.mono[^}]*white-space:\s*nowrap/);
      expect(soaHtml).toContain('.doc-table .num,.aging .num,.summary .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}');
      expect(soaHtml).not.toContain('<script>alert(1)</script>');
      expect(soaHtml).not.toContain('<img src=x');
      expect(soaHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

      const quoteHtml = renderQuotationDocumentHtml({
        code: 'QT-2026-001',
        revision: 1,
        templateVersion: 1,
        draft: false,
        date: '2026-10-20',
        validUntil: '2026-11-20',
        currency: 'USD',
        deliveryTerms: 'FOB Ningbo',
        paymentTerms: '30% T/T deposit',
        total: '1,200.00',
        note: '',
        generatedAt: ctx.now,
        generatedBy: '业务员',
        issuer: {
          legalName: baseCompany.legalName,
          englishName: baseCompany.englishName,
          address: baseCompany.address,
          englishAddress: baseCompany.englishAddress,
          phone: baseCompany.phone,
          email: baseCompany.email,
        },
        customer: { name: 'Nordic Buyer', city: 'Oslo', country: 'Norway' },
        lines: [{
          no: 1,
          lineId: 'l1',
          name: 'Merino Wool Coat',
          style: 'FW26-SUPERLONGUNBROKENSTYLECODE-0000000001<script>x</script>',
          specification: '100% Wool',
          specs: [],
          moq: '300',
          moqBelow: false,
          qty: '100',
          unit: 'pcs',
          price: '12.00',
          amount: '1,200.00',
        }],
      } as any);
      expect(quoteHtml).toContain(".doc-table .mono{font-family:'Bambook Document CJK',ui-monospace,Menlo,monospace;font-size:10px;overflow-wrap:anywhere;word-break:break-word}");
      expect(quoteHtml).not.toMatch(/\.doc-table \.mono[^}]*white-space:\s*nowrap/);
      expect(quoteHtml).toContain('.doc-table .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}');
      expect(quoteHtml).not.toContain('<script>x</script>');
      expect(quoteHtml).toContain('&lt;script&gt;x&lt;/script&gt;');
    });

    it('CI 银行字段与 externalRef 中的危险 HTML 字符均经 esc() 严格转义', () => {
      const { f, shipmentId } = readyShipment();
      f.state.settings.companyProfile = {
        ...baseCompany,
        bankName: 'BOC <script>evil()</script>',
        bankAddress: 'Addr "quote" & <b>bold</b>',
        bankAccount: '1234<img src=x onerror=alert(1)>',
        swift: 'BKCH<svg/onload=1>',
      };
      const snap = prepareGeneratedSnapshot(
        f.state,
        { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId: f.orderId, dueDate: '2026-12-01', externalRef: 'INV-<script>xss</script>' } },
        f.context,
      );
      const html = renderGeneratedDocumentHtml(snap);
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<svg/onload=1>');
      expect(html).toContain('INV-&lt;script&gt;xss&lt;/script&gt;');
      expect(html).toContain('BOC &lt;script&gt;evil()&lt;/script&gt;');
    });
  });
});
