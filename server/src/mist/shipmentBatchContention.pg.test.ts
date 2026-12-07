import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as contract from '../shared/mistWorkspace';
import { MIST_READ_SECTIONS } from './access';
import {
  batchSubmit, dispatchWarehouse, factoryAllocation, receiveWarehouse,
  shipmentBatchFixture, warehouseAllocation,
} from './__tests__/shipmentBatchFixture';
import { testActor, testAuthority } from './__tests__/support';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';

/** Use only an independently provisioned PostgreSQL test database. */
const url = process.env.MIST_PG_BATCH_TEST_URL;

describe.skipIf(!url)('出运实物占用 PostgreSQL 并发', () => {
  let prisma: PrismaClient;
  let filesRoot: string;
  let repository: MistRepository;
  const workspaceIds: string[] = [];
  const owner = testActor('owner');
  const colleague = testActor('other');

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    filesRoot = await mkdtemp(path.join(tmpdir(), 'mist-batch-files-'));
    const auth = testAuthority();
    const scopes = [...new Set([
      ...MIST_READ_SECTIONS.flatMap(section => section.permissions),
      'orders:write', 'shipments:write', 'inventory:write', 'procurement:write',
    ])];
    for (const actor of [owner, colleague]) auth.users.get(actor.userId)!.permissions = scopes;
    repository = new MistRepository(prisma, contract, new MistPrivateFiles(filesRoot), auth.authorize);
  });

  afterAll(async () => {
    if (workspaceIds.length) {
      await prisma.mistCommandReceipt.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
      await prisma.mistWorkspace.deleteMany({ where: { id: { in: workspaceIds } } });
    }
    await prisma?.$disconnect();
    if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
  });

  async function seed(fixture: ReturnType<typeof shipmentBatchFixture>) {
    const created = await repository.create(owner, { name: '模拟出运并发', slug: `batch-${randomUUID()}`, seed: 'empty' });
    workspaceIds.push(created.id);
    const state = { ...fixture.state, memberIds: [colleague.userId] };
    await prisma.mistWorkspace.update({ where: { id: created.id }, data: { state: JSON.parse(JSON.stringify(state)) } });
    return created.id;
  }

  async function race(id: string, commands: [contract.MistCommand, contract.MistCommand]) {
    const actors = [owner, colleague];
    const requests = commands.map((command, index) => ({ requestId: `mock-race-${index}`, expectedRevision: 0, command }));
    const results = await Promise.allSettled(requests.map((request, index) => repository.execute(actors[index], id, request)));
    const winner = results.findIndex(result => result.status === 'fulfilled');
    const loser = 1 - winner;
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[loser]).toMatchObject({ status: 'rejected' });
    const committed = results[winner];
    if (committed.status !== 'fulfilled') throw new Error('Expected exactly one committed allocation');
    const retry = await repository.execute(actors[winner], id, requests[winner]);
    expect(retry.replayed).toBe(true);
    expect(retry.receipt).toEqual(committed.value.receipt);
    const row = await prisma.mistWorkspace.findUniqueOrThrow({ where: { id } });
    expect(row.revision).toBe(1);
    const receipts = await prisma.mistCommandReceipt.findMany({
      where: { workspaceId: id, requestId: { in: requests.map(request => request.requestId) } },
    });
    expect(receipts.map(receipt => receipt.requestId)).toEqual([requests[winner].requestId]);
    return { winner, loser, actors, state: row.state as unknown as contract.MistState };
  }

  it('同一 1100 米实收批次两人同时预留 800 米，只允许一票；实时余额再阻止重试', async () => {
    const fixture = shipmentBatchFixture(owner.userId);
    const origin = fixture.finished(2900);
    const transferId = fixture.run(dispatchWarehouse(origin.purchaseId, 1100)).id!;
    const receiptId = fixture.run(receiveWarehouse(origin.purchaseId, transferId, 1100)).id!;
    const lot = fixture.state.fulfillment.stock.find(batch => batch.receiptId === receiptId)!;
    const command = batchSubmit([warehouseAllocation(origin, lot.id, 800)]);
    const id = await seed(fixture);
    const outcome = await race(id, [command, command]);
    expect(outcome.state.fulfillment.shipments).toHaveLength(1);
    expect(outcome.state.fulfillment.shipments[0].lines[0].sources).toEqual([{ kind: 'warehouse', stockId: lot.id, quantity: 800 }]);
    await expect(repository.execute(outcome.actors[outcome.loser], id, {
      requestId: 'mock-race-latest', expectedRevision: 1, command,
    })).rejects.toMatchObject({ status: 422 });
    expect((await prisma.mistWorkspace.findUniqueOrThrow({ where: { id } })).revision).toBe(1);
  });

  it('同一 2900 米完工批次同时安排 2000 米直发和 1100 米交仓，只允许一项占用', async () => {
    const fixture = shipmentBatchFixture(owner.userId);
    const origin = fixture.finished(2900);
    const id = await seed(fixture);
    const commands = [batchSubmit([factoryAllocation(origin, 2000)]), dispatchWarehouse(origin.purchaseId, 1100)] as const;
    const outcome = await race(id, [...commands]);
    const purchase = outcome.state.fulfillment.purchases.find(row => row.id === origin.purchaseId)!;
    expect(outcome.state.fulfillment.shipments).toHaveLength(outcome.winner === 0 ? 1 : 0);
    expect(purchase.warehouseTransfers ?? []).toHaveLength(outcome.winner === 1 ? 1 : 0);
    await expect(repository.execute(outcome.actors[outcome.loser], id, {
      requestId: 'mock-origin-latest', expectedRevision: 1, command: commands[outcome.loser],
    })).rejects.toMatchObject({ status: 422 });
    expect((await prisma.mistWorkspace.findUniqueOrThrow({ where: { id } })).revision).toBe(1);
  });
});
