import { validate } from '../middleware/validation.js';
import { FastifyInstance, type FastifyRequest } from 'fastify';
import { issueService } from '../services/issues.js';
import { getImportedHistory } from '../services/migration/record-items.js';
import { requirePermission, userHasPermission } from '../middleware/auth.js';
import {
  createIssueSchema, updateIssueSchema, assignSchema, resolveSchema, statusChangeSchema,
  commentSchema, worklogSchema, linkProblemSchema, issueIdParamSchema, listIssuesQuerySchema,
  type CreateIssueInput, type UpdateIssueInput, type AssignIssueInput, type ResolveIssueInput,
  type IssueStatusChangeInput, type IssueCommentInput, type IssueWorklogInput, type IssueIdParams,
  type ListIssuesQuery, type LinkProblemInput,
} from '../schemas/issues.js';
import { parsePagination, createPaginatedResponse } from '../utils/pagination.js';
import { registerWatchRoutes } from './ticket-watch.js';
import { assertOwnTicket, isPortalUser, ownTicketGuard } from '../services/ticket-access.js';
import { ForbiddenError } from '../utils/errors.js';


export default async function issueRoutes(app: FastifyInstance) {
  app.addHook('preHandler', ownTicketGuard('issue'));

  registerWatchRoutes(app, {
    ticketType: 'issue',
    permission: 'issues:read',
    resourceName: 'Issue',
    paramsSchema: issueIdParamSchema,
    findById: (tenantSlug, id) => issueService.findById(tenantSlug, id),
  });

  // List issues
  app.get('/', {
    config: { replayOnTransientError: true },
    preHandler: [requirePermission('issues:read'), validate({ query: listIssuesQuerySchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const query = request.query as ListIssuesQuery;
    const validatedQuery = query;
    const pagination = parsePagination(query);

    const filters = {
      status: validatedQuery.status,
      priority: validatedQuery.priority,
      assignedTo: validatedQuery.assigned_to === 'me' ? request.user.userId : validatedQuery.assigned_to,
      assignedGroup: validatedQuery.assigned_group,
      applicationId: validatedQuery.application_id,
      // A portal user only ever lists what they reported, whatever the query asks for.
      reporterId: isPortalUser(request.user) ? request.user.userId : validatedQuery.reporter_id,
      search: validatedQuery.search || validatedQuery.q,
      activeOnly: validatedQuery.active_only === 'true' || undefined,
      slaBreached: validatedQuery.sla_breached === 'true' ? true : validatedQuery.sla_breached === 'false' ? false : undefined,
    };

    const { issues, total } = await issueService.list(tenantSlug, pagination, filters);
    reply.send(createPaginatedResponse(issues, total, pagination));
  });

  // Get issue by ID
  app.get<{ Params: { id: string } }>('/:id', {
    config: { replayOnTransientError: true },
    preHandler: [requirePermission('issues:read'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    const issue = await issueService.findById(tenantSlug, id);

    if (!issue) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: `Issue with id '${id}' not found`,
      });
    }

    reply.send(issue);
  });

  // Issues I reported
  app.get('/my', {
    preHandler: [requirePermission('issues:read')],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const pagination = parsePagination(request.query as Record<string, string>);

    const { issues, total } = await issueService.list(tenantSlug, pagination, { reporterId: userId });
    reply.send(createPaginatedResponse(issues, total, pagination));
  });

  // Create issue
  app.post('/', {
    preHandler: [requirePermission('issues:create'), validate({ body: createIssueSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const body = request.body as CreateIssueInput;

    if (isPortalUser(request.user) && (body.assignedTo || body.assignedGroup)) {
      throw new ForbiddenError('Only service desk staff can assign an issue.');
    }

    const issue = await issueService.create(tenantSlug, body, userId);
    reply.status(201).send(issue);
  });

  // Update issue
  app.put<{ Params: { id: string } }>('/:id', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema, body: updateIssueSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as UpdateIssueInput;

    const issue = await issueService.update(tenantSlug, id, body, userId);
    reply.send(issue);
  });

  // Assign issue
  app.post<{ Params: { id: string } }>('/:id/assign', {
    preHandler: [requirePermission('issues:assign'), validate({ params: issueIdParamSchema, body: assignSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as AssignIssueInput;

    const issue = await issueService.assign(
      tenantSlug,
      id,
      body.assignedTo || null,
      body.assignedGroup || null,
      userId
    );
    reply.send(issue);
  });

  // Escalate issue
  app.post<{ Params: { id: string } }>('/:id/escalate', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;

    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !key.trim() || key.length > 128)) {
      return reply.code(400).send({ message: 'Idempotency-Key must contain 1 to 128 characters.' });
    }
    const issue = await issueService.escalate(tenantSlug, id, userId, key);
    reply.send(issue);
  });

  // Resolve issue
  app.post<{ Params: { id: string } }>('/:id/resolve', {
    preHandler: [requirePermission('issues:resolve'), validate({ params: issueIdParamSchema, body: resolveSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as ResolveIssueInput;

    const issue = await issueService.resolve(
      tenantSlug,
      id,
      body.resolutionCode,
      body.resolutionNotes,
      userId
    );
    reply.send(issue);
  });

  // Staff with issues:update act on any issue. Anyone else may only act on one they reported.
  async function actsAsReporter(request: FastifyRequest, id: string) {
    if (!isPortalUser(request.user) && await userHasPermission(request, 'issues:update')) return false;
    await assertOwnTicket(request.user, 'issue', id);
    return true;
  }

  // Close issue (for a reporter this is "cancel")
  app.post<{ Params: { id: string } }>('/:id/close', {
    preHandler: [requirePermission('issues:update', 'issues:comment'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;

    const issue = await actsAsReporter(request, id)
      ? await issueService.changeStatus(tenantSlug, id, 'closed', userId, 'Cancelled by requester')
      : await issueService.close(tenantSlug, id, userId);
    reply.send(issue);
  });

  // Reopen issue
  app.post<{ Params: { id: string } }>('/:id/reopen', {
    preHandler: [requirePermission('issues:update', 'issues:comment'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;

    await actsAsReporter(request, id);
    const issue = await issueService.changeStatus(tenantSlug, id, 'in_progress', userId, 'Reopened', true);
    reply.send(issue);
  });

  // Change issue status (generic)
  app.post<{ Params: { id: string } }>('/:id/status', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema, body: statusChangeSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as IssueStatusChangeInput;
    if (body.status === 'resolved') await requirePermission('issues:resolve')(request, reply);

    const issue = await issueService.changeStatus(
      tenantSlug,
      id,
      body.status,
      userId,
      body.reason
    );
    reply.send(issue);
  });

  // ========================================
  // COMMENTS
  // ========================================

  // Get comments
  app.get<{ Params: { id: string } }>('/:id/comments', {
    preHandler: [requirePermission('issues:read'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    const includeInternal = !isPortalUser(request.user) && await userHasPermission(request, 'issues:update');
    const comments = await issueService.getComments(tenantSlug, id, includeInternal);
    reply.send({ data: comments });
  });

  // Add comment
  app.post<{ Params: { id: string } }>('/:id/comments', {
    preHandler: [requirePermission('issues:comment', 'issues:update'), validate({ params: issueIdParamSchema, body: commentSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as IssueCommentInput;

    if (body.isInternal && (isPortalUser(request.user) || !await userHasPermission(request, 'issues:update'))) {
      throw new ForbiddenError('Only service desk staff can add internal notes.');
    }

    const comment = await issueService.addComment(
      tenantSlug,
      id,
      body.content,
      userId,
      body.isInternal
    );
    reply.status(201).send(comment);
  });

  // ========================================
  // WORKLOGS
  // ========================================

  // Get worklogs
  app.get<{ Params: { id: string } }>('/:id/worklogs', {
    preHandler: [requirePermission('issues:read'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    if (isPortalUser(request.user)) throw new ForbiddenError('Worklogs are for service desk staff.');
    const worklogs = await issueService.getWorklogs(tenantSlug, id);
    reply.send({ data: worklogs });
  });

  // Add worklog
  app.post<{ Params: { id: string } }>('/:id/worklogs', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema, body: worklogSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as IssueWorklogInput;

    const worklog = await issueService.addWorklog(
      tenantSlug,
      id,
      body.timeSpent,
      body.description,
      userId,
      body.workDate ? new Date(body.workDate) : undefined,
      body.billable
    );
    reply.status(201).send(worklog);
  });

  // ========================================
  // HISTORY
  // ========================================

  // Get status history
  app.get<{Params:{id:string}}>('/:id/import-history', {
    preHandler:[requirePermission('issues:read'), validate({params:issueIdParamSchema})],
  }, async request=>getImportedHistory(request.user.tenantSlug,'incident',request.params.id,!isPortalUser(request.user)&&await userHasPermission(request,'issues:update'),request.user.roles.includes('admin')));

  app.get<{ Params: { id: string } }>('/:id/history', {
    preHandler: [requirePermission('issues:read'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    const history = await issueService.getStatusHistory(tenantSlug, id);
    reply.send({ data: history });
  });

  // ========================================
  // CATEGORIES
  // ========================================

  // Get issue categories
  app.get('/categories', {
    preHandler: [requirePermission('issues:read')],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;

    const categories = await issueService.getCategories(tenantSlug);
    reply.send({ data: categories });
  });

  // ========================================
  // LINKED PROBLEM
  // ========================================

  // Get linked problem
  app.get<{ Params: { id: string } }>('/:id/problem', {
    preHandler: [requirePermission('issues:read'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    if (isPortalUser(request.user)) throw new ForbiddenError('Problem records are for service desk staff.');
    const problem = await issueService.getLinkedProblem(tenantSlug, id);
    reply.send({ data: problem });
  });

  // Link issue to problem
  app.post<{ Params: { id: string } }>('/:id/problem', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema, body: linkProblemSchema })],
  }, async (request, reply) => {
    const { tenantSlug, userId } = request.user;
    const { id } = request.params as IssueIdParams;
    const body = request.body as LinkProblemInput;

    await issueService.linkToProblem(
      tenantSlug,
      id,
      body.problemId,
      userId,
      body.relationshipType,
      body.notes
    );
    reply.send({ success: true });
  });

  // Unlink issue from problem
  app.delete<{ Params: { id: string } }>('/:id/problem', {
    preHandler: [requirePermission('issues:update'), validate({ params: issueIdParamSchema })],
  }, async (request, reply) => {
    const { tenantSlug } = request.user;
    const { id } = request.params as IssueIdParams;

    await issueService.unlinkFromProblem(tenantSlug, id);
    reply.send({ success: true });
  });
}
