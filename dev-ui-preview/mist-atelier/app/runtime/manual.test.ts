import {expect,it} from 'vitest';
import {MANUAL_ROLE_KEYS,manualUrl,normalizeManualRole,resolveManualRole} from './manual';
import {getDefaultScopeListForRole,SYSTEM_ROLE_IDS} from '../../../../server/src/_shared/rolePermissionMatrix';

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
it('appends a validated role hash for the 6 real roles and preserves legacy alias compatibility',()=>{
 expect(MANUAL_ROLE_KEYS).toEqual(['sales','sales_manager','qc','logistics','finance','admin']);
 expect(normalizeManualRole('procurement')).toBe('sales');
 expect(normalizeManualRole('production_qc')).toBe('qc');
 expect(normalizeManualRole('sales-manager')).toBe('sales_manager');
 expect(manualUrl('https://bambook.sylway.cloud/?view=orders','/','','finance')).toBe('https://bambook.sylway.cloud/manual/#role-finance');
 expect(manualUrl('https://example.com/bambook/app/','/bambook/app/','','qc')).toBe('https://example.com/bambook/app/manual/#role-qc');
 expect(manualUrl('https://example.com/bambook/app/','/bambook/app/','','sales_manager')).toBe('https://example.com/bambook/app/manual/#role-sales_manager');
 expect(manualUrl('https://example.com/bambook/app/','/bambook/app/','','production_qc' as any)).toBe('https://example.com/bambook/app/manual/#role-qc');
 expect(manualUrl('https://example.com/bambook/app/','/bambook/app/','','procurement' as any)).toBe('https://example.com/bambook/app/manual/#role-sales');
 expect(manualUrl('file:///Application/renderer/index.html','/','https://bambook.sylway.cloud/api','logistics')).toBe('https://bambook.sylway.cloud/manual/#role-logistics');
 expect(manualUrl('https://bambook.sylway.cloud/','/','',null)).toBe('https://bambook.sylway.cloud/manual/');
});
it('derives the default manual role across all 6 real roles from roles, labels, permissions and department',()=>{
 expect(resolveManualRole({roles:['finance']})).toBe('finance');
 expect(resolveManualRole({roles:['owner']})).toBe('admin');
 expect(resolveManualRole({roles:['admin']})).toBe('admin');
 expect(resolveManualRole({roleIds:['role-sales-manager@company-1']})).toBe('sales_manager');
 expect(resolveManualRole({roleLabels:[{name:'面料主管'}]})).toBe('sales_manager');
 expect(resolveManualRole({roleLabels:[{name:'成衣主管'}]})).toBe('sales_manager');
  expect(resolveManualRole({roleLabels:[{name:'部门主管'}]})).toBe('sales_manager');
  expect(resolveManualRole({roleLabels:[{name:'后勤主管'}]})).toBe('logistics');
  expect(resolveManualRole({roleLabels:[{name:'QC主管'}]})).toBe('qc');
  expect(resolveManualRole({roleLabels:[{name:'Logistics Manager'}]})).toBe('logistics');
  expect(resolveManualRole({roleLabels:[{name:'QC Manager'}]})).toBe('qc');
  expect(resolveManualRole({roles:['manager']})).toBe('sales_manager');
 expect(resolveManualRole({roleLabels:[{name:'船务单证'}]})).toBe('logistics');
 expect(resolveManualRole({roleLabels:[{name:'后勤专员'}]})).toBe('logistics');
 expect(resolveManualRole({department:'后勤部'})).toBe('logistics');
 expect(resolveManualRole({roleLabels:[{name:'大货 QC 质检'}]})).toBe('qc');
 expect(resolveManualRole({roleLabels:[{name:'检验员'}]})).toBe('qc');
 expect(resolveManualRole({roles:['merchandiser']})).toBe('sales');
 expect(resolveManualRole({roles:['account_manager']})).toBe('sales');
 expect(resolveManualRole({roles:['procurement']})).toBe('sales');
 expect(resolveManualRole({roles:['sales']})).toBe('sales');
 expect(resolveManualRole({permissions:['finance:write','orders:read']})).toBe('finance');
 expect(resolveManualRole({permissions:['vouchers:write']})).toBe('finance');
 expect(resolveManualRole({permissions:['payments:write']})).toBe('finance');
 expect(resolveManualRole({permissions:['invoices:read','vouchers:read']})).toBe('finance');
 expect(resolveManualRole({permissions:['orders:write','orders:approve:change_delivery']})).toBe('sales_manager');
 expect(resolveManualRole({permissions:['orders:write','procurement:approve']})).toBe('sales_manager');
 expect(resolveManualRole({permissions:['logistics:handle']})).toBe('logistics');
 expect(resolveManualRole({permissions:['qc:inspect']})).toBe('qc');
 // 仅含 invoices:read（如业务员查看自己订单开票状态）不得误判为 finance
 expect(resolveManualRole({permissions:['invoices:read','orders:read']})).toBe('sales');
 expect(resolveManualRole({permissions:['invoices:read']})).toBeNull();
 expect(resolveManualRole({permissions:['shipments:write']})).toBe('logistics');
 expect(resolveManualRole({permissions:['qc:write']})).toBe('qc');
 expect(resolveManualRole({permissions:['procurement:write']})).toBe('sales');
 expect(resolveManualRole({permissions:['orders:write']})).toBe('sales');
 expect(resolveManualRole({permissions:['*']})).toBe('admin');
 expect(resolveManualRole({department:'船务部'})).toBe('logistics');
 expect(resolveManualRole({roles:['viewer'],permissions:[]})).toBeNull();
 expect(resolveManualRole(null)).toBeNull();

 // Full default permission matrices for all 7 built-in roles resolve to their exact real manual role
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES)})).toBe('sales');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES_MANAGER)})).toBe('sales_manager');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.QC)})).toBe('qc');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.LOGISTICS)})).toBe('logistics');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.FINANCE)})).toBe('finance');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.ADMIN)})).toBe('admin');
 expect(resolveManualRole({permissions:getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN)})).toBe('admin');
});

