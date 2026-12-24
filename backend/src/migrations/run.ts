import { pool } from '../config/database.js';
import { logger } from '../utils/logger.js';
import { migration001PublicSchema } from './001_public_schema.js';
import { migration002TenantSchema } from './002_tenant_schema.js';
import { migration003CatalogRequests } from './003_catalog_requests.js';
import { migration004AdditionalPermissions } from './004_additional_permissions.js';
import { migration005OnCall } from './005_oncall.js';
import { migration006Changes } from './006_changes.js';
import { migration007HealthCloud } from './007_health_cloud.js';
import { migration008Reporting } from './008_reporting.js';
import { migration009NotificationDelivery } from './009_notification_delivery.js';
import { migration010Attachments } from './010_attachments.js';
import { migration011AuditLogs } from './011_audit_logs.js';
import { migration012EmailVerification } from './012_email_verification.js';
import { migration013Problems } from './013_problems.js';
import { migration014KnowledgeBase } from './014_knowledge_base.js';
import { migration015Workflows } from './015_workflows.js';
import { migration016Assets } from './016_assets.js';
import { migration017EmailIntegration } from './017_email_integration.js';
import { migration018Integrations } from './018_integrations.js';
import { migration019RcaTools } from './019_rca_tools.js';
import { migration020CabMeetings } from './020_cab_meetings.js';
import { migration021ShiftSwaps } from './021_shift_swaps.js';
import { migration022FinancialImpact } from './022_financial_impact.js';
import { migration023IcalSubscriptions } from './023_ical_subscriptions.js';
import { migration024PerformanceIndexes } from './024_performance_indexes.js';
import { migration025UserSecurityColumns } from './025_user_security_columns.js';
import { migration026MigrationSystem } from './026_migration_system.js';
import { migration027AuditChain } from './027_audit_chain.js';
import { migration028SodPolicy } from './028_sod_policy.js';
import { migration029DataResidency } from './029_data_residency.js';
import { migration030MakerChecker } from './030_maker_checker.js';
import { migration031EmergencyChange } from './031_emergency_change.js';
import { migration032ComplianceReports } from './032_compliance_reports.js';
import { migration033Recertification } from './033_recertification.js';
import { migration034RegulatorySla } from './034_regulatory_sla.js';
import { migration035PrivilegedGrants } from './035_privileged_grants.js';
import { migration036VendorRisk } from './036_vendor_risk.js';
import { migration037AdvancedSearch } from './037_advanced_search.js';
import { migration038AuditEnhancements } from './038_audit_enhancements.js';
import { migration039AuditDigestVersion } from './039_audit_digest_version.js';
import { migration040OncallAlerts } from './040_oncall_alerts.js';
import { migration042WorkspaceAssistant } from './042_workspace_assistant.js';
import { migration041SlaBusinessHours } from './041_sla_business_hours.js';

import { migration046SSOIdentity } from './046_sso_identity.js';
import { migration045KnowledgeLinks } from './045_knowledge_links.js';
import { migration044ReportSnapshots } from './044_report_snapshots.js';
import { migration043TenantRelations } from './043_tenant_relations.js';
import type { MigrationDatabase } from './database.js';

import { migration057IssueSourceRef } from './057_issue_source_ref.js';

import { migration058TicketNotifications } from './058_ticket_notifications.js';

import { migration059RefreshTokenRotation } from './059_refresh_token_rotation.js';

import { migration060RequesterPortal } from './060_requester_portal.js';
import { migration061UserLanguage } from './061_user_language.js';

interface Migration {
  name: string;
  up: (client: MigrationDatabase) => Promise<void>;
}

import { migration052ManualEscalations } from './052_manual_escalations.js';
import { migration054EntraDirectory } from './054_entra_directory.js';
import { migration053CabInvitations } from './053_cab_invitations.js';
import { migration056WorkflowEvents } from './056_workflow_events.js';
import { migration055ImportRecordItems } from './055_import_record_items.js';
import { migration051DashboardViewSources } from './051_dashboard_view_sources.js';
import { migration050OncallRecurrence } from './050_oncall_recurrence.js';
import { migration049DashboardViews } from './049_dashboard_views.js';
import { migration048WebhookDelivery } from './048_webhook_delivery.js';
import { migration047ImportInput } from './047_import_input.js';

