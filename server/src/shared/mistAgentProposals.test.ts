import { describe, expect, it } from 'vitest';
import { applyAgentProposalCommand, agentCommandRisk, markAgentProposalConfirmed } from './mistAgentProposals';
import type { MistContext, MistState } from './mistWorkspace';

describe('mistAgentProposals W73-Fix-E stable JSON consistency', () => {
  it('omits undefined object keys and normalizes undefined array items like JSON.stringify', () => {
    let seq = 0;
    const ctx = {
      id: () => `ap-${++seq}`,
      now: '2026-10-15T08:00:00.000Z',
      actorId: 'u1',
      actorName: '业务',
      viaAgent: true,
    } as MistContext;
    const state = { agentProposals: [], files: [] } as unknown as MistState;
    const { id } = applyAgentProposalCommand(state, {
      type: 'agent.proposal.create',
      payload: {
        command: { type: 'crm.followUp.save', payload: { b: 1, a: 2, omitted: undefined, items: [1, undefined, 'x'] } },
        summary: ['登记跟进'],
      },
    }, ctx);
    expect(() => markAgentProposalConfirmed(
      state,
      id,
      { type: 'crm.followUp.save', payload: { omitted: undefined, items: [1, undefined, 'x'], a: 2, b: 1 } },
      'u1',
      '2026-10-15T08:01:00.000Z',
    )).not.toThrow();
    expect(state.agentProposals![0].state).toBe('confirmed');
  });

  it('still rejects genuinely changed payloads', () => {
    const state = {
      files: [],
      agentProposals: [{
        id: 'p-diff', ownerId: 'u1', owner: '业务',
        command: { type: 'crm.followUp.save', payload: { a: 1 } },
        summary: ['登记跟进'], createdAt: '2026-10-15T08:00:00.000Z', state: 'pending' as const,
      }],
    } as unknown as MistState;
    expect(() => markAgentProposalConfirmed(
      state,
      'p-diff',
      { type: 'crm.followUp.save', payload: { a: 2 } },
      'u1',
      '2026-10-15T08:01:00.000Z',
    )).toThrow('提议内容已变化');
  });

  it('W82-Fix-C: ignores prototype chain keys in agentCommandRisk', () => {
    expect(agentCommandRisk('toString')).toBe('medium');
    expect(agentCommandRisk('constructor')).toBe('medium');
    expect(agentCommandRisk('__proto__')).toBe('medium');
  });
});
