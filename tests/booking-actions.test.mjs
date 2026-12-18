import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

test("admin booking history supports multi-step undo without losing payments or other records", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const admin = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  const driver = "00000000-0000-4000-8000-000000000003";
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
  `);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(name,dir),"utf8"));
  }
  await db.exec(`
    insert into auth.users(id) values ('${admin}'), ('${other}'), ('${driver}');
    insert into public.user_profiles(id,role,full_name,email) values
      ('${admin}','admin','Admin','admin@example.test'), ('${other}','admin','Other','other@example.test'),
      ('${driver}','driver','Driver','driver@example.test');
    set role authenticated;
  `);
  const login = id => one("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  await login(admin);
  await one("select public.admin_save_booking_rates('11','9')");
  await one("select public.admin_set_parking_capacity('covered','2042-04-01',1)");
  const create = async plate => (await one("select public.admin_save_booking(null,null,$1) id", [JSON.stringify({
    name:"Demo Driver", phone:"+60123456789", type:"covered", start:"2042-04-02T09:00+08", end:"2042-04-03T09:00+08",
    vehicles:[{ plate,model:"Myvi" }],
  })])).id;
  const id = await create("TST101");
  const detail = async () => (await one("select public.admin_booking_detail($1) d",[id])).d;
  const record = async () => (await detail()).booking;
  const options = async key => (await one("select public.admin_booking_undo_options($1) opts",[key])).opts;
  const undo = token => one("select public.admin_undo_booking_action($1) id",[token]);
  async function apply(op, actual = null, version = null, ref = null) {
    const b = await record();
    return one("select public.admin_perform_booking_action($1,$2,$3,$4,'Test reason',null,'{}',$5)",
      [id,version ?? b.updated_at,op,actual,ref ?? b.reference]);
  }
  const stays = async (from, to, actual = true, page = 1) =>
    (await one("select public.admin_parking_records($1,$2,$3,$4) data", [from,to,actual,page])).data;
  const initial = await record();
  assert.equal((await stays("2042-04-01","2042-04-04",false)).total,0);
  await apply("confirm");
  const scheduled = await stays("2042-04-03","2042-05-01",false);
  assert.equal(scheduled.total,1);
  assert.equal(scheduled.vehicles,1);
  assert.equal(scheduled.rows[0].customer,"Demo Driver");
  assert.deepEqual(scheduled.rows[0].plates,["TST101"]);
  assert.equal((await stays("2042-04-02","2042-04-03")).total,0);
  await assert.rejects(stays("2042-04-04","2042-04-03"), {code:"22023"});
  const first = (await options(id))[0];
  assert.equal(first.operation,"confirm");
  await login(driver);
  await assert.rejects(stays("2042-04-02","2042-04-03",false), {code:"42501"});
  await assert.rejects(undo(first.token), { code:"42501" });
  await assert.rejects(one("select public.admin_perform_booking_action($1,now(),'check_in')",[id]), { code:"42501" });
  await assert.rejects(options(null), { code:"42501" });
  await assert.rejects(one("select * from booking_private.booking_undo"), { code:"42501" });
  await login(other);
  assert.deepEqual(await options(id), []);
  await assert.rejects(undo(first.token), { code:"BU001" });
  await login(admin);
  await undo(first.token);
  assert.equal((await record()).status,initial.status);
  await assert.rejects(undo(first.token), { code:"BU001" });
  await apply("confirm");
  await assert.rejects(apply("check_in",null,initial.updated_at), { code:"AV005" });
  await assert.rejects(apply("check_in","2099-01-01T12:00+08"), { code:"BT001" });
  await apply("check_in","2025-12-12T21:17+08");
  assert.equal(Date.parse((await record()).checked_in_at),Date.parse("2025-12-12T13:17Z"));
  assert.equal((await stays("2025-12-13","2025-12-13")).rows[0].exit_at,null);
  assert.equal((await stays("2099-01-01","2099-01-01")).total,0);
  await assert.rejects(apply("check_in"), { code:"AV004" });
  await undo((await options(id))[0].token);
  assert.equal((await record()).checked_in_at,null);
  assert.equal((await stays("2025-12-12","2025-12-13")).total,0);
  await apply("check_in","2025-12-12T21:17+08");
  await assert.rejects(apply("check_out","2025-12-12T21:17+08"), { code:"BT002" });
  await assert.rejects(apply("check_out","2025-12-11T12:00+08"), { code:"BT002" });
  await assert.rejects(apply("check_out","2099-01-01T12:00+08"), { code:"BT001" });
  await apply("check_out","2025-12-13T00:00+08");
  assert.equal((await stays("2025-12-13","2025-12-13")).total,0);
  assert.equal((await stays("2025-12-11","2025-12-11")).total,0);
  assert.equal((await stays("2025-12-12","2025-12-12")).total,1);
  await undo((await options(id))[0].token);
  await apply("check_out","2025-12-13T09:39+08");
  assert.equal((await stays("2025-12-13","2025-12-13")).total,1);
  const history = await stays("2025-11-30","2026-01-01");
  assert.equal(history.total,1);
  assert.equal(Date.parse(history.rows[0].exit_at),Date.parse("2025-12-13T01:39Z"));
  assert.deepEqual((await stays("2025-11-30","2026-01-01",true,2)).rows,[]);
  assert.equal((await stays("2042-04-02","2042-04-03",false)).total,0);
  assert.equal((await record()).status,"completed");
  assert.equal(Date.parse((await record()).checked_out_at),Date.parse("2025-12-13T01:39Z"));
  await undo((await options(id))[0].token);
  assert.equal((await record()).checked_out_at,null);
  await apply("cancel");
  assert.equal((await record()).status,"cancelled");
  const cancel = (await options(id))[0];
  const second = await create("TST102");
  await one("select public.admin_booking_transition(id,updated_at,'confirm',null,false) from public.bookings where id=$1", [second]);
  await assert.rejects(undo(cancel.token), { code:"AV001" });
  assert.equal((await record()).status,"cancelled");
  await one("select public.admin_booking_transition(id,updated_at,'cancel','Test',false) from public.bookings where id=$1",[second]);
  await undo(cancel.token);
  assert.equal((await record()).status,"confirmed");
  assert.equal((await record()).cancellation_reason,null);
  await apply("check_out");
  const previousOptions = await options(id);
  assert.deepEqual(previousOptions.map(o => o.operation), ["check_out","check_in","confirm"]);
  assert.deepEqual(previousOptions[2].later, ["check_out","check_in"]);
  await one("select public.admin_record_payment(gen_random_uuid(),$1,'payment','3.50','cash',current_date,null,null)", [id]);
  assert.deepEqual(await options(id),previousOptions);
  const payments = async () => (await one("select public.admin_booking_payments($1) p",[id])).p;
  const prior = await payments();
  const before = await detail();
  await assert.rejects(apply("delete",null,null,"AVP-999999"),{code:"BR003"});
  await apply("delete");
  assert.equal(await detail(),null);
  const saved = (await options(null))[0];
  assert.equal(saved.reference,initial.reference);
  assert.deepEqual(Object.keys(saved).sort(), ["operation","performed_at","reference","token"]);
  assert.equal((await undo(saved.token)).id,id);
  const restored = await detail();
  assert.equal(restored.booking.reference,initial.reference);
  assert.equal(restored.booking.checked_out_at,before.booking.checked_out_at);
  assert.deepEqual(restored.vehicles,before.vehicles);
  assert.deepEqual(await payments(),prior);
  assert.ok(restored.history.some(e=>e.table_name==="booking_undo" && e.new_data.operation==="delete"));
  assert.deepEqual(await options(null),[]);
  await assert.rejects(undo(saved.token),{code:"BU001"});

  // Restoring deletion also restores the earlier undo history. A token from an
  // old dialog cannot silently roll back a different chain of later actions.
  await assert.rejects(undo(previousOptions[2].token), {code:"BU001"});
  let current = await options(id);
  assert.deepEqual(current.map(o => o.operation), ["check_out","check_in","confirm"]);
  await undo(current[1].token);
  assert.equal((await record()).status,"confirmed");
  assert.equal((await record()).checked_in_at,null);
  assert.equal((await record()).checked_out_at,null);
  assert.deepEqual(await payments(),prior);
  assert.deepEqual((await options(id)).map(o => o.operation), ["confirm"]);
  const oldConfirmation = (await options(id))[0].token;
  await apply("check_in");
  await assert.rejects(undo(oldConfirmation),{code:"BU001"});
  await login(other);
  assert.deepEqual(await options(id),[]);
  await apply("check_out");
  const otherCheckout = (await options(id))[0].token;
  await login(admin);
  assert.deepEqual(await options(id),[]);
  await assert.rejects(undo(otherCheckout),{code:"BU001"});
  await login(other);
  await undo(otherCheckout);
  await login(admin);
  await apply("check_out");
  current = await options(id);
  await undo(current[2].token);
  assert.equal((await record()).status,initial.status);
  assert.equal((await record()).checked_in_at,null);
  assert.deepEqual(await payments(),prior);
  assert.deepEqual(await options(id),[]);
  await apply("confirm");
  await apply("cancel");
  await undo((await options(id))[0].token);
  assert.equal((await options(id))[0].operation, "confirm");
  await undo((await options(id))[0].token);
  assert.equal((await record()).status,initial.status);
  await apply("confirm");
  await apply("check_in");
  await apply("check_out");
  assert.deepEqual(await payments(),prior);

  const edit = (bookingId, ref, token = null) => one(
    "select public.admin_edit_booking_reference(id, updated_at, $2, $3) from public.bookings where id=$1",
    [bookingId, ref, token]);
  async function conflict(bookingId, ref, token = null) {
    let warning;
    await assert.rejects(edit(bookingId, ref, token), error => {
      assert.equal(error.code, "BR002");
      warning = JSON.parse(error.detail);
      return true;
    });
    return warning;
  }
  await edit(second, "294");
  const warning = await conflict(id, "avp-000294");
  assert.equal(warning.currentCount, 1);
  assert.equal((await record()).reference, initial.reference);
  await login(other);
  await conflict(id, "294", warning.challenge);
  await login(admin);
  await edit(second, "295");
  const alias = await conflict(id, "294", warning.challenge);
  assert.equal(alias.currentCount, 0);
  assert.equal(alias.aliasCount, 1);
  await conflict(id, "295", alias.challenge);
  await edit(id, "294", alias.challenge);
  const share = await conflict(second, "294");
  await edit(second, "294", share.challenge);
  const matches = await one("select public.admin_list_bookings('AVP-000294',null,null,null,null,null,null,null,1) data");
  assert.deepEqual(matches.data.rows.map(r => r.id).sort(), [id,second].sort());
  assert.deepEqual(await payments().then(p => p.records.map(r=>r.id)), prior.records.map(r=>r.id));
  assert.ok((await detail()).history.some(e => e.table_name === "booking_reference_override"));
  await apply("delete");
  assert.equal((await one("select reference from public.bookings where id=$1", [second])).reference,"AVP-000294");
  await undo((await options(null))[0].token);
  assert.equal((await record()).reference, "AVP-000294");
  await db.exec("reset role; alter sequence public.booking_reference_seq restart with 294");
  await db.exec("set role authenticated");
  const next = await create("TST103");
  assert.equal((await one("select reference from public.bookings where id=$1", [next])).reference, "AVP-000296");
});
