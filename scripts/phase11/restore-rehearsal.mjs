// Phase 11 backup-and-restore rehearsal on a DISPOSABLE local stack (synthetic data only).
//
//   SUPABASE_DB_CONTAINER=supabase_db_<isolated> SUPABASE_STORAGE_CONTAINER=supabase_storage_<isolated> \
//   node scripts/phase11/restore-rehearsal.mjs
//
// 1. Fingerprints every table of the application schemas (public, app_private), auth.users and
//    storage.objects in the source database.
// 2. Takes a full logical backup (pg_dump -Fc) of the database, then restores it into a NEW database
//    (restore_rehearsal) in the same PostgreSQL server, and fingerprints it the same way.
// 3. Calls the daily-close report and the purchase-order list as a synthetic manager in both databases
//    and compares the answers.
// 4. Copies the stored Excel files out of the storage container and checks each completed export's
//    file against the SHA-256 recorded in report_exports (file recovery path).
// 5. Drops the rehearsal database.
// Limits: this is not the hosted platform's backup or point-in-time recovery, not a restore into a new
// Supabase project, and the storage copy is a file copy of the local backend. See PRODUCTION_READINESS.md.
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createReporter, run } from "../phase3/lib.mjs";

const db = process.env.SUPABASE_DB_CONTAINER;
const storage = process.env.SUPABASE_STORAGE_CONTAINER ?? db?.replace("supabase_db_", "supabase_storage_");
if (!db?.startsWith("supabase_db_") || db === "supabase_db_balaban-dev") throw new Error("Use an isolated local stack (SUPABASE_DB_CONTAINER).");
const { state, check } = createReporter();
const psql = (database, sql) => {
  const r = run("docker", ["exec", "-i", db, "psql", "-U", "postgres", "-d", database, "-AtX", "-v", "ON_ERROR_STOP=1"], { input: sql });
  if (r.status !== 0) throw new Error(`psql ${database}: ${r.stderr}`);
  return r.stdout.trim();
};
const FINGERPRINT = `
  select string_agg(format('%s.%s %s', n.nspname, c.relname,
    (xpath('/row/f/text()', query_to_xml(format('select count(*) || '':'' || coalesce(md5(string_agg(t::text, ''|'' order by t::text)), ''-'') as f from %I.%I t', n.nspname, c.relname), false, true, '')))[1]::text), E'\\n' order by n.nspname, c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and (n.nspname in ('public', 'app_private') or (n.nspname, c.relname) in (('auth', 'users'), ('storage', 'objects'), ('storage', 'buckets')));`;

console.log("1. Source fingerprint");
const source = psql("postgres", FINGERPRINT);
const tables = source.split("\n");
const rows = tables.reduce((n, line) => n + Number(line.split(" ")[1].split(":")[0]), 0);
check("source holds data to restore", rows > 100, `${tables.length} tables, ${rows} rows`);
console.log(`  ${tables.length} tables, ${rows} rows`);

console.log("2. Backup and restore into a separate database");
psql("postgres", "drop database if exists restore_rehearsal;");
let t0 = Date.now();
const dump = run("docker", ["exec", db, "pg_dump", "-U", "postgres", "-d", "postgres", "-Fc", "-f", "/tmp/p11-backup.dump"]);
check("pg_dump completed", dump.status === 0, dump.stderr);
const size = run("docker", ["exec", db, "stat", "-c", "%s", "/tmp/p11-backup.dump"]).stdout.trim();
const dumpSeconds = (Date.now() - t0) / 1000;
psql("postgres", "create database restore_rehearsal;");
t0 = Date.now();
const restore = run("docker", ["exec", db, "pg_restore", "-U", "postgres", "-d", "restore_rehearsal", "/tmp/p11-backup.dump"]);
const restoreSeconds = (Date.now() - t0) / 1000;
const restoreErrors = (restore.stderr.match(/^pg_restore: error:.*$/gm) ?? []);
console.log(`  dump ${size} bytes in ${dumpSeconds.toFixed(1)} s; restore in ${restoreSeconds.toFixed(1)} s; ${restoreErrors.length} restore error line(s)`);
for (const line of restoreErrors.slice(0, 8)) console.log(`    ${line.slice(0, 220)}`);
const restored = psql("restore_rehearsal", FINGERPRINT);
const diff = tables.filter((line, i) => restored.split("\n")[i] !== line);
check("every application table, auth.users and storage metadata are identical after restore", restored === source,
  diff.slice(0, 5).join("; "));

