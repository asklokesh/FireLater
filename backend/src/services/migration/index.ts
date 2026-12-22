import { importRecordItems } from './record-items.js';
import { storageService } from '../storage.js';
import { pool } from '../../config/database.js';
import { tenantService } from '../tenant.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';
import { invalidateOperationalData } from '../operations-cache.js';
import {
  prepareImport,
  nativeTable,
  nativeType,
  nativeModule,
  type ImportSource,
  type ImportEntity,
  type ImportRow,
  type RowError,
} from './import-data.js';
import type { FieldMapping } from './types.js';
import type { PoolClient } from 'pg';

const jobFields = `j.id, j.file_name AS "fileName",j.source_system AS "sourceSystem",j.entity_type AS "entityType",
 j.status,j.total_records AS "totalRecords",j.successful_records AS "successfulRecords",j.failed_records AS "failedRecords",
 j.skipped_records AS "skippedRecords",j.processed_records AS "processedRecords",j.created_at AS "createdAt",
 j.completed_at AS "completedAt"`;
type Upload = {
  tenantSlug: string;
  sourceSystem: ImportSource;
  entityType: ImportEntity;
  file: Buffer;
  filename: string;
  mappingTemplateId?: string;
  dryRun?: boolean;
};
type Template = { sourceSystem: ImportSource; entityType: ImportEntity; fieldMappings: FieldMapping[] };

async function importOne(
  client: PoolClient,
  schema: string,
  entity: ImportEntity,
  actor: string,
  row: ImportRow,
  users: Map<string, string>,
) {
  const person = (email: string, fallback: string | null) => {
    if (!email) return fallback;
    const id = users.get(email.toLowerCase());
    if (!id) throw new BadRequestError('No active workspace user matches ' + email);
    return id;
  };
  const requester = person(row.requester, actor),
    assignee = person(row.assignee, null);
  if (entity === 'change') {
    const change = row.change!;
    const saved = await client.query(
      `INSERT INTO ${schema}.change_requests(change_number,title,description,status,type,risk_level,requester_id,implementer_id,
      planned_start,planned_end,implementation_plan,rollback_plan,created_at)
      VALUES(${schema}.next_id('change'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12::timestamptz,now())) RETURNING id`,
      [
        row.title,
        row.description,
        row.status,
        change.type,
        change.risk,
        requester,
        assignee,
        change.start,
        change.end,
        change.implementation,
        change.rollback,
        row.createdAt,
      ],
    );
    return saved.rows[0].id as string;
  }
  if (entity === 'incident') {
    const result = await client.query(
      `INSERT INTO ${schema}.issues(issue_number,title,description,priority,status,source,
      reporter_id,assigned_to,created_at,resolved_at,closed_at,external_refs) VALUES(${schema}.next_id('issue'),$1,$2,$3,$4,'import',
      $5,$6,COALESCE($7::timestamptz,now()),CASE WHEN $4::varchar IN ('resolved','closed') THEN COALESCE($7::timestamptz,now()) END,
      CASE WHEN $4::varchar='closed' THEN COALESCE($7::timestamptz,now()) END,$8::jsonb) RETURNING id`,
      [
        row.title,
        row.description,
        row.priority,
        row.status,
        requester,
        assignee,
        row.createdAt,
        JSON.stringify([{ id: row.externalId, source: 'import' }]),
      ],
    );
    return result.rows[0].id as string;
  }
  const result = await client.query(
    `INSERT INTO ${schema}.service_requests(request_number,requester_id,requested_for_id,
    assigned_to,notes,priority,status,form_data,created_at,completed_at) VALUES(${schema}.next_id('request'),$1,$1,$2,$3,$4,$5,$6::jsonb,
    COALESCE($7::timestamptz,now()),CASE WHEN $5::varchar='completed' THEN COALESCE($7::timestamptz,now()) END) RETURNING id`,
    [
      requester,
      assignee,
      row.description || row.title,
      row.priority,
      row.status,
      JSON.stringify({ title: row.title, external_id: row.externalId }),
      row.createdAt,
    ],
  );
  return result.rows[0].id as string;
}

