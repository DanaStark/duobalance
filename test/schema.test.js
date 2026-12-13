import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const creator = "00000000-0000-4000-8000-000000000001";
const partner = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const separate = "00000000-0000-4000-8000-000000000004";
const personal = "00000000-0000-4000-8000-000000000011";
const shared = "00000000-0000-4000-8000-000000000012";
const event = "00000000-0000-4000-8000-000000000013";

test("PostgreSQL enforces privacy, delegation, completion and event permissions", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
  `);
  await db.exec(
    await readFile(new URL("../schema.sql", import.meta.url), "utf8"),
  );
  for (const id of [creator, partner, outsider, separate]) {
    await db.query("insert into auth.users (id) values ($1)", [id]);
  }
  async function signIn(id) {
    await db.exec(id ? "set role authenticated" : "set role anon");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [
      id ?? "",
    ]);
  }
  async function rows(sql, params) {
    return (await db.query(sql, params)).rows;
  }
  const makeTask = (id, space, assignees, count) =>
    db.query(
      `
    insert into tasks (id, author, pair_id, title, space, assignees, due, priority, points, category, count)
    values ($1, auth.uid(), case when $2 = 'shared' then
      (select pair_id from profiles where id = auth.uid()) end, 'Проверка', $2, $3, '2026-12-13', 3, 3, 'Быт', $4)
  `,
      [id, space, assignees, count],
    );
  const move = (id, status) =>
    db.query("select move_task($1, $2)", [id, status]);

  await signIn(null);
  await assert.rejects(
    () => db.query("select * from tasks"),
    /permission denied/,
  );
  await assert.rejects(
    () => db.query("select join_pair('')"),
    /permission denied/,
  );
  await signIn(creator);
  assert.equal((await rows("select * from profiles")).length, 1);
  await makeTask(personal, "private", [creator], false);
  await makeTask(shared, "shared", [creator], true);
  const [{ invite_code: invite }] = await rows(
    "select invite_code from profiles",
  );
  await signIn(partner);
  assert.equal((await rows("select * from tasks")).length, 0);
  await db.query("select join_pair($1)", [invite.toUpperCase()]);
  assert.deepEqual(await rows("select id from tasks"), [{ id: shared }]);
  await assert.rejects(() => move(personal, "Выполнена"), /Нет доступа/);

  await signIn(creator);
  await assert.rejects(
    () => makeTask(separate, "private", [partner], false),
    /row-level security/,
  );
  await assert.rejects(
    () => db.query("update tasks set status = 'Выполнена'"),
    /permission denied/,
  );
  await db.query("update tasks set assignees = $1 where id = $2", [
    [creator, partner],
    shared,
  ]);
  await move(shared, "Выполнена");
  assert.deepEqual(
    await rows(
      "select status, completed_at, completed from tasks where id = $1",
      [shared],
    ),
    [{ status: "В процессе", completed_at: null, completed: [creator] }],
  );
  await db.query(
    `insert into events (id, author, pair_id, title, due)
    select $1, id, pair_id, 'Планы', '2026-12-13' from profiles where id = auth.uid()`,
    [event],
  );
  await assert.rejects(
    () => db.query("select respond_event($1, 'Подтверждено')", [event]),
    /Нет доступа/,
  );

  await signIn(partner);
  assert.equal(
    (
      await db.query("update tasks set title = 'Чужая задача' where id = $1", [
        shared,
      ])
    ).affectedRows,
    0,
  );
  assert.equal(
    (await db.query("delete from tasks where id = $1", [shared])).affectedRows,
    0,
  );
  await move(shared, "Выполнена");
  const [done] = await rows(
    "select status, completed_at from tasks where id = $1",
    [shared],
  );
  assert.equal(done.status, "Выполнена");
  assert.ok(done.completed_at);
  await move(shared, "К выполнению");
  assert.deepEqual(
    await rows("select completed, completed_at from tasks where id = $1", [
      shared,
    ]),
    [{ completed: [creator], completed_at: null }],
  );
  await db.query("select respond_event($1, 'Подтверждено')", [event]);
  assert.deepEqual(await rows("select response from events"), [
    { response: "Подтверждено" },
  ]);

  await signIn(outsider);
  assert.deepEqual(await rows("select id from tasks"), []);
  assert.deepEqual(await rows("select id from events"), []);
  await assert.rejects(() => move(shared, "Выполнена"), /Нет доступа/);
  await assert.rejects(
    () => db.query("select join_pair($1)", [invite]),
    /Проверьте код/,
  );
  const [{ invite_code: outsiderInvite }] = await rows(
    "select invite_code from profiles",
  );
  await signIn(separate);
  await db.query("select join_pair($1)", [outsiderInvite]);
  assert.deepEqual(await rows("select id from tasks"), []);
  assert.deepEqual(await rows("select id from events"), []);

  await signIn(creator);
  await db.query("update tasks set assignees = $1 where id = $2", [
    [creator],
    shared,
  ]);
  assert.deepEqual(
    await rows("select status, completed from tasks where id = $1", [shared]),
    [{ status: "Выполнена", completed: [creator] }],
  );
});
