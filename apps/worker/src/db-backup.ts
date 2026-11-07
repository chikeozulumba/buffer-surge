import { spawn } from "node:child_process";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** Daily dumps kept on the backup volume. */
export const KEEP_BACKUPS = 7;
const PREFIX = "forecast-";
const SUFFIX = ".dump";

export type BackupResult =
  | { status: "skipped"; reason: "no-backup-dir" }
  | { status: "ok"; file: string; bytes: number; removed: string[] };

/** `forecast-2026-11-07.dump`: one per UTC day, so a re-run replaces that day's. */
export const backupName = (at: Date) => `${PREFIX}${at.toISOString().slice(0, 10)}${SUFFIX}`;

/** The dumps to delete: everything but the newest `keep` (names sort by date). */
export function expiredBackups(files: string[], keep = KEEP_BACKUPS): string[] {
  const dumps = files.filter((f) => f.startsWith(PREFIX) && f.endsWith(SUFFIX)).sort();
  return dumps.slice(0, Math.max(dumps.length - keep, 0));
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${stderr.trim()}`)),
    );
  });
}

/**
 * A nightly `pg_dump` (custom format) of the whole database to the backup
 * volume, written to a temp file and renamed when complete, then old dumps
 * pruned. Railway's own volume backups need a Pro workspace; this keeps a
 * week of restorable copies on a separate volume. Restoring a TimescaleDB
 * dump: see the README (timescaledb_pre_restore / post_restore).
 */
export async function backupDatabase({
  databaseUrl,
  dir,
  pgDump = "pg_dump",
  now = () => new Date(),
}: {
  databaseUrl: string;
  dir: string | undefined;
  pgDump?: string;
  now?: () => Date;
}): Promise<BackupResult> {
  if (!dir) return { status: "skipped", reason: "no-backup-dir" };
  await mkdir(dir, { recursive: true });
  const name = backupName(now());
  const tmp = join(dir, `.${name}.partial`);
  try {
    await run(pgDump, [
      "--format=custom",
      "--no-owner",
      "--no-privileges",
      `--file=${tmp}`,
      databaseUrl,
    ]);
    await rename(tmp, join(dir, name));
  } finally {
    await rm(tmp, { force: true });
  }
  const { size } = await stat(join(dir, name));
  const removed = expiredBackups(await readdir(dir));
  await Promise.all(removed.map((f) => rm(join(dir, f), { force: true })));
  return { status: "ok", file: name, bytes: size, removed };
}
