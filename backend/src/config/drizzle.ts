import { drizzle } from 'drizzle-orm/node-postgres';
import { pool } from './database.js';

/**
 * Drizzle on the application's pool. Its statements go through the instrumented pg client, so they
 * are timed, counted and explained like every other query; no Drizzle logger is needed (Drizzle's
 * logger hook only sees a statement before it runs, without duration or row count).
 */
export const db = drizzle(pool);
