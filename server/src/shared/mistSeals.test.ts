import { describe, expect, it } from 'vitest';
import { createMistState, type MistContext } from './mistWorkspace';
import { applySealCommand, isValidSealPngBytes, projectSeals, sealImageAllowed, type MistSeal } from './mistSeals';

describe('electronic seal image access revocation on disable (P1-7)', () => {
  it('revokes seal image read access from designated users once disabled while keeping maintainer access', () => {
    let seq = 0;
    const ctx: MistContext = {
      id: () => `seal-${++seq}`,
      now: '2026-12-10T06:00:00Z',
      actorId: 'admin',
      actorName: '公司管理员',
      members: [
        { id: 'admin', name: '公司管理员', active: true, groups: ['fabric', 'garment'] },
        { id: 'clerk', name: '用印专员', active: true, groups: ['garment'] },
        { id: 'other', name: '普通员工', active: true, groups: ['garment'] },
      ],
    };
    const root = createMistState(ctx, 'empty');
    root.files.push({ id: 'seal-png', name: 'company-seal.png', mimeType: 'image/png', size: 128, storageKey: 'ws/seal-png', createdAt: ctx.now });

    const { id } = applySealCommand(root, { type: 'seal.save', payload: { name: '合同专用章', kind: 'contract', fileId: 'seal-png', userIds: ['clerk'] } }, ctx);
    const seal = root.seals!.find(s => s.id === id)!;

    // Active seal: designated user and maintainer can read; other and agent cannot.
    expect(sealImageAllowed(seal, 'clerk', false, false)).toBe(true);
    expect(sealImageAllowed(seal, 'admin', true, false)).toBe(true);
    expect(sealImageAllowed(seal, 'other', false, false)).toBe(false);
    expect(sealImageAllowed(seal, 'clerk', false, true)).toBe(false);
    expect(sealImageAllowed(seal, 'admin', true, true)).toBe(false);

    // Disable seal: designated user loses access immediately; maintainer keeps access.
    applySealCommand(root, { type: 'seal.disable', payload: { id, reason: '印章换新停用' } }, ctx);
    expect(seal.status).toBe('disabled');
    expect(sealImageAllowed(seal, 'clerk', false, false)).toBe(false);
    expect(sealImageAllowed(seal, 'admin', true, false)).toBe(true);
    expect(sealImageAllowed(seal, 'admin', true, true)).toBe(false);

    // Projection omits fileId and hides the file from the former designated user.
    const nextClerk = structuredClone(root);
    const hiddenForClerk = projectSeals(root, nextClerk, 'clerk', false, false);
    expect(hiddenForClerk.has('seal-png')).toBe(true);
    expect(nextClerk.seals![0]).not.toHaveProperty('fileId');

    const nextAdmin = structuredClone(root);
    const hiddenForAdmin = projectSeals(root, nextAdmin, 'admin', true, false);
    expect(hiddenForAdmin.has('seal-png')).toBe(false);
    expect(nextAdmin.seals![0].fileId).toBe('seal-png');

    // Unknown/malformed status fails closed for non-maintainers.
    expect(sealImageAllowed({ ...seal, status: 'revoked' as MistSeal['status'] }, 'clerk', false, false)).toBe(false);
  });

  it('validates non-empty 8-byte PNG magic header (P2-5)', () => {
    expect(isValidSealPngBytes(new Uint8Array([]))).toBe(false);
    expect(isValidSealPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(isValidSealPngBytes(new TextEncoder().encode('<svg></svg>'))).toBe(false);
    expect(isValidSealPngBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]))).toBe(false);
    expect(isValidSealPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(isValidSealPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe(true);
  });
});