const migrations: Migration[] = [
  { name: '001_public_schema', up: migration001PublicSchema },
  { name: '002_tenant_schema', up: migration002TenantSchema },
  { name: '003_catalog_requests', up: migration003CatalogRequests },
  { name: '004_additional_permissions', up: migration004AdditionalPermissions },
  { name: '005_oncall', up: migration005OnCall },
  { name: '006_changes', up: migration006Changes },
  { name: '007_health_cloud', up: migration007HealthCloud },
  { name: '008_reporting', up: migration008Reporting },
  { name: '009_notification_delivery', up: migration009NotificationDelivery },
  { name: '010_attachments', up: migration010Attachments },
  { name: '011_audit_logs', up: migration011AuditLogs },
  { name: '012_email_verification', up: migration012EmailVerification },
  { name: '013_problems', up: migration013Problems },
  { name: '014_knowledge_base', up: migration014KnowledgeBase },
  { name: '015_workflows', up: migration015Workflows },
  { name: '016_assets', up: migration016Assets },
  { name: '017_email_integration', up: migration017EmailIntegration },
  { name: '018_integrations', up: migration018Integrations },
  { name: '019_rca_tools', up: migration019RcaTools },
  { name: '020_cab_meetings', up: migration020CabMeetings },
  { name: '021_shift_swaps', up: migration021ShiftSwaps },
  { name: '022_financial_impact', up: migration022FinancialImpact },
  { name: '023_ical_subscriptions', up: migration023IcalSubscriptions },
  { name: '024_performance_indexes', up: migration024PerformanceIndexes },
  { name: '025_user_security_columns', up: migration025UserSecurityColumns },
  { name: '026_migration_system', up: migration026MigrationSystem },
  { name: '027_audit_chain', up: migration027AuditChain },
  { name: '028_sod_policy', up: migration028SodPolicy },
  { name: '029_data_residency', up: migration029DataResidency },
  { name: '030_maker_checker', up: migration030MakerChecker },
  { name: '031_emergency_change', up: migration031EmergencyChange },
  { name: '032_compliance_reports', up: migration032ComplianceReports },
  { name: '033_recertification', up: migration033Recertification },
  { name: '034_regulatory_sla', up: migration034RegulatorySla },
  { name: '035_privileged_grants', up: migration035PrivilegedGrants },
  { name: '036_vendor_risk', up: migration036VendorRisk },
  { name: '037_advanced_search', up: migration037AdvancedSearch },
  { name: '038_audit_enhancements', up: migration038AuditEnhancements },
  { name: '039_audit_digest_version', up: migration039AuditDigestVersion },
  { name: '040_oncall_alerts', up: migration040OncallAlerts },
  { name: '041_sla_business_hours', up: migration041SlaBusinessHours },
  { name: '042_workspace_assistant', up: migration042WorkspaceAssistant },
  { name: '043_tenant_relations', up: migration043TenantRelations },
  { name: '044_report_snapshots', up: migration044ReportSnapshots },
  { name: '045_knowledge_links', up: migration045KnowledgeLinks },
  { name: '046_sso_identity', up: migration046SSOIdentity },
  { name: '047_import_input', up: migration047ImportInput },
  { name: '048_webhook_delivery', up: migration048WebhookDelivery },
  { name: '049_dashboard_views', up: migration049DashboardViews },
  { name: '050_oncall_recurrence', up: migration050OncallRecurrence },
  { name: '051_dashboard_view_sources', up: migration051DashboardViewSources },
  { name: '052_manual_escalations', up: migration052ManualEscalations },
  { name: '053_cab_invitations', up: migration053CabInvitations },
  { name: '054_entra_directory', up: migration054EntraDirectory },
  { name: '055_import_record_items', up: migration055ImportRecordItems },
  { name: '056_workflow_events', up: migration056WorkflowEvents },
  { name: '057_issue_source_ref', up: migration057IssueSourceRef },
  { name: '058_ticket_notifications', up: migration058TicketNotifications },
  { name: '059_refresh_token_rotation', up: migration059RefreshTokenRotation },
  { name: '060_requester_portal', up: migration060RequesterPortal },
  { name: '061_user_language', up: migration061UserLanguage },
];

async function runMigrations() {
  const client = await pool.connect();
  try {
    // Concurrent releases must agree on which migrations have already committed.
    await client.query("SELECT pg_advisory_lock(hashtext('firelater-schema-upgrades'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.migrations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL UNIQUE,
        executed_at TIMESTAMPTZ DEFAULT NOW()
      )`);
    const result = await client.query('SELECT name FROM public.migrations');
    const executed = new Set(result.rows.map(row => row.name));
    for (const migration of migrations.filter(m => !executed.has(m.name))) {
      logger.info({ migration: migration.name }, 'Applying migration');
      await client.query('BEGIN');
      try {
        await migration.up(client);
        await client.query('INSERT INTO public.migrations (name) VALUES ($1)', [migration.name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    // Destroying the session releases the advisory lock, including on errors.
    client.release(true);
    await pool.end();
  }
}

runMigrations().catch(error => {
  logger.error({ err: error }, 'Migration failed');
  process.exitCode = 1;
});
