import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testActor, testAuthority, testContract } from './__tests__/support';
import { REVIEW_ESCALATION_MS, type MistReviewTask } from '../shared/mistReview';

let dir: string;
let db: MemoryMistDatabase;
let auth: ReturnType<typeof testAuthority>;
let repo: MistRepository;
let wid: string;

const baseTask = (overrides: Partial<MistReviewTask> = {}): MistReviewTask => ({
  id: 'order:order-1',
  kind: 'quotation',
  entityId: 'quote-1',
  title: '固定编号审批事项',
  requesterId: 'owner',
  reviewerIds: ['manager', 'gm'],
  status: 'pending',
  submittedAt: '2026-11-02T00:00:00.000Z',
  requiredPermission: 'approvals:write',
  target: { view: 'quotations', id: 'quote-1' },
  details: [{ label: '金额', value: '500 USD' }],
  fileIds: [],
  ...overrides,
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mist-review-escalation-'));
  db = new MemoryMistDatabase();
  auth = testAuthority();
  auth.users.set('manager', { active: true, permissions: ['approvals:write'] });
  auth.users.set('director', { active: true, permissions: ['approvals:write'] });
  auth.users.set('gm', { active: true, permissions: ['approvals:write'] });
  const contract: any = {
    ...testContract,
    getMistReviewTasks: (state: any) => state.reviewTasks || [],
  };
  repo = new MistRepository(db, contract, new MistPrivateFiles(dir), auth.authorize);
  const created = await repo.create(testActor('owner'), { name: 'Escalation Filter' });
  wid = created.id;
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe('MistRepository.listReviews reviewEscalations read-side filtering', () => {
  it('omits stale reviewEscalations from an earlier round on fixed-ID resubmission and preserves 24h overdue_escalated', async () => {
    const row = db.workspaces.get(wid);
    row.state.reviewTasks = [baseTask({ id: 'order:fixed-1', submittedAt: '2026-11-02T00:00:00.000Z' })];
    row.state.reviewerIds = ['manager', 'gm'];
    row.state.reviewEscalations = {
      'order:fixed-1': {
        reviewId: 'order:fixed-1',
        escalatedBy: 'manager',
        escalatedByName: '张主管',
        escalatedAt: '2026-11-01T02:00:00.000Z',
        reason: '上一轮已提级',
        submittedAt: '2026-11-01T00:00:00.000Z',
      },
    };

    // 1. 新轮次 24h 内：过滤失效旧提级，不误挂旧横幅；gm 处于 higher_standby，manager 可再次主动提级
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-11-02T06:00:00.000Z'));

    const gmBefore24h = await repo.listReviews(testActor('gm'));
    expect(gmBefore24h).toHaveLength(1);
    expect(gmBefore24h[0].escalation).toBeUndefined();
    expect('escalation' in gmBefore24h[0]).toBe(false);
    expect(gmBefore24h[0].queueRole).toBe('higher_standby');

    const mgrBefore24h = await repo.listReviews(testActor('manager'));
    expect(mgrBefore24h).toHaveLength(1);
    expect(mgrBefore24h[0].escalation).toBeUndefined();
    expect(mgrBefore24h[0].queueRole).toBe('primary');
    expect(mgrBefore24h[0].canEscalate).toBe(true);

    // 2. 新轮次满 24h 后：仍不透传旧提级（否则前端 !selected.escalation 为假会压制超时横幅），queueRole 正确转为 overdue_escalated
    vi.setSystemTime(Date.parse('2026-11-02T00:00:00.000Z') + REVIEW_ESCALATION_MS + 60_000);
    const gmAfter24h = await repo.listReviews(testActor('gm'));
    expect(gmAfter24h).toHaveLength(1);
    expect(gmAfter24h[0].escalation).toBeUndefined();
    expect('escalation' in gmAfter24h[0]).toBe(false);
    expect(gmAfter24h[0].queueRole).toBe('overdue_escalated');
  });

  it('omits stale escalation when multi-level approval advances to a new primary reviewer', async () => {
    const row = db.workspaces.get(wid);
    const submittedAt = '2026-11-02T00:00:00.000Z';
    row.state.reviewTasks = [
      baseTask({
        id: 'payment:req-1',
        kind: 'payment',
        entityId: 'req-1',
        reviewerIds: ['director', 'gm'],
        submittedAt,
      }),
    ];
    row.state.reviewerIds = ['director', 'gm'];
    row.state.reviewEscalations = {
      'payment:req-1': {
        reviewId: 'payment:req-1',
        escalatedBy: 'manager',
        escalatedByName: '张主管',
        escalatedAt: '2026-11-02T01:00:00.000Z',
        reason: '一级提级',
        submittedAt,
      },
    };

    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-11-02T05:00:00.000Z'));

    const gmRows = await repo.listReviews(testActor('gm'));
    expect(gmRows).toHaveLength(1);
    expect(gmRows[0].escalation).toBeUndefined();
    expect(gmRows[0].queueRole).toBe('higher_standby');

    const directorRows = await repo.listReviews(testActor('director'));
    expect(directorRows).toHaveLength(1);
    expect(directorRows[0].escalation).toBeUndefined();
    expect(directorRows[0].queueRole).toBe('primary');
    expect(directorRows[0].canEscalate).toBe(true);
  });

  it('retains active escalation for the current round and current primary reviewer', async () => {
    const row = db.workspaces.get(wid);
    const submittedAt = '2026-11-02T00:00:00.000Z';
    const activeEsc = {
      reviewId: 'order:active-1',
      escalatedBy: 'manager',
      escalatedByName: '张主管',
      escalatedAt: '2026-11-02T02:00:00.000Z',
      reason: '本轮请总经理复核',
      submittedAt,
    };
    row.state.reviewTasks = [baseTask({ id: 'order:active-1', reviewerIds: ['manager', 'gm'], submittedAt })];
    row.state.reviewerIds = ['manager', 'gm'];
    row.state.reviewEscalations = { 'order:active-1': activeEsc };

    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-11-02T03:00:00.000Z'));

    const gmRows = await repo.listReviews(testActor('gm'));
    expect(gmRows).toHaveLength(1);
    expect(gmRows[0].escalation).toEqual(activeEsc);
    expect(gmRows[0].queueRole).toBe('escalated');

    const mgrRows = await repo.listReviews(testActor('manager'));
    expect(mgrRows).toHaveLength(1);
    expect(mgrRows[0].escalation).toEqual(activeEsc);
    expect(mgrRows[0].queueRole).toBe('primary');
    expect(mgrRows[0].canEscalate).toBe(false);
  });

  it('preserves historical escalation on completed multi-level reviews while filtering stale prior-round escalations', async () => {
    const row = db.workspaces.get(wid);
    const submittedAt = '2026-11-02T00:00:00.000Z';
    const stage2Esc = {
      reviewId: 'payment:req-done',
      escalatedBy: 'director',
      escalatedByName: '财务总监',
      escalatedAt: '2026-11-02T04:00:00.000Z',
      reason: '二级终审提级给总经理',
      submittedAt,
    };
    const stalePrevRoundEsc = {
      reviewId: 'order:done-round-2',
      escalatedBy: 'manager',
      escalatedByName: '张主管',
      escalatedAt: '2026-11-01T02:00:00.000Z',
      reason: '旧轮次提级',
      submittedAt: '2026-11-01T00:00:00.000Z',
    };
    // 已审结多级付款审批在 getPayableReviews 中 reviewerIds 会恢复为完整审批链 ['manager', 'director', 'gm']
    row.state.reviewTasks = [
      baseTask({
        id: 'payment:req-done',
        kind: 'payment',
        entityId: 'req-done',
        status: 'approved',
        reviewerIds: ['manager', 'director', 'gm'],
        submittedAt,
      }),
      baseTask({
        id: 'order:done-round-2',
        kind: 'quotation',
        entityId: 'quote-2',
        status: 'approved',
        reviewerIds: ['manager', 'gm'],
        submittedAt,
      }),
    ];
    row.state.reviewerIds = ['manager', 'director', 'gm'];
    row.state.reviewEscalations = {
      'payment:req-done': stage2Esc,
      'order:done-round-2': stalePrevRoundEsc,
    };

    const gmRows = await repo.listReviews(testActor('gm'));
    const completedPayment = gmRows.find(r => r.id === 'payment:req-done');
    const completedRound2 = gmRows.find(r => r.id === 'order:done-round-2');
    expect(completedPayment?.escalation).toEqual(stage2Esc);
    expect(completedPayment?.canDecide).toBe(false);
    expect(completedRound2?.escalation).toBeUndefined();
    expect(completedRound2 && 'escalation' in completedRound2).toBe(false);
  });
});
