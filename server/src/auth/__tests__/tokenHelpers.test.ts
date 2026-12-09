import { describe, expect, it } from 'vitest';
import { serializeAuthUser } from '../tokenHelpers';

describe('serializeAuthUser isDepartmentHead', () => {
  it('sets isDepartmentHead when primaryDepartment.headId matches user.id', () => {
    const out = serializeAuthUser(
      {
        id: 'u-fin-head',
        displayName: '苏清和',
        email: 'finance@roomtone-demo.test',
        primaryDeptId: 'dept-fin',
        primaryDepartment: { id: 'dept-fin', name: '财务部', companyId: 'c1', headId: 'u-fin-head' },
        roles: [{ roleId: 'role-finance@c1', role: { companyId: 'c1', name: '财务' }, department: { id: 'dept-fin', name: '财务部', companyId: 'c1', headId: 'u-fin-head' } }],
      },
      ['finance'],
      ['finance:read'],
      ['dept-fin'],
      { companyId: 'c1', newRoleIds: ['role-finance@c1'] },
    );
    expect(out.isDepartmentHead).toBe(true);
    expect(out.department).toBe('财务部');
  });

  it('omits isDepartmentHead when user is not the department head', () => {
    const out = serializeAuthUser(
      {
        id: 'u-staff',
        displayName: '普通财务',
        email: 'staff@roomtone-demo.test',
        primaryDeptId: 'dept-fin',
        primaryDepartment: { id: 'dept-fin', name: '财务部', companyId: 'c1', headId: 'u-fin-head' },
        roles: [{ roleId: 'role-finance@c1', role: { companyId: 'c1', name: '财务' }, department: { id: 'dept-fin', name: '财务部', companyId: 'c1', headId: 'u-fin-head' } }],
      },
      ['finance'],
      ['finance:read'],
      ['dept-fin'],
      { companyId: 'c1', newRoleIds: ['role-finance@c1'] },
    );
    expect(out.isDepartmentHead).toBeUndefined();
  });
});
