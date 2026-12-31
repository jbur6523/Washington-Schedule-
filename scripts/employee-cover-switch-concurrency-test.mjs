// Run with node scripts/employee-cover-switch-concurrency-test.mjs.
// Every session below connects to a new, socket-only PostgreSQL cluster,
// never to the Supabase project's database. No credentials or HTTP requests.
import "./assert-local-supabase.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

function session(args) {
  const child = spawn("docker", ["exec", "-i", "--user", "postgres", "supabase_db_whhs-schedule-local", ...args],
    { windowsHide: true });
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.once("close", (code) => resolve({ code, output: output.trim(), errors }));
  });
  return {
    input: child.stdin, done,
    async waitFor(pattern) {
      for (let i = 0; i < 200; i++) {
        const match = output.match(pattern);
        if (match) return match[0];
        if (child.exitCode !== null) break;
        await delay(50);
      }
      throw new Error(`Session did not become ready: ${errors}`);
    }
  };
}

// The shell owns the cluster from creation to shutdown. Closing stdin (also
// when the node process exits) runs the trap and removes just its private dir.
const cluster = session(["sh", "-eu", "-c", `
  scratch=$(mktemp -d /tmp/whhs_cover_XXXXXXXXXX)
  case "$(realpath "$scratch")" in /tmp/whhs_cover_??????????) ;; *) exit 1 ;; esac
  cleanup() {
    if [ -f "$scratch/data/postmaster.pid" ]; then
      pg_ctl -D "$scratch/data" -m immediate -w stop >/dev/null || exit 1
    fi
    rm -rf -- "$scratch"
  }
  trap cleanup EXIT
  initdb -D "$scratch/data" --no-locale -E UTF8 --no-sync --auth-local=trust --auth-host=reject >/dev/null
  pg_ctl -D "$scratch/data" -o "-k $scratch -p 55452 -c listen_addresses= -F" -l "$scratch/log" -w start >/dev/null
  echo "$scratch"
  read -r finish || true
`]);

let socket;
function client() {
  assert.match(socket, /^\/tmp\/whhs_cover_[a-zA-Z0-9]{10}$/);
  return session(["psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres", "-p", "55452",
    "-h", socket, "-v", "ON_ERROR_STOP=1"]);
}

async function query(sql, allowError = false) {
  const db = client();
  db.input.end(sql + "\n");
  const result = await db.done;
  if (allowError) return result;
  assert.equal(result.code, 0, result.errors);
  return result.output;
}

function asUser(n, sql) {
  return `begin;
    set local statement_timeout = '12s';
    set local application_name = 'cover_contender';
    set local role authenticated;
    select set_config('request.jwt.claim.sub',md5('user'||${n})::uuid::text,true) as actor \\gset
    ${sql};
    commit;`;
}

// Force real contention: hold an uncommitted change until all workers block.
// A timeout or a deadlock is a test failure, never an expected rejection.
async function blockedBy(change, contenders) {
  const gate = client();
  gate.input.write(`begin; ${change};\n\\echo ready\n`);
  let workers;
  let ready = false;
  try {
    await gate.waitFor(/ready/);
    workers = Promise.all(contenders.map((sql) => query(sql, true)));
    const deadline = Date.now() + 7000;
    while (await query(`select count(*) from pg_stat_activity
      where application_name='cover_contender' and wait_event_type='Lock';`) !== String(contenders.length)) {
      assert.ok(Date.now() < deadline, "Every contender must reach the lock barrier");
      await delay(30);
    }
    ready = true;
  } finally {
    gate.input.end(ready ? "commit;\n" : "rollback;\n");
    const result = await gate.done;
    assert.equal(result.code, 0, result.errors);
  }
  return workers;
}

function race(lockTarget, a, b) {
  return blockedBy(`select id from public.${lockTarget} for update`, [a, b]);
}

function post(day, key) {
  return asUser(1, `select array_to_json(public.post_shift_requests(
    md5('dept')::uuid, md5('version')::uuid, array['coverage_requested','switch_requested'],
    null, null, '2027-02-0${day}', 'day_shift', '06:30','19:00', null, md5('${key}')::uuid))`);
}

async function duplicatePost(day, keyA, keyB) {
  const results = await race("departments", post(day, keyA), post(day, keyB));
  for (const item of results) assert.equal(item.code, 0, item.errors);
  assert.equal(results[0].output, results[1].output);
  assert.equal(await query(`select count(distinct o.id), count(r.id) from public.user_schedule_overrides o
    join public.shift_requests r on r.user_schedule_override_id=o.id where o.shift_date='2027-02-0${day}';`), "1|2");
  console.log(`PASS simultaneous Both, ${keyA === keyB ? "same" : "distinct"} intent keys`);
  return JSON.parse(results[0].output)[0];
}

