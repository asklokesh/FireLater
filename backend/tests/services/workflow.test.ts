import { describe, expect, it } from 'vitest';
import { planWorkflowAction } from '../../src/services/workflow-contract.js';

describe('workflow approval and fulfillment boundaries', () => {
  it.each(['approved', 'rejected'])('keeps %s decisions on the human approval path', (status) => {
    for (const entity of ['change', 'request'] as const) {
      expect(() =>
        planWorkflowAction(entity, { action_type: 'change_status', parameters: { status }, order: 0 }),
      ).toThrow('approval workflow');
      expect(() =>
        planWorkflowAction(entity, {
          action_type: 'set_field',
          parameters: { field: 'status', value: status },
          order: 0,
        }),
      ).toThrow('approval workflow');
    }
  });

  it('requires an authorized implementer and outcome notes to record a failed change', () => {
    const action = {
      action_type: 'change_status' as const,
      parameters: { status: 'failed', reason: 'Rollback agreed' },
      order: 0,
    };
    const plan = planWorkflowAction('change', action);
    expect(plan).toMatchObject({
      kind: 'bulk',
      operation: 'status',
      permissions: ['changes:read', 'changes:update', 'changes:implement'],
    });
    expect(() => planWorkflowAction('change', { ...action, parameters: { status: 'failed' } })).toThrow();
  });
});
