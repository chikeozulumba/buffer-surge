import { chmod, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backupDatabase, backupName, expiredBackups } from "./db-backup.ts";

const AT = new Date("2026-11-07T03:00:00Z");

/** A stand-in pg_dump: writes its arguments to --file, or fails when asked. */
async function fakePgDump(dir: string, fail = false) {
  const path = join(dir, "pg_dump");
  await writeFile(
    path,
    fail
      ? "#!/bin/sh\necho 'connection refused' >&2\nexit 1\n"
      : // The last argument is the database URL; --file= names the output.
        '#!/bin/sh\nfor a in "$@"; do case "$a" in --file=*) f=$(echo "$a" | cut -c8-);; esac; done\necho "$@" > "$f"\n',
  );
  await chmod(path, 0o755);
  return path;
}

describe("database backups", () => {
  it("names one dump per UTC day and keeps the newest seven", () => {
    expect(backupName(AT)).toBe("forecast-2026-11-07.dump");
    const files = [
      ...Array.from({ length: 9 }, (_, i) => `forecast-2026-11-0${i + 1}.dump`),
      "notes.txt",
      ".forecast-2026-11-09.dump.partial",
    ];
    expect(expiredBackups(files)).toEqual(["forecast-2026-11-01.dump", "forecast-2026-11-02.dump"]);
  });

  it("is off without a backup directory", async () => {
    expect(await backupDatabase({ databaseUrl: "postgres://x", dir: undefined })).toEqual({
      status: "skipped",
      reason: "no-backup-dir",
    });
  });

  it("dumps in custom format, then prunes old dumps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "backup-"));
    const bin = await mkdtemp(join(tmpdir(), "bin-"));
    for (let d = 1; d <= 7; d++) await writeFile(join(dir, `forecast-2026-10-0${d}.dump`), "old");
    const result = await backupDatabase({
      databaseUrl: "postgres://db.internal/surge",
      dir,
      pgDump: await fakePgDump(bin),
      now: () => AT,
    });
    expect(result).toMatchObject({
      status: "ok",
      file: "forecast-2026-11-07.dump",
      removed: ["forecast-2026-10-01.dump"],
    });
    const args = await readFile(join(dir, "forecast-2026-11-07.dump"), "utf8");
    expect(args).toContain("--format=custom");
    expect(args).toContain("postgres://db.internal/surge");
    expect((await readdir(dir)).filter((f) => f.endsWith(".dump"))).toHaveLength(7);
  });

  it("leaves no partial file when pg_dump fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "backup-"));
    const bin = await mkdtemp(join(tmpdir(), "bin-"));
    await expect(
      backupDatabase({
        databaseUrl: "postgres://x",
        dir,
        pgDump: await fakePgDump(bin, true),
        now: () => AT,
      }),
    ).rejects.toThrow(/exited 1: connection refused/);
    expect(await readdir(dir)).toEqual([]);
  });
});