export class MigrationService {
  async createMigrationJob(input: Upload, actor: string) {
    const tenant = await tenantService.findBySlug(input.tenantSlug);
    if (!tenant) throw new NotFoundError('Workspace', input.tenantSlug);
    let mappings: FieldMapping[] = [];
    if (input.mappingTemplateId) {
      const match = await pool.query(
        `SELECT field_mappings FROM public.migration_mappings WHERE id=$1 AND tenant_id=$2 AND source_system=$3 AND target_entity=$4`,
        [input.mappingTemplateId, tenant.id, input.sourceSystem, input.entityType],
      );
      if (!match.rowCount) throw new NotFoundError('Mapping template', input.mappingTemplateId);
      mappings = match.rows[0].field_mappings;
    }
    const parsed = await prepareImport(input.file, input.sourceSystem, input.entityType, mappings);
    const preview = {
      totalRecords: parsed.totalRecords,
      validRecords: parsed.rows.length,
      sampleRecords: parsed.rows.slice(0, 10),
      errors: parsed.errors,
      historyCount: parsed.rows.reduce(
        (n, r) => n + (parsed.supplements.get(r.externalId)?.history.length ?? 0),
        0,
      ),
      attachmentCount: parsed.rows.reduce(
        (n, r) => n + (parsed.supplements.get(r.externalId)?.attachments.length ?? 0),
        0,
      ),
    };
    const result = await pool.query(
      `INSERT INTO public.migration_jobs(tenant_id,source_system,entity_type,file_name,file_size,source_data,
      status,mapping_config,preview_data,total_records,created_by) VALUES($1,$2,$3,$4,$5,$6,'preview',$7,$8,$9,$10) RETURNING id`,
      [
        tenant.id,
        input.sourceSystem,
        input.entityType,
        input.filename,
        input.file.length,
        input.file,
        JSON.stringify({ fieldMappings: mappings }),
        JSON.stringify(preview),
        parsed.totalRecords,
        actor,
      ],
    );
    return { job: await this.getJobById(input.tenantSlug, result.rows[0].id), preview };
  }
  async getJobById(tenant: string, id: string) {
    const result = await pool.query(
      `SELECT ${jobFields},j.preview_data AS preview,j.error_log AS errors,j.summary
      FROM public.migration_jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE j.id=$1 AND t.slug=$2`,
      [id, tenant],
    );
    if (!result.rowCount) throw new NotFoundError('Import', id);
    const job=result.rows[0], entity=job.entityType as ImportEntity;
    if(job.status!=='completed' || !Object.hasOwn(nativeTable,entity) || !job.preview?.sampleRecords?.length) return job;
    const failed = new Set((job.errors ?? []).map((r:RowError)=>r.row));
    const ids = job.preview.sampleRecords.filter((r:ImportRow)=>!failed.has(r.row)).map((r:ImportRow)=>r.externalId);
    const schema=tenantService.getSchemaName(tenant);
    const linked=await pool.query(`SELECT r.source_id AS "externalId",r.target_id AS id FROM public.migration_imported_records r
      JOIN public.migration_jobs j ON j.id=r.migration_job_id AND j.tenant_id=r.tenant_id JOIN public.tenants t ON t.id=r.tenant_id
      JOIN ${schema}.${nativeTable[entity]} n ON n.id=r.target_id
      WHERE t.slug=$1 AND j.source_system=$2 AND r.entity_type=$3 AND r.source_id=ANY($4::text[])`,[tenant,job.sourceSystem,entity,ids]);
    return {...job,recordLinks:linked.rows.map(r=>({externalId:r.externalId,href:'/'+nativeModule[entity]+'/'+r.id}))};
  }
  async listJobs(tenant: string, limit = 50) {
    return (
      await pool.query(
        `SELECT ${jobFields} FROM public.migration_jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE t.slug=$1 ORDER BY j.created_at DESC LIMIT $2`,
        [tenant, limit],
      )
    ).rows;
  }
  async executeMigration(tenant: string, id: string, actor: string, continueOnError = false) {
    const schema = tenantService.getSchemaName(tenant),
      client = await pool.connect();
    let entity: ImportEntity | undefined;
    const pendingObjects: string[] = [];
    const updatedAttachments = new Set<string>();
    let committing = false;
    async function discard(keys: string[]) {
      for (const key of keys) await storageService.discardImportObject(tenant, key);
    }
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL firelater.suppress_workflow = 'on'");
      const found = await client.query(
        `SELECT j.* FROM public.migration_jobs j JOIN public.tenants t ON t.id=j.tenant_id
        WHERE j.id=$1 AND t.slug=$2 FOR UPDATE OF j`,
        [id, tenant],
      );
      const job = found.rows[0];
      if (!job) throw new NotFoundError('Import', id);
      if (job.status !== 'completed') {
        if (!['pending', 'preview'].includes(job.status) || !job.source_data)
          throw new BadRequestError('Upload the source file again to preview this import.');
        entity = job.entity_type as ImportEntity;
        const data = await prepareImport(
          job.source_data,
          job.source_system,
          entity,
          job.mapping_config?.fieldMappings || [],
        );
        if (data.errors.length && !continueOnError)
          throw new BadRequestError('Correct the preview errors or choose to import valid rows.');
        // Serialize deduplication across different jobs for the same workspace and source.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
          tenant,
          job.source_system + ':' + entity,
        ]);
        const tracked = await client.query(
          `SELECT r.source_id,r.id,r.target_id FROM public.migration_imported_records r
          JOIN public.migration_jobs j ON j.id=r.migration_job_id WHERE r.tenant_id=$1 AND j.source_system=$2 AND r.entity_type=$3
          AND r.source_id=ANY($4::text[])`,
          [job.tenant_id, job.source_system, entity, data.rows.map((r) => r.externalId)],
        );
        const seen = new Map(tracked.rows.map((r) => [r.source_id, r]));
        const emails = data.rows
          .flatMap((r) => [r.requester, r.assignee])
          .filter(Boolean)
          .map((e) => e.toLowerCase());
        const accounts = await client.query(
          `SELECT id,lower(email) AS email FROM ${schema}.users WHERE status='active' AND lower(email)=ANY($1::text[])`,
          [emails],
        );
        const users = new Map<string, string>(accounts.rows.map((r) => [r.email, r.id]));
        let imported = 0,
          skipped = 0;
        let historyImported = 0,
          attachmentsImported = 0;
        const errors: RowError[] = [...data.errors];
        for (const row of data.rows) {
          const existing = seen.get(row.externalId);
          const group = data.supplements.get(row.externalId);
          if (existing && !group) {
            skipped++;
            continue;
          }
          const objectOffset = pendingObjects.length;
          await client.query('SAVEPOINT import_row');
          try {
            let target = existing?.target_id,
              trackingId = existing?.id;
            if (!existing) {
              target = await importOne(client, schema, entity, actor, row, users);
              const tracking = await client.query(
                `INSERT INTO public.migration_imported_records(migration_job_id,tenant_id,entity_type,source_id,target_id,target_schema,target_table)
                VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                [id, job.tenant_id, entity, row.externalId, target, schema, nativeTable[entity]],
              );
              trackingId = tracking.rows[0].id;
            } else if (
              !(
                await client.query(
                  'SELECT id FROM ' + schema + '.' + nativeTable[entity] + ' WHERE id=$1 FOR KEY SHARE',
                  [target],
                )
              ).rowCount
            ) {
              throw new BadRequestError('The previously imported record has since been removed.');
            }
            if (group) {
              const counts = await importRecordItems(
                client,
                { tenant, entity, actor, job: id, source: job.source_system, target, trackingId },
                group,
                (key) => pendingObjects.push(key),
              );
              historyImported += counts.historyImported;
              attachmentsImported += counts.attachmentsImported;
              if (counts.attachmentsImported) updatedAttachments.add(target);
            }
            if (existing) skipped++;
            else imported++;
          } catch (error) {
            if (!(error instanceof BadRequestError)) throw error;
            if (!continueOnError) throw new BadRequestError('Row ' + row.row + ': ' + error.message);
            await client.query('ROLLBACK TO SAVEPOINT import_row');
            await discard(pendingObjects.splice(objectOffset));
            errors.push({ row: row.row, message: error.message });
          }
          await client.query('RELEASE SAVEPOINT import_row');
        }
        await client.query(
          `UPDATE public.migration_jobs SET status='completed',started_at=now(),completed_at=clock_timestamp(),processed_records=$2,
          successful_records=$3,skipped_records=$4,failed_records=$5,error_log=$6,summary=$7 WHERE id=$1 AND tenant_id=$8`,
          [
            id,
            data.totalRecords,
            imported,
            skipped,
            errors.length,
            JSON.stringify(errors),
            JSON.stringify({
              imported,
              skipped,
              failed: errors.length,
              historyImported,
              attachmentsImported,
            }),
            job.tenant_id,
          ],
        );
      }
      committing = true;
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      // A lost COMMIT acknowledgement can still mean a successful commit. Keep objects in that case.
      if (!committing) await discard(pendingObjects);
      throw error;
    } finally {
      client.release();
    }
    for (const target of updatedAttachments)
      await storageService.invalidateUploadCaches(tenant, nativeType[entity!], target);
    if (entity) await invalidateOperationalData(tenant, nativeModule[entity]);
    return this.getJobById(tenant, id);
  }
  async saveMappingTemplate(tenantSlug: string, name: string, config: Template, actor: string) {
    const t = await tenantService.findBySlug(tenantSlug);
    if (!t) throw new NotFoundError('Workspace', tenantSlug);
    const row = await pool.query(
      `INSERT INTO public.migration_mappings(tenant_id,name,source_system,target_entity,field_mappings,created_by)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [t.id, name, config.sourceSystem, config.entityType, JSON.stringify(config.fieldMappings), actor],
    );
    return row.rows[0].id as string;
  }
}
export const migrationService = new MigrationService();
