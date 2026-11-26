import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const audit = await readFile(new URL("./inspect.sql", import.meta.url), "utf8");
const migrations = new URL("../migrations/", import.meta.url);
const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
const objectKey = ({ kind, object }) => JSON.stringify([kind, object]);

async function snapshot() {
  const results = await db.exec(audit);
  return new Map(results.flatMap(result => result.rows).map(row => [objectKey(row), row]));
}

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
  `);
  let previous = await snapshot();
  const changes = new Map();
  for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
    const current = await snapshot();
    for (const key of new Set([...previous.keys(), ...current.keys()])) {
      const before = previous.get(key);
      const after = current.get(key);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      if (!changes.has(key)) changes.set(key, []);
      changes.get(key).push({ migration: file, change: !before ? "added" : !after ? "removed" : "changed" });
    }
    previous = current;
  }

  const objects = [...previous.entries()].map(([key, row]) => ({
    ...row, migrations: changes.get(key) ?? [],
  }));
  const removed = [...changes.entries()].filter(([key]) => !previous.has(key))
    .map(([key, migrations]) => {
      const [kind, object] = JSON.parse(key);
      return { kind, object, migrations };
    });
  process.stdout.write(JSON.stringify({ objects, removed }, null, 2) + "\n");
} finally {
  await db.close();
}
