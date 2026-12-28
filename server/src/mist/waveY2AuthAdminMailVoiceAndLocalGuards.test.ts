import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthRouter } from '../auth/route';
import { createAuthService } from '../auth/service';
import { sessionRevocationStore } from '../auth/__tests__/sessionRevocationStore';
import { readResponseTextLimited } from '../ai/ioHelpers';
import { validConversationId, saveConversationMeta } from './agentConversations';
import { MAIL_STATE_FIELD, MAIL_STATE_HASH, rememberMailState, type MailStateRecord } from './mail/stateQueue';
import { MistMailService } from './mail/service';
import { MistMailCredentials } from './mail/credentials';
import { MailTransportError } from './mail/transport';
import { MistLocalDatabase } from './local';
import { DAILY_BRIEF_PREFIX, DAILY_BRIEF_HASH } from './dailyBrief';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';

describe('Wave Y2 backend guards (auth/me, lifecycle/assignment overrides, mail queue/deadline, ioHelpers, conversations, local DB)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
  });

  it('PATCH /api/auth/me blocks forceChangePassword and invalid company session BEFORE writing userAccount.update', async () => {
    const auth = createAuthService();
    const updateMock = vi.fn();
    const prisma: any = {
      authSessionRevocation: sessionRevocationStore(),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-force',
          email: 'u-force@example.test',
          displayName: 'Original Name',
          avatarUrl: null,
          status: 'active',
          deletedAt: null,
          platformRole: null,
          metadata: { forceChangePassword: true, forceChangeReason: 'initial' },
          roles: [],
          primaryDepartment: null,
        }),
        update: updateMock,
      },
      companyMember: { findFirst: vi.fn() },
      company: { findUnique: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma, loginRateLimit: false }));

    const token = auth.signToken({
      userId: 'u-force',
      companyId: 'comp-a',
      roles: ['sales'],
      permissions: [],
      departmentIds: [],
    });

    const resForce = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Tampered Name' });
    expect(resForce.status).toBe(403);
    expect(resForce.body.error).toBe('PASSWORD_CHANGE_REQUIRED');
    expect(updateMock).not.toHaveBeenCalled();

    // Now clear forceChangePassword, but fail company session validation (inactive membership in comp-a)
    prisma.userAccount.findUnique.mockResolvedValue({
      id: 'u-force',
      email: 'u-force@example.test',
      displayName: 'Original Name',
      avatarUrl: null,
      status: 'active',
      deletedAt: null,
      platformRole: null,
      metadata: {},
      roles: [],
      primaryDepartment: null,
    });
    prisma.companyMember.findFirst.mockResolvedValue(null);
    prisma.company.findUnique.mockResolvedValue({ id: 'comp-a', status: 'suspended' });

    const resComp = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Tampered Name 2' });
    expect([401, 403]).toContain(resComp.status);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('setCompanyAccountAccess(enabled=false) and saveCompanyAccountAssignment(jobChanged) deactivate userPermissionOverrides and team memberships', async () => {
    const overrideUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const teamMemberUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cm-1',
          companyId: 'comp-1',
          userId: 'u-1',
          status: 'active',
          company: { id: 'comp-1', seatLimit: null },
          user: { id: 'u-1', status: 'active', deletedAt: null, platformRole: null, metadata: {} },
        }),
        update: vi.fn().mockResolvedValue({}),
        count: vi.fn().mockResolvedValue(1),
      },
      employeeProfile: { findFirst: vi.fn().mockResolvedValue(null) },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: 'role-sales@comp-1', departmentId: 'dept-1', role: { id: 'role-sales@comp-1', code: 'role-sales', name: '业务员', companyId: 'comp-1' } }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: {
        findMany: vi.fn().mockResolvedValue([{ id: 'role-finance@comp-1', code: 'role-finance', name: '财务', companyId: 'comp-1' }]),
      },
      department: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue({ id: 'dept-1' }),
      },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: { updateMany: teamMemberUpdate },
      orderApprovalAuthority: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userPermissionOverrides: { updateMany: overrideUpdate },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', displayName: 'Staff', email: 's@example.test', primaryDeptId: 'dept-1', platformRole: null, deletedAt: null }),
        update: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      $transaction: async (fn: (t: any) => Promise<any>) => fn(tx),
    };

    await setCompanyAccountAccess(prisma, { companyId: 'comp-1', userId: 'u-1', actorId: 'admin-1', enabled: false });
    expect(overrideUpdate).toHaveBeenCalledWith({
      where: { companyId: 'comp-1', userId: 'u-1', isActive: true },
      data: { isActive: false },
    });
    expect(teamMemberUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'u-1', leftAt: null }),
      data: { leftAt: expect.any(Date) },
    }));

    overrideUpdate.mockClear();
    await saveCompanyAccountAssignment(prisma, {
      companyId: 'comp-1',
      userId: 'u-1',
      actorId: 'admin-1',
      roles: ['role-finance@comp-1'],
      departmentId: null,
    });
    expect(overrideUpdate).toHaveBeenCalledWith({
      where: { companyId: 'comp-1', userId: 'u-1', isActive: true },
      data: { isActive: false },
    });
  });

  it('rememberMailState rejects stale worker leaseId or non-running phase with 409 MAIL_STATE_CHANGED', async () => {
    const stored: MailStateRecord = {
      schemaVersion: 1,
      id: 'op-1',
      workspaceId: 'ws-1',
      accountId: 'acc-1',
      source: 1,
      messageId: 'msg-1',
      operation: { kind: 'flag', flag: 'read', value: true },
      phase: 'running',
      version: 2,
      leaseId: 'lease-worker-B',
      nextRunAt: Date.now() + 60_000,
      failures: 0,
      createdAt: new Date().toISOString(),
      sourceHash: 'hash-1',
      initiatorId: 'u-1',
      authority: { userId: 'u-1', roles: [], permissions: ['emails:write'], departmentIds: [] },
      authorizedAt: Date.now(),
      attempt: { id: 'att-1', origin: { folder: 'INBOX', uid: 10, uidValidity: 1 }, messageId: '<m@x>', issued: true },
    };
    const db: any = {
      mistCommandReceipt: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'row-1',
          workspaceId: 'ws-1',
          requestId: 'mist-revision:mail-state:op-1',
          actorId: 'u-1',
          inputHash: MAIL_STATE_HASH,
          result: { [MAIL_STATE_FIELD]: stored },
        }),
        updateMany: vi.fn(),
      },
    };
    const staleJob: MailStateRecord = { ...stored, leaseId: 'lease-worker-A' };
    await expect(
      rememberMailState(db, staleJob, {
        id: 'msg-1',
        expected: { folder: 'INBOX', uid: 10, uidValidity: 1 },
        remote: { folder: 'INBOX', uid: 10, uidValidity: 1 },
        folder: 'inbox',
        read: true,
        starred: false,
      }),
    ).rejects.toMatchObject({ code: 'MAIL_STATE_CHANGED', status: 409 });
    expect(db.mistCommandReceipt.updateMany).not.toHaveBeenCalled();
  });

  it('readResponseTextLimited wakes immediately when AbortSignal fires on a stalled stream', async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const body = new ReadableStream<Uint8Array>({
      start() {
        // Never enqueues or closes: simulates stalled upstream error body
      },
      cancel: cancelSpy,
    });
    const res = new Response(body, { status: 502 });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('stream-timeout')), 30);
    const t0 = Date.now();
    try {
      await expect(readResponseTextLimited(res, 1024, { signal: ac.signal, truncate: true })).rejects.toThrow('stream-timeout');
      expect(Date.now() - t0).toBeLessThan(500);
      expect(cancelSpy).toHaveBeenCalled();
    } finally {
      clearTimeout(timer);
    }
  });

  it('MistMailService.withDeadline preserves connect-stage MailTransportError instead of swallowing it as unknown', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'waveY2-mail-'));
    tempDirs.push(dir);
    const service = new MistMailService(
      {} as any,
      new MistMailCredentials(dir, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    );
    await expect(
      (service as any).withDeadline(25, (signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new MailTransportError('ETIMEDOUT', 'SMTP connect timed out', { mailStage: 'connect', mailReplied: false }));
        }, { once: true });
      })),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT', mailStage: 'connect', mailReplied: false });
  });

  it('validConversationId rejects prototype keys and saveConversationMeta refuses __proto__', async () => {
    for (const bad of ['__proto__', 'prototype', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(validConversationId(bad)).toBe(false);
    }
    expect(validConversationId('conv_12345678')).toBe(true);
    await expect(
      saveConversationMeta({} as any, { userId: 'u1', roles: [], permissions: [], departmentIds: [] }, 'ws-1', '__proto__', { title: 'x' }, Date.now()),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('MistLocalDatabase permits updating DAILY_BRIEF_PREFIX command receipts', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'waveY2-local-'));
    tempDirs.push(dir);
    const db = new MistLocalDatabase(dir);
    await db.ready;
    const reqId = `${DAILY_BRIEF_PREFIX}abc123`;
    await db.mistCommandReceipt.create({
      data: {
        id: 'r-brief-1',
        workspaceId: 'ws-local',
        requestId: reqId,
        actorId: 'u-1',
        inputHash: DAILY_BRIEF_HASH,
        expectedRevision: 0,
        result: { revision: 0, dailyBrief: { version: 1 } },
      },
    });
    const updated = await db.mistCommandReceipt.updateMany({
      where: { id: 'r-brief-1', workspaceId: 'ws-local', inputHash: DAILY_BRIEF_HASH },
      data: { result: { revision: 0, dailyBrief: { version: 2 } } },
    });
    expect(updated.count).toBe(1);
    const readBack = await db.mistCommandReceipt.findUnique({
      where: { workspaceId_requestId: { workspaceId: 'ws-local', requestId: reqId } },
    });
    expect(readBack?.result?.dailyBrief?.version).toBe(2);
    await db.$disconnect();
  });
});
