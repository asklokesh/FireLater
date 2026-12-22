import type { Pool } from 'pg';

/** Migrations run on one checked-out connection with a transaction per migration. */
export type MigrationDatabase = Pick<Pool, 'query'>;
