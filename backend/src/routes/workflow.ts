import { FastifyInstance, type FastifyRequest } from 'fastify';
import {
  workflowFields,
  workflowActionTypes,
  validateWorkflowDefinition,
  workflowEntities,
} from '../services/workflow-contract.js';
import { workflowService, type WorkflowEntityType } from '../services/workflow.js';
import { ForbiddenError } from '../utils/errors.js';
import { requirePermission, loadPermissions } from '../middleware/auth.js';
import { validate } from '../middleware/validation.js';
import {
  createWorkflowRuleSchema,
  updateWorkflowRuleSchema,
  type CreateWorkflowRuleInput,
  type UpdateWorkflowRuleInput,
} from '../schemas/workflow.js';

async function editorPermissions(request: FastifyRequest) {
  if (request.user.roles.includes('admin')) return () => true;
  const rights = await loadPermissions(request.user.userId, request.user.tenantSlug);
  return (right: string) => rights.includes(right);
}

export default async function workflowRoutes(fastify: FastifyInstance) {
  // ----------------------------------------
  // LIST WORKFLOW RULES
  // ----------------------------------------
  fastify.get(
    '/rules',
    {
      preHandler: [requirePermission('workflows:read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const query = request.query as {
        entityType?: 'issue' | 'problem' | 'change' | 'request';
        triggerType?: 'on_create' | 'on_update' | 'on_status_change' | 'on_assignment' | 'scheduled';
        isActive?: string;
      };

      const rules = await workflowService.listWorkflowRules(tenantSlug, {
        entityType: query.entityType,
        triggerType: query.triggerType,
        isActive: query.isActive === 'true' ? true : query.isActive === 'false' ? false : undefined,
      });

      return { data: rules };
    },
  );

  // ----------------------------------------
  // GET WORKFLOW RULE BY ID
  // ----------------------------------------
  fastify.get(
    '/rules/:id',
    {
      preHandler: [requirePermission('workflows:read')],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as { id: string };

      const rule = await workflowService.getWorkflowRule(tenantSlug, id);

      if (!rule) {
        return reply.code(404).send({ error: 'Workflow rule not found' });
      }

      return { data: rule };
    },
  );

  // ----------------------------------------
  // CREATE WORKFLOW RULE
  // ----------------------------------------
  fastify.post(
    '/rules',
    {
      preHandler: [requirePermission('workflows:write'), validate({ body: createWorkflowRuleSchema })],
    },
    async (request, reply) => {
      const { tenantSlug, userId } = request.user;
      const body = request.body as CreateWorkflowRuleInput;

      try {
        validateWorkflowDefinition(
          body.entityType,
          body.conditions,
          body.actions,
          await editorPermissions(request),
        );
        const rule = await workflowService.createWorkflowRule(tenantSlug, body, userId);
        return reply.code(201).send({ data: rule });
      } catch (err) {
        if (err instanceof ForbiddenError) throw err;
        const message = err instanceof Error ? err.message : 'Failed to create workflow rule';
        return reply.code(400).send({ error: message });
      }
    },
  );

  // ----------------------------------------
  // UPDATE WORKFLOW RULE
  // ----------------------------------------
  fastify.patch(
    '/rules/:id',
    {
      preHandler: [requirePermission('workflows:write'), validate({ body: updateWorkflowRuleSchema })],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as { id: string };
      const body = request.body as UpdateWorkflowRuleInput;

      try {
        if (body.actions || body.conditions || body.isActive === true) {
          const current = await workflowService.getWorkflowRule(tenantSlug, id);
          if (!current) return reply.code(404).send({ error: 'Workflow rule not found' });
          if (body.isActive === true && current.trigger_type === 'scheduled')
            return reply.code(400).send({ error: 'Choose an event trigger to activate this rule.' });
          validateWorkflowDefinition(
            current.entity_type,
            body.conditions ?? current.conditions,
            body.actions ?? current.actions,
            await editorPermissions(request),
          );
        }
        const rule = await workflowService.updateWorkflowRule(tenantSlug, id, body, request.user.userId);

        if (!rule) {
          return reply.code(404).send({ error: 'Workflow rule not found' });
        }

        return { data: rule };
      } catch (err) {
        if (err instanceof ForbiddenError) throw err;
        const message = err instanceof Error ? err.message : 'Failed to update workflow rule';
        return reply.code(400).send({ error: message });
      }
    },
  );

  // ----------------------------------------
  // DELETE WORKFLOW RULE
  // ----------------------------------------
  fastify.delete(
    '/rules/:id',
    {
      preHandler: [requirePermission('workflows:write')],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as { id: string };

      try {
        const deleted = await workflowService.deleteWorkflowRule(tenantSlug, id);

        if (!deleted) {
          return reply.code(404).send({ error: 'Workflow rule not found' });
        }

        return reply.code(204).send();
      } catch (err) {
        if (err instanceof ForbiddenError) throw err;
        const message = err instanceof Error ? err.message : 'Failed to delete workflow rule';
        return reply.code(400).send({ error: message });
      }
    },
  );

  // ----------------------------------------
  // TOGGLE WORKFLOW RULE ACTIVE STATUS
  // ----------------------------------------
  fastify.post(
    '/rules/:id/toggle',
    {
      preHandler: [requirePermission('workflows:write')],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as { id: string };

      const rule = await workflowService.getWorkflowRule(tenantSlug, id);
      if (!rule) {
        return reply.code(404).send({ error: 'Workflow rule not found' });
      }

      if (!rule.is_active) {
        if (rule.trigger_type === 'scheduled')
          return reply.code(400).send({ error: 'Choose an event trigger to activate this rule.' });
        try {
          validateWorkflowDefinition(
            rule.entity_type,
            rule.conditions,
            rule.actions,
            await editorPermissions(request),
          );
        } catch (error) {
          if (error instanceof ForbiddenError) throw error;
          return reply
            .code(400)
            .send({ error: error instanceof Error ? error.message : 'Invalid workflow rule' });
        }
      }
      const updated = await workflowService.updateWorkflowRule(
        tenantSlug,
        id,
        {
          isActive: !rule.is_active,
        },
        request.user.userId,
      );

      return { data: updated };
    },
  );

  // ----------------------------------------
  // GET WORKFLOW EXECUTION LOGS
  // ----------------------------------------
  fastify.get(
    '/logs',
    {
      preHandler: [requirePermission('workflows:read')],
    },
    async (request, _reply) => {
      const { tenantSlug } = request.user;
      const query = request.query as {
        ruleId?: string;
        entityType?: 'issue' | 'problem' | 'change' | 'request';
        entityId?: string;
        page?: number;
        limit?: number;
      };

      const result = await workflowService.getWorkflowExecutionLogs(tenantSlug, {
        ruleId: query.ruleId,
        entityType: query.entityType,
        entityId: query.entityId,
        page: query.page || 1,
        limit: query.limit || 50,
      });

      return {
        data: result.logs,
        meta: {
          total: result.total,
          page: query.page || 1,
          limit: query.limit || 50,
        },
      };
    },
  );

  // ----------------------------------------
  // TEST WORKFLOW RULE (DRY RUN)
  // ----------------------------------------
  fastify.post(
    '/rules/:id/test',
    {
      preHandler: [requirePermission('workflows:write')],
    },
    async (request, reply) => {
      const { tenantSlug } = request.user;
      const { id } = request.params as { id: string };
      const { entityData } = request.body as { entityData: Record<string, unknown> };

      const rule = await workflowService.getWorkflowRule(tenantSlug, id);
      if (!rule) {
        return reply.code(404).send({ error: 'Workflow rule not found' });
      }

      const conditionsMatch = workflowService.evaluateConditions(rule.conditions, entityData);

      return {
        data: {
          ruleId: id,
          ruleName: rule.name,
          conditionsMatch,
          conditions: rule.conditions.map((condition) => ({
            ...condition,
            evaluatedResult: workflowService.evaluateCondition(condition, entityData),
          })),
          actionsWouldExecute: conditionsMatch ? rule.actions : [],
        },
      };
    },
  );

  // ----------------------------------------
  // GET AVAILABLE FIELDS FOR ENTITY TYPE
  // ----------------------------------------
  fastify.get(
    '/fields/:entityType',
    {
      preHandler: [requirePermission('workflows:read')],
    },
    async (request, _reply) => {
      const { entityType } = request.params as { entityType: string };

      const fields = Object.hasOwn(workflowEntities, entityType)
        ? workflowFields(entityType as WorkflowEntityType, await editorPermissions(request))
        : [];
      return { data: fields };
    },
  );

  // ----------------------------------------
  // GET AVAILABLE ACTIONS FOR ENTITY TYPE
  // ----------------------------------------
  fastify.get(
    '/actions/:entityType',
    {
      preHandler: [requirePermission('workflows:read')],
    },
    async (request, _reply) => {
      const { entityType } = request.params as { entityType: string };

      const actions = Object.hasOwn(workflowEntities, entityType)
        ? workflowActionTypes(entityType as WorkflowEntityType, await editorPermissions(request))
        : [];
      return { data: actions };
    },
  );
}
