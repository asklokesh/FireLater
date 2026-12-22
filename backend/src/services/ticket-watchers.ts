import { pool } from '../config/database.js';
import { tenantService } from './tenant.js';
import type { TicketType } from './ticket-events.js';

export interface WatchState {
  watching: boolean;
  watcherCount: number;
}

// Callers check that the user can read the ticket; the notification worker
// checks it again at send time.
class TicketWatcherService {
  async get(tenantSlug: string, ticketType: TicketType, ticketId: string, userId: string): Promise<WatchState> {
    const schema = tenantService.getSchemaName(tenantSlug);
    const result = await pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(BOOL_OR(user_id = $3), false) AS watching
       FROM ${schema}.ticket_watchers WHERE ticket_type = $1 AND ticket_id = $2`,
      [ticketType, ticketId, userId]
    );
    return { watching: result.rows[0].watching, watcherCount: result.rows[0].count };
  }

  async watch(tenantSlug: string, ticketType: TicketType, ticketId: string, userId: string): Promise<WatchState> {
    const schema = tenantService.getSchemaName(tenantSlug);
    await pool.query(
      `INSERT INTO ${schema}.ticket_watchers (ticket_type, ticket_id, user_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [ticketType, ticketId, userId]
    );
    return this.get(tenantSlug, ticketType, ticketId, userId);
  }

  async unwatch(tenantSlug: string, ticketType: TicketType, ticketId: string, userId: string): Promise<WatchState> {
    const schema = tenantService.getSchemaName(tenantSlug);
    await pool.query(
      `DELETE FROM ${schema}.ticket_watchers WHERE ticket_type = $1 AND ticket_id = $2 AND user_id = $3`,
      [ticketType, ticketId, userId]
    );
    return this.get(tenantSlug, ticketType, ticketId, userId);
  }
}

export const ticketWatcherService = new TicketWatcherService();
