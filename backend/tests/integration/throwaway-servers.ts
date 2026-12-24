import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const installed = (program: string) => !spawnSync(program, ['--version'], { stdio: 'ignore' }).error;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/**
 * Starts an empty PostgreSQL and Redis in a temporary directory, each on a free
 * 127.0.0.1 port. Returns null when initdb, pg_ctl or redis-server is not on
 * PATH, or when running as root (initdb refuses to).
 */
export async function startThrowawayServers() {
  if (process.getuid?.() === 0 || !['initdb', 'pg_ctl', 'redis-server'].every(installed)) return null;

  const dir = mkdtempSync(path.join(tmpdir(), 'firelater-it-'));
  const data = path.join(dir, 'pg');
  const options = { stdio: 'ignore' as const, env: { ...process.env, LC_ALL: 'C' } };
  let redis: ReturnType<typeof spawn> | undefined;
  const stop = () => {
    redis?.kill();
    spawnSync('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], options);
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    const pgPort = await freePort();
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8'], options);
    execFileSync('pg_ctl', ['-D', data, '-l', path.join(dir, 'pg.log'), '-w', '-o',
      `-p ${pgPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, 'start'], options);
    const redisPort = await freePort();
    // The clients retry until it is listening.
    redis = spawn('redis-server', ['--port', String(redisPort), '--bind', '127.0.0.1', '--dir', dir,
      '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    return {
      adminUrl: `postgres://postgres@127.0.0.1:${pgPort}/postgres`,
      redisUrl: `redis://127.0.0.1:${redisPort}`,
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}
