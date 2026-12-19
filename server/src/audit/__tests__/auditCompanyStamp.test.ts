import { describe, expect, it, vi } from 'vitest';
import { auditCompanyIdFor, installAuditCompanyStamp } from '../auditCompanyStamp';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';

const COMP_A = '11111111-1111-4111-8111-111111111111';
const COMP_B = '22222222-2222-4222-8222-222222222222';

function makeMiddleware() {
  let middleware: any;
  installAuditCompanyStamp({ $use: (fn: any) => { middleware = fn; } });
  const next = vi.fn(async (params: any) => params.args.data ?? params.args.create);
  return { middleware, next };
}

describe('auditCompanyStamp relation-style creates', () => {
  it('stamps company relation when actor connect is present and company is unset', async () => {
    const { middleware, next } = makeMiddleware();
    const data = { id: 'a1', actor: { connect: { id: 'u1' } }, action: 'test' };
    const result = await runWithCompanyContext(COMP_A, () =>
      middleware({ model: 'AuditLog', action: 'create', args: { data } }, next),
    );
    expect(result).toEqual({ ...data, company: { connect: { id: COMP_A } } });
    expect(result).not.toHaveProperty('companyId');
  });

  it('stamps upsert.create with actor connect and preserves scalar companyId for unchecked creates', async () => {
    const { middleware } = makeMiddleware();
    const next = vi.fn(async (params: any) => params.args);
    const upserted = await runWithCompanyContext(COMP_A, () =>
      middleware({
        model: 'AuditLog',
        action: 'upsert',
        args: { where: { id: 'a2' }, update: {}, create: { id: 'a2', actor: { connect: { id: 'u1' } } } },
      }, next),
    );
    expect(upserted.create).toEqual({ id: 'a2', actor: { connect: { id: 'u1' } }, company: { connect: { id: COMP_A } } });

    const scalar = await runWithCompanyContext(COMP_A, () =>
      middleware({ model: 'AuditLog', action: 'create', args: { data: { id: 'a3', actorId: 'u1' } } }, next),
    );
    expect(scalar.data).toEqual({ id: 'a3', actorId: 'u1', companyId: COMP_A });
  });

  it('skips stamping when company or companyId is explicitly set (including null)', async () => {
    const { middleware, next } = makeMiddleware();
    const withCompany = { id: 'a4', actor: { connect: { id: 'u1' } }, company: { connect: { id: COMP_B } } };
    const withNullCompanyId = { id: 'a5', actor: { connect: { id: 'u1' } }, companyId: null };
    const withCompanyId = { id: 'a6', actorId: 'u1', companyId: COMP_B };

    expect(await runWithCompanyContext(COMP_A, () =>
      middleware({ model: 'AuditLog', action: 'create', args: { data: withCompany } }, next))).toBe(withCompany);
    expect(await runWithCompanyContext(COMP_A, () =>
      middleware({ model: 'AuditLog', action: 'create', args: { data: withNullCompanyId } }, next))).toBe(withNullCompanyId);
    expect(await runWithCompanyContext(COMP_A, () =>
      middleware({ model: 'AuditLog', action: 'create', args: { data: withCompanyId } }, next))).toBe(withCompanyId);
    expect(runWithCompanyContext(COMP_A, () => auditCompanyIdFor(withCompany))).toBeUndefined();
    expect(runWithCompanyContext(COMP_A, () => auditCompanyIdFor(withNullCompanyId))).toBeUndefined();
  });
});
