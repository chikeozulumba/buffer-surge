import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/**
 * 1. Custom SQL "pre" migrations (extensions) so Drizzle can use vector types.
 * 2. drizzle-kit migrations.
 * 3. Custom SQL "post" migrations (hypertables, indexes Drizzle cannot express).
 * Custom SQL files must be idempotent.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

async function runSqlDir(sql: postgres.Sql, dir: string) {
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  } catch {
    return;
  }
  for (const file of files) {
    console.log(`custom sql: ${path.basename(dir)}/${file}`);
    await sql.unsafe(await readFile(path.join(dir, file), "utf8"));
  }
}

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await runSqlDir(sql, path.join(root, "sql", "pre"));
  const migrationsFolder = path.join(root, "drizzle");
  const hasJournal = await readFile(path.join(migrationsFolder, "meta", "_journal.json")).then(
    () => true,
    () => false,
  );
  if (hasJournal) await migrate(drizzle(sql), { migrationsFolder });
  await runSqlDir(sql, path.join(root, "sql", "post"));
  console.log("migrations applied");
} finally {
  await sql.end();
}
