import type { MigrationDatabase } from './database.js';

export async function migration045KnowledgeLinks(db: MigrationDatabase) {
  await db.query(`
    DO $$
    DECLARE target text;
    BEGIN
      FOR target IN SELECT 'tenant_template' UNION ALL SELECT 'tenant_' || replace(slug,'-','_') FROM public.tenants LOOP
        IF to_regclass(format('%I.kb_articles',target)) IS NULL THEN CONTINUE; END IF;
        EXECUTE format('CREATE TABLE IF NOT EXISTS %1$I.kb_issue_links (
          article_id uuid NOT NULL REFERENCES %1$I.kb_articles(id) ON DELETE CASCADE,
          issue_id uuid NOT NULL REFERENCES %1$I.issues(id) ON DELETE CASCADE, PRIMARY KEY(article_id,issue_id))',target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS kb_issue_links_by_issue ON %I.kb_issue_links (issue_id)',target);
        EXECUTE format('CREATE TABLE IF NOT EXISTS %1$I.kb_problem_links (
          article_id uuid NOT NULL REFERENCES %1$I.kb_articles(id) ON DELETE CASCADE,
          problem_id uuid NOT NULL REFERENCES %1$I.problems(id) ON DELETE CASCADE, PRIMARY KEY(article_id,problem_id))',target);
        EXECUTE format('CREATE INDEX IF NOT EXISTS kb_problem_links_by_problem ON %I.kb_problem_links (problem_id)',target);
      END LOOP;
    END $$;
  `);
}
