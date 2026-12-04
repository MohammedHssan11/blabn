// Completes the PILOT login created by scripts/phase3/bootstrap-admin.mjs, so one person can run a whole
// synthetic Maarif day alone: branch membership, the manager group (counts and closes) and the cashier group
// (sales figures) at Maarif, and the Excel designation (app_private.report_export_owners). Idempotent.
//
//   node scripts/pilot/finish-pilot-login.mjs --email <address> (--linked | --local) [--workdir <dir>]
//
// It runs the SQL through the Supabase CLI and prints only the resulting groups.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const email = (opt("email") ?? "").trim().toLowerCase();
if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email) || (!args.includes("--linked") && !args.includes("--local"))) {
  console.error("Usage: node scripts/pilot/finish-pilot-login.mjs --email <address> (--linked | --local [--workdir <dir>])");
  process.exit(2);
}
const sql = `
do $$
declare
  v_user uuid;
  v_branch uuid;
  v_org uuid;
begin
  select s.user_id, s.organization_id into v_user, v_org from public.staff_accounts s where lower(s.email) = '${email}' and s.is_active;
  if v_user is null then raise exception 'No active staff account for this email: run scripts/phase3/bootstrap-admin.mjs first'; end if;
  if not exists (select 1 from public.staff_group_assignments where staff_id = v_user and group_key = 'system_admin') then
    raise exception 'The pilot login must be the System Admin created by bootstrap-admin';
  end if;
  select id into v_branch from public.branches where organization_id = v_org and code = 'maarif' and operates_in_app;
  insert into public.branch_memberships (staff_id, branch_id) values (v_user, v_branch) on conflict do nothing;
  insert into public.staff_group_assignments (staff_id, branch_id, group_key) values
    (v_user, v_branch, 'manager'), (v_user, v_branch, 'cashier') on conflict do nothing;
  insert into app_private.report_export_owners (organization_id, staff_id) values (v_org, v_user)
    on conflict (organization_id) do update set staff_id = excluded.staff_id;
end $$`;
const report = `select string_agg(group_key || coalesce('@' || b.code, ''), ', ' order by group_key) as groups,
       (select count(*) from app_private.report_export_owners o join public.staff_accounts s on s.user_id = o.staff_id and lower(s.email) = '${email}') as excel_owner
from public.staff_group_assignments a join public.staff_accounts s on s.user_id = a.staff_id and lower(s.email) = '${email}'
left join public.branches b on b.id = a.branch_id;`;
const cli = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "supabase.cmd" : "supabase");
const workdir = opt("workdir") ? ["--workdir", opt("workdir")] : [];
const target = [args.includes("--linked") ? "--linked" : "--local", ...workdir];
// Each statement goes through stdin on its own: a multi-line argument does not survive the Windows command
// shell, and the CLI sends one prepared statement per call.
const query = (statement) => execFileSync(cli, ["db", "query", ...target, "-o", "json"], { input: statement, encoding: "utf8", shell: process.platform === "win32", stdio: ["pipe", "pipe", "inherit"] });
query(sql);
const out = query(report);
console.log(out.trim().split("\n").filter((l) => !/new version|recommend/i.test(l)).join("\n"));