async function decisionRace(id, cancel) {
  const rev = await query(`select updated_at from public.shift_requests where id='${id}';`);
  const submit = async (n) => query(asUser(n, `select public.submit_shift_offer(
    '${id}', '${rev}', 'coverage', null, null, null, null, null, null, null, gen_random_uuid())->>'id'`));
  const [one, two] = await Promise.all([submit(2), submit(3)]);
  const accept = (offer) => asUser(1, `select public.respond_to_shift_request_offer('${offer}','accepted')`);
  const other = cancel ? asUser(1, `select public.cancel_shift_request('${id}','${rev}')`) : accept(two);
  const results = await race(`shift_requests where id='${id}'`, accept(one), other);
  const failed = results.filter((result) => result.code !== 0);
  assert.equal(failed.length, 1, JSON.stringify(results));
  assert.match(failed[0].errors, /Offer response is not permitted|Request is no longer cancellable/);
  const states = await query(`select r.status, string_agg(o.status::text, ',' order by o.status::text)
    from public.shift_requests r join public.shift_request_offers o on r.id=o.shift_request_id
    where r.id='${id}' group by r.status;`);
  const winner = results.find((result) => result.code === 0).output;
  assert.ok(winner === one || winner === (cancel ? id : two));
  assert.equal(states, winner === id ? "cancelled|cancelled,cancelled" : "resolved|accepted,cancelled");
  console.log(`PASS ${cancel ? "accept vs cancel" : "sibling acceptances"}: ${states}`);
}

async function expectConflict(label, change, command, expected) {
  const [result] = await blockedBy(change, [command]);
  assert.notEqual(result.code, 0, label);
  assert.match(result.errors, expected);
  console.log(`PASS ${label}`);
}

async function stalePostRace() {
  const [id] = JSON.parse(await query(post(3, "first")));
  await expectConflict("new key cannot undo a cancellation in flight",
    `set local request.jwt.claim.sub to '${await query("select md5('user1')::uuid;")}';
     select public.cancel_shift_request(id,updated_at) from public.shift_requests where id='${id}'`,
    post(3, "second"), /Request has changed/);
  assert.equal(await query(`select status from public.shift_requests where id='${id}';`), "cancelled");
}

async function eligibilityRaces() {
  await query(`insert into public.schedule_entries values (md5('entry')::uuid,md5('dept')::uuid,
    md5('version')::uuid,md5('user1')::uuid,'scheduled','2027-02-04','day_shift','06:30','19:00',false);`);
  const id = await query(asUser(1, `select (public.post_shift_requests(
    md5('dept')::uuid,md5('version')::uuid,array['coverage_requested'],md5('entry')::uuid,
    null,null,null,null,null,null,gen_random_uuid()))[1]`));
  const rev = await query(`select updated_at from public.shift_requests where id='${id}';`);
  const offer = await query(asUser(2, `select public.submit_shift_offer('${id}', '${rev}', 'coverage',
    null,null,null,null,null,null,null,gen_random_uuid())->>'id'`));
  const accept = asUser(1, `select public.respond_to_shift_request_offer('${offer}','accepted')`);
  await expectConflict("offerer deactivated while accepting",
    "update public.staff_profiles set is_active=false where id=md5('user2')::uuid", accept, /Offer is not permitted/);
  await query("update public.staff_profiles set is_active=true where id=md5('user2')::uuid;");
  await expectConflict("offerer lost membership while accepting",
    "update public.department_memberships set department_id=md5('other')::uuid where profile_id=md5('user2')::uuid",
    accept, /Offer is not permitted/);
  await query("update public.department_memberships set department_id=md5('dept')::uuid where profile_id=md5('user2')::uuid;");
  await expectConflict("assignment removed while accepting",
    `insert into public.user_schedule_overrides (department_id, staff_profile_id, base_schedule_entry_id, override_type)
     values (md5('dept')::uuid,md5('user1')::uuid,md5('entry')::uuid,'remove_self')`,
    accept, /Shift is no longer available/);
  assert.equal(await query(`select r.status, o.status from public.shift_requests r join public.shift_request_offers o
    on o.shift_request_id=r.id where o.id='${offer}';`), "active|offered");
}

try {
  socket = await cluster.waitFor(/\/tmp\/whhs_cover_[a-zA-Z0-9]{10}/);
  assert.equal(await query("show listen_addresses;"), "");
  await query(readFileSync("supabase/local/employee-cover-race-fixture.sql", "utf8"));
  await query(readFileSync("supabase/migrations/20261231050102_employee_cover_switch_transactions.sql", "utf8"));
  await decisionRace(await duplicatePost(1, "retry", "retry"), false);
  await decisionRace(await duplicatePost(2, "intent-a", "intent-b"), true);
  await stalePostRace();
  await eligibilityRaces();
} finally {
  cluster.input.end();
  const cleanup = await cluster.done;
  assert.equal(cleanup.code, 0, cleanup.errors);
}
