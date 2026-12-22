import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Unit tests for ChangesService
 * Testing change management workflows, status transitions, and ITIL change lifecycle
 *
 * Key coverage areas:
 * - Change status transitions (ITIL state machine)
 * - Change window CRUD operations
 * - Change template management
 * - Change request lifecycle
 */

// Mock dependencies
const mockQuery = vi.fn();
vi.mock('../../../src/config/database.js', () => ({
  pool: {
    connect: async () => ({ query: (...args: unknown[]) => mockQuery(...args), release: vi.fn() }),
    query: (...args: unknown[]) => mockQuery(...args),
  },
}));

// Mock cache service - bypass caching entirely
vi.mock('../../../src/utils/cache.js', () => ({
  cacheService: {
    getOrSet: vi.fn(async (_key: string, fetcher: () => Promise<unknown>) => fetcher()),
    invalidateTenant: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../../src/services/tenant.js', () => ({
  tenantService: {
    getSchemaName: vi.fn().mockReturnValue('tenant_test'),
    findBySlug: vi.fn(),
  },
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// Import after mocks
import {
  changeWindowService,
  changeTemplateService,
  changeRequestService,
} from '../../../src/services/changes.js';
import { cacheService } from '../../../src/utils/cache.js';
import { NotFoundError, BadRequestError } from '../../../src/utils/errors.js';

describe('ChangesService', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockQuery.mockReset();
  });

  // ============================================
  // CHANGE WINDOW SERVICE
  // ============================================
  describe('ChangeWindowService', () => {
    describe('list', () => {
      it('should list change windows with pagination', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '5' }] })
          .mockResolvedValueOnce({
            rows: [
              { id: '1', name: 'Maintenance Window 1', type: 'standard' },
              { id: '2', name: 'Emergency Window', type: 'emergency' },
            ],
          });

        const result = await changeWindowService.list(
          'test-tenant',
          { page: 1, perPage: 10 }
        );

        expect(result.total).toBe(5);
        expect(result.windows).toHaveLength(2);
        expect(cacheService.getOrSet).toHaveBeenCalled();
      });

      it('should filter change windows by type', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '2' }] })
          .mockResolvedValueOnce({
            rows: [{ id: '1', name: 'Maintenance Window', type: 'standard' }],
          });

        const result = await changeWindowService.list(
          'test-tenant',
          { page: 1, perPage: 10 },
          { type: 'standard' }
        );

        expect(result.windows).toHaveLength(1);
        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('type = $1'),
          expect.arrayContaining(['standard'])
        );
      });

      it('should filter change windows by status', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '3' }] })
          .mockResolvedValueOnce({ rows: [] });

        await changeWindowService.list(
          'test-tenant',
          { page: 1, perPage: 10 },
          { status: 'active' }
        );

        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('status = $'),
          expect.arrayContaining(['active'])
        );
      });
    });

    describe('findById', () => {
      it('should find change window by ID', async () => {
        const mockWindow = { id: 'window-1', name: 'Weekly Maintenance' };
        mockQuery.mockResolvedValueOnce({ rows: [mockWindow] });

        const result = await changeWindowService.findById('test-tenant', 'window-1');

        expect(result).toEqual(mockWindow);
      });

      it('should return null if change window not found', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        const result = await changeWindowService.findById('test-tenant', 'nonexistent');

        expect(result).toBeNull();
      });
    });

    describe('create', () => {
      it('should create a change window', async () => {
        const mockWindow = {
          id: 'new-window',
          name: 'New Maintenance Window',
          type: 'standard',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockWindow] });

        const result = await changeWindowService.create('test-tenant', {
          name: 'New Maintenance Window',
          type: 'standard',
        });

        expect(result).toEqual(mockWindow);
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should create a change window with all optional fields', async () => {
        const mockWindow = {
          id: 'new-window',
          name: 'Full Window',
          type: 'recurring',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockWindow] });

        await changeWindowService.create('test-tenant', {
          name: 'Full Window',
          description: 'Full maintenance window',
          type: 'recurring',
          recurrence: 'weekly',
          recurrenceRule: 'FREQ=WEEKLY;BYDAY=SU',
          startTime: '02:00:00',
          endTime: '06:00:00',
          timezone: 'America/New_York',
          applications: ['app-1', 'app-2'],
          tiers: ['P1', 'P2'],
          notifyBeforeMinutes: 30,
        });

        expect(mockQuery).toHaveBeenCalled();
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });
    });

    describe('update', () => {
      it('should update a change window', async () => {
        const existingWindow = { id: 'window-1', name: 'Old Name' };
        const updatedWindow = { id: 'window-1', name: 'New Name' };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingWindow] })
          .mockResolvedValueOnce({ rows: [updatedWindow] });

        const result = await changeWindowService.update('test-tenant', 'window-1', {
          name: 'New Name',
        });

        expect(result).toEqual(updatedWindow);
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should throw NotFoundError if window does not exist', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeWindowService.update('test-tenant', 'nonexistent', { name: 'New' })
        ).rejects.toThrow(NotFoundError);
      });

      it('should return existing window if no fields to update', async () => {
        const existingWindow = { id: 'window-1', name: 'Existing' };
        mockQuery.mockResolvedValueOnce({ rows: [existingWindow] });

        const result = await changeWindowService.update('test-tenant', 'window-1', {});

        expect(result).toEqual(existingWindow);
      });
    });

    describe('delete', () => {
      it('should delete a change window', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ id: 'window-1' }] })
          .mockResolvedValueOnce({ rowCount: 1 });

        await changeWindowService.delete('test-tenant', 'window-1');

        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should throw NotFoundError if window does not exist', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeWindowService.delete('test-tenant', 'nonexistent')
        ).rejects.toThrow(NotFoundError);
      });
    });

    describe('getUpcoming', () => {
      it('should get upcoming change windows', async () => {
        const mockWindows = [
          { id: '1', name: 'This Week', start_date: '2026-01-10' },
          { id: '2', name: 'Next Week', start_date: '2026-01-17' },
        ];
        mockQuery.mockResolvedValueOnce({ rows: mockWindows });

        const result = await changeWindowService.getUpcoming('test-tenant', 30);

        expect(result).toHaveLength(2);
      });

      it('should use default 30 days if not specified', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await changeWindowService.getUpcoming('test-tenant');

        expect(mockQuery).toHaveBeenCalledWith(
          expect.any(String),
          [30]
        );
      });
    });
  });

  // ============================================
  // CHANGE TEMPLATE SERVICE
  // ============================================
  describe('ChangeTemplateService', () => {
    describe('list', () => {
      it('should list active templates with pagination', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '3' }] })
          .mockResolvedValueOnce({
            rows: [
              { id: '1', name: 'Standard Change', is_active: true },
              { id: '2', name: 'Emergency Change', is_active: true },
            ],
          });

        const result = await changeTemplateService.list('test-tenant', { page: 1, perPage: 10 });

        expect(result.total).toBe(3);
        expect(result.templates).toHaveLength(2);
      });
    });

    describe('findById', () => {
      it('should find template by ID', async () => {
        const mockTemplate = {
          id: 'template-1',
          name: 'Standard Change Template',
          type: 'standard',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockTemplate] });

        const result = await changeTemplateService.findById('test-tenant', 'template-1');

        expect(result).toEqual(mockTemplate);
      });

      it('should return null if template not found', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        const result = await changeTemplateService.findById('test-tenant', 'nonexistent');

        expect(result).toBeNull();
      });
    });

    describe('create', () => {
      it('should create a template with defaults', async () => {
        const mockTemplate = {
          id: 'new-template',
          name: 'New Template',
          type: 'standard',
          default_risk_level: 'low',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockTemplate] });

        const result = await changeTemplateService.create('test-tenant', {
          name: 'New Template',
        });

        expect(result).toEqual(mockTemplate);
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should create a template with all fields', async () => {
        const mockTemplate = {
          id: 'full-template',
          name: 'Full Template',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockTemplate] });

        await changeTemplateService.create('test-tenant', {
          name: 'Full Template',
          description: 'A complete template',
          type: 'emergency',
          category: 'Infrastructure',
          defaultRiskLevel: 'high',
          implementationPlanTemplate: 'Step 1...',
          rollbackPlanTemplate: 'Rollback step 1...',
          testPlanTemplate: 'Test step 1...',
          defaultTasks: [{ title: 'Task 1' }],
          approvalRequired: true,
          approvalGroups: ['group-1'],
        });

        expect(mockQuery).toHaveBeenCalled();
      });
    });

    describe('update', () => {
      it('should update a template', async () => {
        const existingTemplate = { id: 'template-1', name: 'Old Name' };
        const updatedTemplate = { id: 'template-1', name: 'New Name' };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingTemplate] })
          .mockResolvedValueOnce({ rows: [updatedTemplate] });

        const result = await changeTemplateService.update('test-tenant', 'template-1', {
          name: 'New Name',
        });

        expect(result).toEqual(updatedTemplate);
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should throw NotFoundError if template does not exist', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeTemplateService.update('test-tenant', 'nonexistent', { name: 'New' })
        ).rejects.toThrow(NotFoundError);
      });

      it('should update defaultTasks separately', async () => {
        const existingTemplate = { id: 'template-1', name: 'Template' };
        const updatedTemplate = { id: 'template-1', name: 'Template', default_tasks: [] };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingTemplate] })
          .mockResolvedValueOnce({ rows: [updatedTemplate] });

        await changeTemplateService.update('test-tenant', 'template-1', {
          defaultTasks: [{ title: 'New Task' }],
        });

        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('default_tasks'),
          expect.any(Array)
        );
      });
    });

    describe('delete', () => {
      it('should soft delete a template', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ id: 'template-1' }] })
          .mockResolvedValueOnce({ rowCount: 1 });

        await changeTemplateService.delete('test-tenant', 'template-1');

        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('is_active = false'),
          expect.any(Array)
        );
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should throw NotFoundError if template does not exist', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeTemplateService.delete('test-tenant', 'nonexistent')
        ).rejects.toThrow(NotFoundError);
      });
    });
  });

  // ============================================
  // CHANGE REQUEST SERVICE
  // ============================================
  describe('ChangeRequestService', () => {
    describe('list', () => {
      it('should list change requests with pagination', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '10' }] })
          .mockResolvedValueOnce({
            rows: [
              { id: '1', title: 'Change 1', status: 'draft' },
              { id: '2', title: 'Change 2', status: 'submitted' },
            ],
          });

        const result = await changeRequestService.list(
          'test-tenant',
          { page: 1, perPage: 10 }
        );

        expect(result.total).toBe(10);
        expect(result.changes).toHaveLength(2);
      });

      it('should apply status filter', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '2' }] })
          .mockResolvedValueOnce({ rows: [] });

        await changeRequestService.list(
          'test-tenant',
          { page: 1, perPage: 10 },
          { status: 'implementing' }
        );

        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('c.status = $'),
          expect.arrayContaining(['implementing'])
        );
      });

      it('should apply risk level filter', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: [{ count: '1' }] })
          .mockResolvedValueOnce({ rows: [] });

        await changeRequestService.list(
          'test-tenant',
          { page: 1, perPage: 10 },
          { riskLevel: 'high' }
        );

        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('c.risk_level = $'),
          expect.arrayContaining(['high'])
        );
      });
    });

    describe('findById', () => {
      it('should find change request by UUID', async () => {
        const mockChange = {
          id: 'uuid-1',
          change_number: 'CHG-001',
          title: 'Server Upgrade',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockChange] });

        const result = await changeRequestService.findById('test-tenant', 'uuid-1');

        expect(result).toEqual(mockChange);
        // UUID-based lookup
        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('c.id = $1'),
          ['uuid-1']
        );
      });

      it('should find change request by change number', async () => {
        const mockChange = {
          id: 'uuid-1',
          change_number: 'CHG-001',
          title: 'Server Upgrade',
        };
        mockQuery.mockResolvedValueOnce({ rows: [mockChange] });

        const result = await changeRequestService.findById('test-tenant', 'CHG-001');

        expect(result).toEqual(mockChange);
        // Change number lookup
        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('c.change_number = $1'),
          ['CHG-001']
        );
      });

      it('should return null if change not found', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        const result = await changeRequestService.findById('test-tenant', 'nonexistent');

        expect(result).toBeNull();
      });
    });

    describe('create', () => {
      it('should create a change request', async () => {
        const mockChange = {
          id: 'new-change',
          change_number: 'CHG-100',
          title: 'New Change',
          status: 'draft',
        };
        mockQuery
          .mockResolvedValueOnce({ rows: [{ id: 'CHG-100' }] })  // next_id
          .mockResolvedValueOnce({ rows: [mockChange] })         // INSERT
          .mockResolvedValueOnce({ rowCount: 1 });               // status_history

        const result = await changeRequestService.create(
          'test-tenant',
          { title: 'New Change' },
          'user-1'
        );

        expect(result).toEqual(mockChange);
        expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
      });

      it('should generate change number', async () => {
        const mockChange = {
          id: 'new-change',
          change_number: 'CHG-101',
          title: 'New Change',
        };
        mockQuery
          .mockResolvedValueOnce({ rows: [{ id: 'CHG-101' }] })
          .mockResolvedValueOnce({ rows: [mockChange] })
          .mockResolvedValueOnce({ rowCount: 1 });

        await changeRequestService.create('test-tenant', { title: 'New Change' }, 'user-1');

        // First query is the next_id call (no params array)
        expect(mockQuery).toHaveBeenCalledWith(
          expect.stringContaining('next_id')
        );
      });
    });

    describe('update', () => {
      it('should update change request in draft status', async () => {
        const existingChange = { id: 'change-1', status: 'draft', title: 'Old Title' };
        const updatedChange = { id: 'change-1', status: 'draft', title: 'New Title' };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingChange] })
          .mockResolvedValueOnce({ rows: [updatedChange] });

        const result = await changeRequestService.update(
          'test-tenant',
          'change-1',
          { title: 'New Title' },
          'user-1'
        );

        expect(result).toEqual(updatedChange);
      });

      it('should update change request in submitted status', async () => {
        const existingChange = { id: 'change-1', status: 'submitted' };
        const updatedChange = { ...existingChange, description: 'Updated' };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingChange] })
          .mockResolvedValueOnce({ rows: [updatedChange] });

        await changeRequestService.update(
          'test-tenant',
          'change-1',
          { description: 'Updated' },
          'user-1'
        );

        expect(mockQuery).toHaveBeenCalled();
      });

      it('should update change request in review status', async () => {
        const existingChange = { id: 'change-1', status: 'review' };
        const updatedChange = { ...existingChange, description: 'Updated' };
        mockQuery
          .mockResolvedValueOnce({ rows: [existingChange] })
          .mockResolvedValueOnce({ rows: [updatedChange] });

        await changeRequestService.update(
          'test-tenant',
          'change-1',
          { description: 'Updated' },
          'user-1'
        );

        expect(mockQuery).toHaveBeenCalled();
      });

      it('should not allow update in approved status', async () => {
        const approvedChange = { id: 'change-1', status: 'approved' };
        mockQuery.mockResolvedValueOnce({ rows: [approvedChange] });

        await expect(
          changeRequestService.update(
            'test-tenant',
            'change-1',
            { description: 'Updated' },
            'user-1'
          )
        ).rejects.toThrow(BadRequestError);
      });

      it('should not allow update in implementing status', async () => {
        const implementingChange = { id: 'change-1', status: 'implementing' };
        mockQuery.mockResolvedValueOnce({ rows: [implementingChange] });

        await expect(
          changeRequestService.update(
            'test-tenant',
            'change-1',
            { description: 'Updated' },
            'user-1'
          )
        ).rejects.toThrow(BadRequestError);
      });

      it('should not allow update in completed status', async () => {
        const completedChange = { id: 'change-1', status: 'completed' };
        mockQuery.mockResolvedValueOnce({ rows: [completedChange] });

        await expect(
          changeRequestService.update(
            'test-tenant',
            'change-1',
            { description: 'Updated' },
            'user-1'
          )
        ).rejects.toThrow(BadRequestError);
      });

      it('should throw NotFoundError if change not found', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeRequestService.update(
            'test-tenant',
            'nonexistent',
            { title: 'New' },
            'user-1'
          )
        ).rejects.toThrow(NotFoundError);
      });
    });

    describe('workflow state and side effects', () => {
      const tenant = 'test-tenant', id = 'change-1', actor = 'reviewer-1';
      const actions = {
        submit: () => changeRequestService.submit(tenant, id, actor),
        approve: () => changeRequestService.approve(tenant, id, actor),
        reject: () => changeRequestService.reject(tenant, id, actor, 'Reschedule'),
        schedule: () => changeRequestService.schedule(tenant, id, actor),
        start: () => changeRequestService.start(tenant, id, actor),
        complete: () => changeRequestService.complete(tenant, id, actor, 'Verified'),
        fail: () => changeRequestService.fail(tenant, id, actor, 'Timeout'),
        rollback: () => changeRequestService.rollback(tenant, id, actor, 'Restored'),
        cancel: () => changeRequestService.cancel(tenant, id, actor),
      };
      const permitted: Record<string, Partial<Record<keyof typeof actions, string>>> = {
        draft: { submit: 'submitted', cancel: 'cancelled' },
        submitted: { approve: 'approved', reject: 'rejected', cancel: 'cancelled' },
        review: { approve: 'approved', reject: 'rejected', cancel: 'cancelled' },
        approved: { schedule: 'scheduled', cancel: 'cancelled' },
        scheduled: { start: 'implementing', cancel: 'cancelled' },
        implementing: { complete: 'completed', fail: 'failed', rollback: 'rolled_back' },
        completed: {}, failed: {}, rolled_back: {}, rejected: {}, cancelled: {},
      };

      function fixture(status: string | null, options: { cab?: boolean; votes?: string[] } = {}) {
        let saved = status;
        mockQuery.mockImplementation(async (sql: string, args: unknown[] = []) => {
          if (sql.includes('FOR UPDATE')) return { rows: status ? [{ id, status, cab_required: !!options.cab }] : [] };
          if (sql.includes('SELECT DISTINCT approver_id')) return { rows: (options.votes ?? []).map(approver_id => ({ approver_id })) };
          if (sql.includes('UPDATE tenant_test.change_requests')) saved = args[0] as string;
          if (sql.includes('SELECT c.*')) return { rows: [{ id, status: saved }] };
          return { rows: [], rowCount: 1 };
        });
      }

      for (const [status, allowed] of Object.entries(permitted)) {
        for (const action of Object.keys(actions) as (keyof typeof actions)[]) {
          it(status + ' / ' + action, async () => {
            fixture(status);
            const destination = allowed[action];
            if (destination) {
              expect(await actions[action]()).toMatchObject({ status: destination });
              const history = mockQuery.mock.calls.find(([sql]) => sql.includes('INSERT INTO tenant_test.change_status_history'));
              expect(history?.[1].slice(0, 4)).toEqual([id, status, destination, actor]);
              expect(mockQuery).toHaveBeenCalledWith('COMMIT');
            } else {
              await expect(actions[action]()).rejects.toThrow(BadRequestError);
              expect(mockQuery).not.toHaveBeenCalledWith(expect.stringMatching(/INSERT INTO|UPDATE tenant_test/), expect.anything());
              expect(mockQuery).toHaveBeenCalledWith('ROLLBACK');
            }
          });
        }
      }
      it('reports missing records before writing', async () => {
        fixture(null);
        await expect(actions.start()).rejects.toThrow(NotFoundError);
      });
      it('keeps CAB changes in review until a second approver votes', async () => {
        fixture('submitted', { cab: true });
        expect(await actions.approve()).toMatchObject({ status: 'review' });
      });
      it('does not count a repeated approval', async () => {
        fixture('review', { cab: true, votes: [actor] });
        await expect(actions.approve()).rejects.toThrow(/already approved/);
      });
      it('supports finishing approval on previously approved CAB records', async () => {
        fixture('approved', { cab: true, votes: ['other'] });
        expect(await actions.approve()).toMatchObject({ status: 'approved' });
      });
      it.each([0, 1, 2])('checks %i recorded CAB approvals when scheduling', async (count) => {
        fixture('approved', { cab: true, votes: ['first', 'second'].slice(0, count) });
        if (count < 2) await expect(actions.schedule()).rejects.toThrow(/CAB approval required/);
        else expect(await actions.schedule()).toMatchObject({ status: 'scheduled' });
      });
    });

    describe('Tasks', () => {
      describe('getTasks', () => {
        it('should get tasks for a change request', async () => {
          const mockChange = { id: 'change-1' };
          const mockTasks = [
            { id: 'task-1', title: 'Backup database' },
            { id: 'task-2', title: 'Apply changes' },
          ];
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: mockTasks });

          const result = await changeRequestService.getTasks('test-tenant', 'change-1');

          expect(result).toHaveLength(2);
          expect(result).toEqual(mockTasks);
        });

        it('should throw NotFoundError if change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.getTasks('test-tenant', 'nonexistent')
          ).rejects.toThrow(NotFoundError);
        });
      });

      describe('createTask', () => {
        it('should create a task', async () => {
          const mockChange = { id: 'change-1' };
          const mockTask = { id: 'task-1', title: 'New Task' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [{ id: 'TASK-001' }] })
            .mockResolvedValueOnce({ rows: [mockTask] });

          const result = await changeRequestService.createTask('test-tenant', 'change-1', {
            title: 'New Task',
          });

          expect(result).toEqual(mockTask);
          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });

        it('should throw NotFoundError if change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.createTask('test-tenant', 'non-existent', { title: 'Task' })
          ).rejects.toThrow(NotFoundError);
        });
      });

      describe('updateTask', () => {
        it('should update a task with new data', async () => {
          const mockChange = { id: 'change-1' };
          const mockUpdatedTask = { id: 'task-1', title: 'Updated Title', status: 'in_progress' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockUpdatedTask] });

          const result = await changeRequestService.updateTask('test-tenant', 'change-1', 'task-1', {
            title: 'Updated Title',
            status: 'in_progress',
          });

          expect(result).toEqual(mockUpdatedTask);
          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });

        it('should return existing task when no data to update', async () => {
          const mockChange = { id: 'change-1' };
          const mockTask = { id: 'task-1', title: 'Original Title' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockTask] });

          const result = await changeRequestService.updateTask('test-tenant', 'change-1', 'task-1', {});

          expect(result).toEqual(mockTask);
        });

        it('should throw NotFoundError if change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.updateTask('test-tenant', 'non-existent-change', 'task-1', { title: 'New' })
          ).rejects.toThrow(NotFoundError);
        });

        it('should throw NotFoundError if task does not exist', async () => {
          const mockChange = { id: 'change-1' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.updateTask('test-tenant', 'change-1', 'non-existent-task', { title: 'New' })
          ).rejects.toThrow(NotFoundError);
        });
      });

      describe('startTask', () => {
        it('should start a task by setting status and actualStart', async () => {
          const mockChange = { id: 'change-1' };
          const mockStartedTask = { id: 'task-1', status: 'in_progress', actual_start: '2024-01-01T10:00:00Z' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockStartedTask] });

          const result = await changeRequestService.startTask('test-tenant', 'change-1', 'task-1');

          expect(result).toEqual(mockStartedTask);
          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });
      });

      describe('completeTask', () => {
        it('should complete a task by setting status and actualEnd', async () => {
          const mockChange = { id: 'change-1' };
          const mockCompletedTask = { id: 'task-1', status: 'completed', actual_end: '2024-01-01T12:00:00Z' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockCompletedTask] });

          const result = await changeRequestService.completeTask('test-tenant', 'change-1', 'task-1');

          expect(result).toEqual(mockCompletedTask);
          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });

        it('should complete a task with notes', async () => {
          const mockChange = { id: 'change-1' };
          const mockCompletedTask = { id: 'task-1', status: 'completed', notes: 'Task finished' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockCompletedTask] });

          const result = await changeRequestService.completeTask('test-tenant', 'change-1', 'task-1', 'Task finished');

          expect(result).toEqual(mockCompletedTask);
        });
      });

      describe('deleteTask', () => {
        it('should delete a task', async () => {
          const mockChange = { id: 'change-1' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rowCount: 1 });

          await changeRequestService.deleteTask('test-tenant', 'change-1', 'task-1');

          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });

        it('should throw NotFoundError if task does not exist', async () => {
          const mockChange = { id: 'change-1' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rowCount: 0 });

          await expect(
            changeRequestService.deleteTask('test-tenant', 'change-1', 'nonexistent')
          ).rejects.toThrow(NotFoundError);
        });

        it('should throw NotFoundError if change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.deleteTask('test-tenant', 'non-existent-change', 'task-1')
          ).rejects.toThrow(NotFoundError);
        });
      });
    });

    describe('Comments', () => {
      describe('getComments', () => {
        it('should get comments for a change request', async () => {
          const mockChange = { id: 'change-1' };
          const mockComments = [
            { id: 'comment-1', content: 'Looks good' },
            { id: 'comment-2', content: 'Approved' },
          ];
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: mockComments });

          const result = await changeRequestService.getComments('test-tenant', 'change-1');

          expect(result).toHaveLength(2);
        });

        it('should throw NotFoundError when change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.getComments('test-tenant', 'non-existent-change')
          ).rejects.toThrow(NotFoundError);
        });
      });

      describe('addComment', () => {
        it('should add a comment', async () => {
          const mockChange = { id: 'change-1' };
          const mockComment = { id: 'comment-1', content: 'New comment' };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockComment] });

          const result = await changeRequestService.addComment(
            'test-tenant',
            'change-1',
            'user-1',
            'New comment'
          );

          expect(result).toEqual(mockComment);
          expect(cacheService.invalidateTenant).toHaveBeenCalledWith('test-tenant', 'changes');
        });

        it('should add internal comment', async () => {
          const mockChange = { id: 'change-1' };
          const mockComment = { id: 'comment-1', content: 'Internal note', is_internal: true };
          mockQuery
            .mockResolvedValueOnce({ rows: [mockChange] })
            .mockResolvedValueOnce({ rows: [mockComment] });

          const result = await changeRequestService.addComment(
            'test-tenant',
            'change-1',
            'user-1',
            'Internal note',
            true
          );

          expect(result).toEqual(mockComment);
        });

        it('should throw NotFoundError when change does not exist', async () => {
          mockQuery.mockResolvedValueOnce({ rows: [] });

          await expect(
            changeRequestService.addComment('test-tenant', 'non-existent-change', 'user-1', 'Comment')
          ).rejects.toThrow(NotFoundError);
        });
      });
    });

    describe('Status History', () => {
      it('should get status history', async () => {
        const mockChange = { id: 'change-1' };
        const mockHistory = [
          { from_status: null, to_status: 'draft', changed_by_name: 'User 1' },
          { from_status: 'draft', to_status: 'submitted', changed_by_name: 'User 1' },
        ];
        mockQuery
          .mockResolvedValueOnce({ rows: [mockChange] })
          .mockResolvedValueOnce({ rows: mockHistory });

        const result = await changeRequestService.getStatusHistory('test-tenant', 'change-1');

        expect(result).toHaveLength(2);
      });
    });

    describe('Approvals', () => {
      it('should get approvals', async () => {
        const mockChange = { id: 'change-1' };
        const mockApprovals = [
          { id: 'approval-1', status: 'approved', approver_name: 'Manager 1' },
        ];
        mockQuery
          .mockResolvedValueOnce({ rows: [mockChange] })
          .mockResolvedValueOnce({ rows: mockApprovals });

        const result = await changeRequestService.getApprovals('test-tenant', 'change-1');

        expect(result).toHaveLength(1);
      });

      it('should throw NotFoundError if change does not exist', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });

        await expect(
          changeRequestService.getApprovals('test-tenant', 'non-existent')
        ).rejects.toThrow(NotFoundError);
      });
    });
  });
});
