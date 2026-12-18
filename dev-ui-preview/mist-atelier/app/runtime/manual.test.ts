import {expect,it} from 'vitest';
import {manualUrl,resolveManualRole} from './manual';

it('opens the same-origin manual without carrying record identifiers or credentials into its URL',()=>{
 expect(manualUrl('https://bambook.sylway.cloud/?view=orders&id=private-record','/','https://other.example/api')).toBe('https://bambook.sylway.cloud/manual/');
 expect(manualUrl('https://bambook-admin.sylway.cloud/?view=platform-admin','/')).toBe('https://bambook-admin.sylway.cloud/manual/');
});
it('retains an application mount while keeping a CDN asset base on the business origin',()=>{
 expect(manualUrl('https://example.com/bambook/app/?view=account','/bambook/app/')).toBe('https://example.com/bambook/app/manual/');
 expect(manualUrl('https://example.com/?view=account','https://cdn.example/assets/')).toBe('https://example.com/manual/');
});
it('lets packaged Electron use the active HTTP service and refuses unsafe credential-bearing endpoints',()=>{
 expect(manualUrl('file:///Application/renderer/index.html','/','https://bambook.sylway.cloud/api')).toBe('https://bambook.sylway.cloud/manual/');
 for(const unsafe of ['javascript:void(0)','file:///private/data','https://secret:password@example.com/api','/api'])expect(manualUrl('file:///Application/renderer/index.html','/',unsafe)).toBe('https://bambook.sylway.cloud/manual/');
});
it('appends a validated role hash when a known manual role is provided',()=>{
 expect(manualUrl('https://bambook.sylway.cloud/?view=orders','/','','finance')).toBe('https://bambook.sylway.cloud/manual/#role-finance');
 expect(manualUrl('https://example.com/bambook/app/','/bambook/app/','','production_qc')).toBe('https://example.com/bambook/app/manual/#role-production_qc');
 expect(manualUrl('file:///Application/renderer/index.html','/','https://bambook.sylway.cloud/api','logistics')).toBe('https://bambook.sylway.cloud/manual/#role-logistics');
 expect(manualUrl('https://bambook.sylway.cloud/','/','',null)).toBe('https://bambook.sylway.cloud/manual/');
});
it('derives the default manual role from user roles, role labels, permissions and department',()=>{
 expect(resolveManualRole({roles:['finance']})).toBe('finance');
 expect(resolveManualRole({roles:['owner']})).toBe('admin');
 expect(resolveManualRole({roles:['admin']})).toBe('admin');
 expect(resolveManualRole({roleLabels:[{name:'船务单证'}]})).toBe('logistics');
 expect(resolveManualRole({roleLabels:[{name:'后勤专员'}]})).toBe('logistics');
 expect(resolveManualRole({department:'后勤部'})).toBe('logistics');
 expect(resolveManualRole({roleLabels:[{name:'大货 QC 质检'}]})).toBe('production_qc');
 // P1-5: merchandiser 与系统「业务员」定义一致，归入 sales；采购跟单由 procurement / 采购 标识
 expect(resolveManualRole({roles:['merchandiser']})).toBe('sales');
 expect(resolveManualRole({roles:['procurement']})).toBe('procurement');
 expect(resolveManualRole({roles:['sales']})).toBe('sales');
 expect(resolveManualRole({permissions:['finance:write','orders:read']})).toBe('finance');
 expect(resolveManualRole({permissions:['vouchers:write']})).toBe('finance');
 expect(resolveManualRole({permissions:['payments:write']})).toBe('finance');
 expect(resolveManualRole({permissions:['invoices:read','vouchers:read']})).toBe('finance');
 // 仅含 invoices:read（如业务员查看自己订单开票状态）不得误判为 finance
 expect(resolveManualRole({permissions:['invoices:read','orders:read']})).toBe('sales');
 expect(resolveManualRole({permissions:['invoices:read']})).toBeNull();
 expect(resolveManualRole({permissions:['shipments:write']})).toBe('logistics');
 expect(resolveManualRole({permissions:['qc:write']})).toBe('production_qc');
 expect(resolveManualRole({permissions:['procurement:write']})).toBe('procurement');
 expect(resolveManualRole({permissions:['orders:write']})).toBe('sales');
 expect(resolveManualRole({permissions:['*']})).toBe('admin');
 expect(resolveManualRole({department:'船务部'})).toBe('logistics');
 expect(resolveManualRole({roles:['viewer'],permissions:[]})).toBeNull();
 expect(resolveManualRole(null)).toBeNull();
});
