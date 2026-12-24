import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import { logger } from '../utils/logger.js';

/** The language a user chose for the interface, API messages and email. */
class UserLanguageService {
  async set(tenantSlug: string, userId: string, language: string): Promise<void> {
    const schema = tenantService.getSchemaName(tenantSlug);
    await pool.query(`UPDATE ${schema}.users SET preferred_language = $1, updated_at = NOW() WHERE id = $2`, [language, userId]);
  }

  async get(tenantSlug: string, userId: string): Promise<string | null> {
    return this.lookup(tenantSlug, 'id', userId);
  }

  async forEmail(tenantSlug: string, email: string): Promise<string | null> {
    return this.lookup(tenantSlug, 'email', email);
  }

  /** A preference only changes wording, so a failed lookup never fails the request or the email. */
  private async lookup(tenantSlug: string, column: 'id' | 'email', value: string): Promise<string | null> {
    try {
      const schema = tenantService.getSchemaName(tenantSlug);
      const where = column === 'id' ? 'id = $1' : 'LOWER(email) = LOWER($1)';
      const result = await pool.query(`SELECT preferred_language FROM ${schema}.users WHERE ${where} LIMIT 1`, [value]);
      return result.rows[0]?.preferred_language ?? null;
    } catch (error) {
      logger.warn({ err: error }, 'Could not read the language preference');
      return null;
    }
  }
}

export const userLanguageService = new UserLanguageService();
