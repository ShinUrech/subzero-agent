import type { Db } from './db.js';

interface Row {
  service: string; host: string; runs: number; reached: number; handoff_runs: number;
  ai_runs: number; avg_s: number; avg_cost: number | null; blocked: number;
}

/**
 * Per service and host: how many runs, how many reached the confirm step, handoffs, AI use, cost.
 * "Works" = at least 4 of the latest 5 experiment runs reached the confirm step (agreed rule).
 */
export function report(db: Db): string {
  const rows = db.prepare(`
    SELECT service, host, COUNT(*) AS runs, SUM(reached_confirm) AS reached,
           SUM(CASE WHEN handoffs != '[]' THEN 1 ELSE 0 END) AS handoff_runs,
           SUM(ai_used) AS ai_runs, AVG(duration_s) AS avg_s,
           AVG(cost_chf_list) AS avg_cost, SUM(blocked_writes) AS blocked
    FROM runs WHERE mode = 'experiment' GROUP BY service, host ORDER BY service, host`).all() as unknown as Row[];

  const lines = ['service   host    runs reached handoffs ai-runs avg-s  avg-cost-CHF  blocked-writes'];
  for (const r of rows) {
    lines.push([
      r.service.padEnd(9), r.host.padEnd(7), String(r.runs).padStart(4), String(r.reached).padStart(7),
      String(r.handoff_runs).padStart(8), String(r.ai_runs).padStart(7), r.avg_s.toFixed(1).padStart(5),
      (r.avg_cost == null ? 'n/a' : r.avg_cost.toFixed(4)).padStart(13), String(r.blocked).padStart(15),
    ].join(' '));
  }

  lines.push('', 'Works? (latest 5 experiment runs per service, need 4 reaching the confirm step)');
  const services = db.prepare(`SELECT DISTINCT service FROM runs WHERE mode='experiment'`).all() as unknown as { service: string }[];
  for (const { service } of services) {
    const last = db.prepare(
      `SELECT reached_confirm FROM runs WHERE mode='experiment' AND service=? ORDER BY id DESC LIMIT 5`,
    ).all(service) as unknown as { reached_confirm: number }[];
    const ok = last.reduce((n, r) => n + r.reached_confirm, 0);
    const verdict = last.length < 5 ? `not enough runs yet (${last.length}/5)` : ok >= 4 ? 'WORKS' : 'does not work yet';
    lines.push(`  ${service.padEnd(9)} ${ok}/${last.length}  ${verdict}`);
  }

  const reasons = db.prepare(
    `SELECT service, failure_reason, COUNT(*) AS n FROM runs
     WHERE mode='experiment' AND failure_reason IS NOT NULL GROUP BY service, failure_reason ORDER BY service, n DESC`,
  ).all() as unknown as { service: string; failure_reason: string; n: number }[];
  if (reasons.length) {
    lines.push('', 'Failure reasons');
    for (const r of reasons) lines.push(`  ${r.service.padEnd(9)} ${r.failure_reason.padEnd(18)} ${r.n}`);
  }
  return lines.join('\n');
}
