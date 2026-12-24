import type { MigrationDatabase } from './database.js';

/**
 * Migration 060: article suggestions, deflections and ticket links.
 *
 * - The link tables from 045 gain linked_by and created_at, and take over the
 *   single related_issue_id / related_problem_id values. The columns are kept.
 * - kb_deflections: a suggested article solved the problem, so no ticket was made.
 * - kb_search_misses: searches and suggestion lookups that found no article.
 * - A title/summary index so ranked suggestions never have to parse article bodies.
 *
 * New tenants pick all of this up because tenant creation clones tenant_template.
 */
export async function migration060KnowledgeAssist(db: MigrationDatabase) {
  await db.query(`
    DO $$
    DECLARE target text; kind text;
    BEGIN
      FOR target IN SELECT 'tenant_template' UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants LOOP
        IF to_regclass(format('%I.kb_issue_links',target)) IS NULL THEN CONTINUE; END IF;
        FOREACH kind IN ARRAY ARRAY['issue','problem'] LOOP
          EXECUTE format('ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS linked_by uuid,
            ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()', target, 'kb_' || kind || '_links');
          -- Tenants cloned from the template have no foreign keys, so skip ids of deleted records.
          EXECUTE format('INSERT INTO %1$I.%2$I (article_id, %3$I, created_at)
            SELECT a.id, a.%4$I, COALESCE(a.created_at, now()) FROM %1$I.kb_articles a
            WHERE EXISTS (SELECT 1 FROM %1$I.%5$I r WHERE r.id = a.%4$I)
            ON CONFLICT DO NOTHING',
            target, 'kb_' || kind || '_links', kind || '_id', 'related_' || kind || '_id', kind || 's');
        END LOOP;

        EXECUTE format('CREATE TABLE IF NOT EXISTS %I.kb_deflections (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          article_id uuid NOT NULL,
          user_id uuid NOT NULL,
          search_text varchar(500) NOT NULL,
          source varchar(20) NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now())', target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS idx_kb_deflections_created ON %I.kb_deflections (created_at)', target);

        EXECUTE format('CREATE TABLE IF NOT EXISTS %I.kb_search_misses (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL,
          normalized_query varchar(500) NOT NULL,
          source varchar(20) NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now())', target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS idx_kb_search_misses_created ON %I.kb_search_misses (created_at)', target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS idx_kb_search_misses_user ON %I.kb_search_misses (user_id, created_at)', target);

        EXECUTE format('CREATE INDEX IF NOT EXISTS idx_kb_articles_suggest ON %I.kb_articles USING gin ((
          setweight(to_tsvector(''english''::regconfig, coalesce(title, '''')), ''A'') ||
          setweight(to_tsvector(''english''::regconfig, coalesce(summary, '''')), ''B'')))', target);
      END LOOP;
    END $$;
  `);
}
