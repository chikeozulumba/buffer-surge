// Proof that Surge can't write to Buffer: the client refuses mutations before
// any request leaves the process, and no source file in the repo contains a
// GraphQL mutation document.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { BufferMutationError, createBufferClient } from "./client.ts";
import { QUERIES } from "./queries.ts";

describe("Buffer is read-only", () => {
  it("every allow-listed document is a single query operation", () => {
    for (const [name, q] of Object.entries(QUERIES)) {
      expect(q.document.trimStart(), name).toMatch(/^query\s+\w+/);
      expect(q.document, name).not.toMatch(/\bmutation\b|\bsubscription\b/i);
    }
  });

  it("refuses a mutation even if one is slipped into the allow-list, without calling Buffer", async () => {
    const fetchMock = vi.fn();
    const client = createBufferClient({ accessToken: "tok", fetch: fetchMock });
    const queries = QUERIES as unknown as Record<string, { document: string }>;
    const original = queries.account?.document ?? "";
    try {
      for (const doc of [
        'mutation CreatePost { createPost(input: { text: "hi" }) { __typename } }',
        "query Account { account { id } } mutation DeletePost { deletePost(id: 1) }",
        "subscription S { posts { id } }",
      ]) {
        if (queries.account) queries.account.document = doc;
        await expect(client.query("account")).rejects.toThrow(BufferMutationError);
      }
    } finally {
      if (queries.account) queries.account.document = original;
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("no source file contains a GraphQL mutation", async () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const skip = new Set(["node_modules", "dist", ".turbo", ".wrangler", ".venv", ".git"]);
    const offenders: string[] = [];

    async function walk(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (
          /\.(ts|tsx|py|graphql|gql)$/.test(entry.name) &&
          !/\.test\.tsx?$/.test(entry.name)
        ) {
          const text = await readFile(full, "utf8");
          // A mutation operation: `mutation {`, `mutation Name {` or `mutation Name(`.
          if (/\bmutation\s*(\w+\s*)?[({]/i.test(text)) offenders.push(path.relative(root, full));
        }
      }
    }
    for (const dir of ["apps", "packages", "services"]) await walk(path.join(root, dir));
    expect(offenders).toEqual([]);
  });
});