// Grants, row-level security, policies, function bodies and triggers. A NULL ACL (owner only, by default) and
// an explicit owner-only ACL are the same permissions, so both are written as "owner-default".
const OBJECTS = `select x from (
  select 'T ' || n.nspname || '.' || c.relname || ' ' || coalesce(nullif(c.relacl::text, format('{%s=arwdDxtm/%s}', pg_get_userbyid(c.relowner), pg_get_userbyid(c.relowner))), 'owner-default')
    || ' rls=' || c.relrowsecurity::text || ' owner=' || pg_get_userbyid(c.relowner) as x
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'app_private') and c.relkind in ('r', 'v', 'S')
  union all select 'F ' || p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, 'owner-default') || ' definer=' || p.prosecdef::text
    || ' owner=' || pg_get_userbyid(p.proowner) || ' ' || md5(pg_get_functiondef(p.oid))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'app_private') and p.prokind = 'f'
  union all select 'P ' || schemaname || '.' || tablename || '.' || policyname || ' ' || coalesce(qual, '') || coalesce(with_check, '') from pg_policies where schemaname in ('public', 'storage')
  union all select 'G ' || tgname || ' ' || tgrelid::regclass::text || ' ' || tgenabled::text from pg_trigger where not tgisinternal) s order by 1`;
const objSource = psql("postgres", OBJECTS).split("\n");
const objRestored = psql("restore_rehearsal", OBJECTS).split("\n");
const objDiff = objSource.filter((line, i) => objRestored[i] !== line);
check(`grants, RLS, policies, function bodies and triggers identical (${objSource.length} objects)`,
  objSource.length === objRestored.length && objDiff.length === 0, objDiff.slice(0, 3).join("; "));
// The restore errors are ownership and default-privilege statements on Supabase-managed schemas: the local
// "postgres" role cannot SET ROLE to supabase_admin. None may touch the application's own schemas.
const appErrors = restore.stderr.split("pg_restore: error:").filter((chunk) => /Command was:.*\b(public|app_private)\.[a-z_]+/.test(chunk)
  && !/OWNER TO|DEFAULT PRIVILEGES/.test(chunk));
check("no restore error concerns an application object", appErrors.length === 0, appErrors.slice(0, 2).join(" | ").slice(0, 300));

console.log("3. Same answers from the restored database");
const manager = psql("postgres", "select s.user_id from public.staff_accounts s join public.staff_group_assignments a on a.staff_id = s.user_id where a.group_key = 'system_admin' and s.is_active order by s.email limit 1");
const date = psql("postgres", "select coalesce(max(business_date)::text, '') from public.operating_days");
const asCaller = (database, sql) => psql(database, `begin;
  select set_config('request.jwt.claims', '{"sub":"${manager}","role":"authenticated"}', true);
  set local role authenticated;
  ${sql};
  rollback;`).split("\n").filter((l) => l && l !== "BEGIN" && l !== "ROLLBACK" && !l.startsWith("SET")).pop();
if (date) {
  const q = `select md5(public.app_operating_report('maarif', '${date}', date_trunc('month', date '${date}')::date)::text)`;
  check("daily-close report identical (as a signed-in administrator)", asCaller("postgres", q) === asCaller("restore_rehearsal", q));
}
const q2 = "select md5((public.app_purchase_orders('maarif', 500) - 'today' - 'local')::text)";
check("purchase-order list identical", asCaller("postgres", q2) === asCaller("restore_rehearsal", q2));

console.log("4. Report files");
const folder = mkdtempSync(path.join(os.tmpdir(), "balaban-p11-storage-"));
const copy = run("docker", ["cp", `${storage}:/mnt`, folder]);
check("storage files copied out of the container", copy.status === 0, copy.stderr);
const exportsList = psql("restore_rehearsal", "select file_path || ' ' || file_sha256 from public.report_exports where status = 'complete' and file_path is not null").split("\n").filter(Boolean);
let matched = 0;
for (const line of exportsList) {
  const [file, sha] = line.split(" ");
  const dir = path.join(folder, "mnt", "stub", "stub", "report-exports", ...file.split("/"));
  let ok = false;
  try {
    const versions = readdirSync(dir).filter((f) => statSync(path.join(dir, f)).isFile());
    ok = versions.some((v) => createHash("sha256").update(readFileSync(path.join(dir, v))).digest("hex") === sha);
  } catch { ok = false; }
  if (ok) matched += 1;
}
check("every completed export file matches its recorded SHA-256", exportsList.length > 0 && matched === exportsList.length, `${matched}/${exportsList.length}`);

psql("postgres", "drop database restore_rehearsal;");
run("docker", ["exec", db, "rm", "-f", "/tmp/p11-backup.dump"]);
console.log(`\n${state.checks} checks, ${state.failures} failed. Timings: dump ${dumpSeconds.toFixed(1)} s, restore ${restoreSeconds.toFixed(1)} s, backup ${size} bytes.`);
process.exit(state.failures ? 1 : 0);