it('P0-1 & P1-1: guards normalizeManualRole against non-string inputs and enforces unified priority with isDepartmentHead support', () => {
  // React SyntheticEvent-like object or arbitrary non-string must return null cleanly without throwing
  expect(normalizeManualRole({ type: 'click', nativeEvent: {} } as unknown as string)).toBeNull();
  expect(normalizeManualRole(123 as unknown as string)).toBeNull();
  expect(normalizeManualRole(true as unknown as string)).toBeNull();
  expect(normalizeManualRole(undefined)).toBeNull();
  expect(normalizeManualRole(null)).toBeNull();
  expect(manualUrl('https://bambook.sylway.cloud/', '/', '', { type: 'click' } as unknown as any)).toBe('https://bambook.sylway.cloud/manual/');

  // Unified priority: admin > finance > sales_manager > logistics > qc > sales
  expect(resolveManualRole({ roles: ['finance', 'admin'] })).toBe('admin');
  expect(resolveManualRole({ roles: ['sales_manager', 'finance'] })).toBe('finance');
  expect(resolveManualRole({ roles: ['logistics', 'sales_manager'] })).toBe('sales_manager');
  expect(resolveManualRole({ roles: ['qc', 'logistics'] })).toBe('logistics');
  expect(resolveManualRole({ roles: ['sales', 'qc'] })).toBe('qc');
  expect(resolveManualRole({ permissions: ['*', 'finance:write'] })).toBe('admin');

  // isDepartmentHead + approval scope promotes sales to sales_manager before falling back to sales
  expect(resolveManualRole({
    roles: ['sales'],
    isDepartmentHead: true,
    permissions: ['orders:write', 'orders:approve:change_delivery'],
  })).toBe('sales_manager');
  expect(resolveManualRole({
    roles: ['sales'],
    isDepartmentHead: true,
    permissions: ['procurement:approve'],
  })).toBe('sales_manager');
  // Department head on non-sales specialist roles preserves their primary role
  expect(resolveManualRole({
    roles: ['qc'],
    isDepartmentHead: true,
    permissions: ['qc:inspect', 'orders:approve:change_delivery'],
  })).toBe('qc');
  expect(resolveManualRole({
    roles: ['logistics'],
    isDepartmentHead: true,
    permissions: ['logistics:handle', 'orders:approve:change_delivery'],
  })).toBe('logistics');
  // isDepartmentHead without approval scope stays sales
  expect(resolveManualRole({
    roles: ['sales'],
    isDepartmentHead: true,
    permissions: ['orders:write'],
  })).toBe('sales');
});
