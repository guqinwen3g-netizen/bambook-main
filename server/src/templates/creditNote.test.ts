import {expect,it} from 'vitest';
import {renderCreditNoteHtml} from './creditNote';
import {createCreditPrintSnapshot,type MistCreditSourceVersion} from '../shared/mistCreditDocuments';
const version:MistCreditSourceVersion={id:'v1',version:1,amount:15,currency:'USD',claimId:'case',claimCode:'CLM-2026-0001',invoiceId:'ci',invoiceCode:'CI-2026-0001',orderId:'order',orderCode:'SO-2026-0001',customerId:'customer',customerName:'Customer',orderApprovedVersion:2,lines:[{dispositionId:'d',kind:'Allowance',amount:15,currency:'USD',basis:'Approved <script>unsafe()</script> reason',requesterId:'operator',reviewerId:'reviewer',submittedAt:'2026-10-13T00:00:00Z',decidedById:'reviewer',decidedBy:'Reviewer',decidedAt:'2026-10-13T01:00:00Z',decisionNote:'Approved',approvalSnapshot:JSON.stringify({kind:'Allowance',amount:15,currency:'USD',basis:'Approved <script>unsafe()</script> reason'}),reviewFileIds:[]}],createdAt:'2026-10-13T02:00:00Z',createdById:'operator',createdBy:'Operator',reason:'Approved execution'};
const snapshot=()=>createCreditPrintSnapshot({creditId:'cn-private-id',code:'CLM-2026-0002',sourceVersion:version,issuer:{legalName:'Actual issuer',englishName:'Actual issuer',address:'Configured address',englishAddress:'',phone:'',email:'',taxId:'',customsCode:'',bankName:'',bankAccount:'',swift:'',defaultCurrency:'USD'},customer:{id:'customer',name:'Customer <img src=x>',country:'CN',city:'Shanghai'},issueDate:'2026-10-13',issuedAt:'2026-10-13T03:00:00Z',issuedById:'operator',issuedBy:'Actual Operator'});
it('renders a professional credit amount and approved references without internal UUIDs or script injection',()=>{const html=renderCreditNoteHtml(snapshot());expect(html).toContain('CREDIT NOTE');expect(html).toContain('<title>CLM-2026-0002 - Credit Note v1</title>');expect(html).toContain('tfoot{display:table-row-group}');expect(html).toContain('continuation-meta');expect(html).toContain('CLM-2026-0002');expect(html).toContain('Original invoice:');expect(html).toContain('15.00 USD');expect(html).toContain('USD FIFTEEN AND 00/100 ONLY');expect(html).toContain('Customer &lt;img src=x&gt;');expect(html).not.toContain('unsafe()');expect(html).not.toContain('<script>');expect(html).not.toContain('<img src=x>');expect(html).not.toContain('cn-private-id');expect(html).not.toContain('DRAFT - NOT ISSUED');});
it('marks draft output nonformal and preserves the signed V1 amount after a later source version',()=>{const a=snapshot(),v1=renderCreditNoteHtml(a),b=structuredClone(a);b.amount=20;b.sourceVersion=2;expect(renderCreditNoteHtml(b,{draft:true})).toContain('DRAFT - NOT ISSUED');expect(v1).toContain('15.00 USD');expect(v1).not.toContain('20.00 USD');expect(renderCreditNoteHtml(b)).toContain('20.00 USD');});

it('uses the configured English address in the international credit document',()=>{const s=snapshot();s.issuer.address='中文地址';s.issuer.englishAddress='Configured English street address';const html=renderCreditNoteHtml(s);expect(html).toContain('Configured English street address');expect(html).not.toContain('中文地址');});

it('keeps internal approval and recovery basis out of the customer-facing credit document',()=>{const s=snapshot();s.sourceLines[0].basis='INTERNAL ONLY: company absorbs the loss; no factory deduction';const html=renderCreditNoteHtml(s);expect(html).not.toContain('INTERNAL ONLY');expect(html).not.toContain('no factory deduction');expect(html).toContain('15.00 USD');expect(html).toContain('Original invoice:');});

it('enforces tabular-nums on quantity/amount columns, break-inside on say-total, and safe @page numbers',()=>{
  const s=snapshot();
  const html=renderCreditNoteHtml(s);
  expect(html).toContain('.doc-table td:last-child{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}');
  expect(html).toContain('.doc-table td:nth-child(3){white-space:nowrap;font-variant-numeric:tabular-nums}');
  expect(html).toMatch(/\.say-total\{[^}]*break-inside:avoid;page-break-inside:avoid/);
  expect(html).toContain('@page{size:A4;@bottom-right{content:"CLM-2026-0002 · " counter(page) " / " counter(pages);');

  const unsafe=snapshot();
  unsafe.code='CN-1"}\n</style><script>';
  const unsafeHtml=renderCreditNoteHtml(unsafe);
  expect(unsafeHtml).not.toContain('</style><script>');
  expect(unsafeHtml).toContain('\\22 ');
});
