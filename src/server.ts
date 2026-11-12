/**
 * Web API + static pages for PRODUCT mode. Plain node:http, no framework.
 * Put it behind HTTPS (reverse proxy) on the VM; never expose it over plain HTTP on the internet.
 * Request bodies (which contain passwords) are never logged.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { auditStatement, MAX_CSV_BYTES, type AuditResult } from './audit.js';
import { GenericRun } from './generic.js';
import { ProductRun, type Deps } from './product.js';
import type { Service } from './types.js';

export interface AppOptions { deps: Deps; passcode: string; webDir?: string }

const SERVICES: { id: Service; label: string }[] = [
  { id: 'netflix', label: 'Netflix' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'disney', label: 'Disney+' },
  { id: 'github', label: 'GitHub' },
];
const STATIC: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/dashboard': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.js': ['dashboard.js', 'text/javascript; charset=utf-8'],
  '/sample.csv': ['../samples/statement.csv', 'text/csv; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
};
const sha = (s: string) => createHash('sha256').update(s).digest();

export function createApp({ deps, passcode, webDir }: AppOptions): Server {
  const dir = webDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
  const runs = new Map<string, ProductRun | GenericRun>();
  const hits = new Map<string, number[]>();
  let auditLog: { ip: string; at: number }[] = [];
  const audits = new Map<string, { status: 'running' | 'done' | 'failed'; result?: AuditResult; error?: string; at: number }>();

  const sweep = setInterval(() => {
    for (const [id, r] of runs) {
      const age = Date.now() - (r.finishedAt ?? r.createdAt);
      if ((r.finishedAt && age > 15 * 60_000) || (!r.finishedAt && r.status === 'created' && age > 10 * 60_000)) runs.delete(id);
    }
  }, 60_000);
  sweep.unref();

  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage, max = 16_384) => new Promise<Record<string, unknown>>((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
  const tooMany = (ip: string) => {
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    recent.push(now); hits.set(ip, recent);
    return recent.length > 12;
  };
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

  return createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.ytimg.com; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'");
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;

    try {
      if (req.method === 'GET' && STATIC[path]) {
        const [file, type] = STATIC[path]!;
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
        return res.end(await readFile(join(dir, file)));
      }
      const agentOn = !!deps.demoOwner && (!!deps.aiAgent || deps.agentMode === 'session' || (deps.agentMode === 'api' && !!deps.apiAgent));
      if (req.method === 'GET' && path === '/api/config') {
        return json(res, 200, { adSeconds: deps.adSeconds, services: SERVICES, demo: !!deps.demoOwner, ai: agentOn, audit: !!deps.audit, generic: !!deps.generic, agent: deps.agentMode ?? (deps.aiAgent ? 'spawn' : 'none'), open: !!deps.openDemo });
      }
      // Session mode: the Claude session driving the demo polls this to learn that the owner clicked Cancel.
      // Same-computer only, and it carries no secrets (a port, a path, instructions).
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
      if (req.method === 'GET' && path === '/api/pending') {
        if (!local) return json(res, 403, { error: 'Local only.' });
        const waiting = [...runs.values()].find((r) => r.pending);
        return json(res, 200, { pending: waiting?.pending ?? null });
      }

      // Statement audit (the subscription-audit skill): upload a CSV, poll for the list. Same-computer only; read-only; cancels nothing.
      if (req.method === 'POST' && path === '/api/audit') {
        if (!local && !deps.auditPublic) return json(res, 403, { error: 'Local only.' });
        if (!deps.audit) return json(res, 404, { error: 'Statement reading is not enabled.' });
        if (!local && deps.auditPublic) {   // every public call spends API money: per-IP and per-day caps
          const now = Date.now(), ip = req.socket.remoteAddress ?? '?';
          auditLog = auditLog.filter((e) => now - e.at < 86_400_000);
          if (auditLog.length >= deps.auditPublic.perDay) return json(res, 429, { error: 'Statement reading is at capacity today. Try again tomorrow.' });
          if (auditLog.filter((e) => e.ip === ip && now - e.at < 3_600_000).length >= deps.auditPublic.perIpPerHour) return json(res, 429, { error: 'Too many statements from your address. Try again in an hour.' });
          auditLog.push({ ip, at: now });
        }
        if ([...audits.values()].some((a) => a.status === 'running')) return json(res, 429, { error: 'A statement is already being read.' });
        const csv = str((await readBody(req, MAX_CSV_BYTES + 2_000)).csv, MAX_CSV_BYTES + 1);
        const id = randomUUID();
        const job: { status: 'running' | 'done' | 'failed'; result?: AuditResult; error?: string; at: number } = { status: 'running', at: Date.now() };
        audits.set(id, job);
        auditStatement(csv, deps.audit).then((r) => { job.result = r; job.status = 'done'; }, (e: unknown) => { job.error = e instanceof Error ? e.message : 'Could not read the statement.'; job.status = 'failed'; });
        return json(res, 202, { id });
      }
      const am = path.match(/^\/api\/audit\/([0-9a-f-]{36})$/);
      if (req.method === 'GET' && am) {
        if (!local && !deps.auditPublic) return json(res, 403, { error: 'Local only.' });
        const a = audits.get(am[1]!);
        return a ? json(res, 200, { status: a.status, result: a.result ?? null, error: a.error ?? null }) : json(res, 404, { error: 'Unknown audit.' });
      }

      // "Any service" run (local demo only): the owner opens a service's cancel page, an agent clicks through it, risky clicks need approval.
      if (req.method === 'POST' && path === '/api/generic') {
        if (!local) return json(res, 403, { error: 'Local only.' });
        if (!deps.generic) return json(res, 404, { error: 'This mode is not enabled.' });
        const b = await readBody(req);
        if (b.consent !== true) return json(res, 400, { error: 'Consent is required.' });
        const label = str(b.name, 60).trim(), url = str(b.url, 500).trim(), note = str(b.note, 300).trim();
        if (!label) return json(res, 400, { error: 'A name is required.' });
        if (!/^https:\/\/[^\s]+$/.test(url)) return json(res, 400, { error: 'A cancel page link starting with https:// is required.' });
        if ([...runs.values()].some((r) => r.active)) return json(res, 429, { error: 'Another run is active. Try again in a few minutes.' });
        const run = new GenericRun(deps, label, url, note || null);
        runs.set(run.sid, run);
        return json(res, 201, { sid: run.sid, adSeconds: deps.adSeconds });
      }

      if (req.method === 'POST' && path === '/api/runs') {
        const ip = req.socket.remoteAddress ?? '?';
        if (tooMany(ip)) return json(res, 429, { error: 'Too many attempts. Try again later.' });
        const b = await readBody(req);
        const given = sha(str(b.passcode, 200));
        // Open demo (this computer only, saved-login demo runs): no passcode needed.
        const openOk = !!deps.openDemo && b.demo === true && local;
        if (!openOk && !timingSafeEqual(given, sha(passcode))) { await new Promise((r) => setTimeout(r, 800)); return json(res, 403, { error: 'Wrong tester passcode.' }); }
        if (b.consent !== true) return json(res, 400, { error: 'Consent is required.' });
        const service = str(b.service, 20) as Service;
        if (!SERVICES.some((s) => s.id === service)) return json(res, 400, { error: 'Unknown service.' });
        const demo = b.demo === true && !!deps.demoOwner;   // demo: use the owner's SAVED session, no password typed
        const username = str(b.username, 200), password = str(b.password, 200), owner = str(b.owner, 60).trim();
        if (!owner || (!demo && (!username || !password))) return json(res, 400, { error: 'Name, username and password are required.' });
        if ([...runs.values()].some((r) => r.active)) return json(res, 429, { error: 'Another test is running. Try again in a few minutes.' });
        const plan = b.plan === 'copilot' ? 'copilot' : 'pro';
        const mode = b.mode === 'ai' && demo && agentOn ? 'ai' : 'scripted';
        const run = new ProductRun(deps, service, owner, demo ? undefined : { username, password }, service === 'github' ? { plan } : {}, mode);
        runs.set(run.sid, run);
        return json(res, 201, { sid: run.sid, adSeconds: deps.adSeconds });
      }

      const m = path.match(/^\/api\/runs\/([0-9a-f-]{36})(?:\/(start|code|decision|stop|stats|ask|allow))?$/);
      if (m) {
        const run = runs.get(m[1]!);
        if (!run) return json(res, 404, { error: 'Unknown run.' });
        const action = m[2];
        if (req.method === 'GET' && !action) {
          return json(res, 200, { status: run.status, message: run.message, service: run.service, summary: run.summary, steps: run.stepsDone, mode: run.mode, stats: run.stats ?? null, ask: run instanceof GenericRun ? run.askInfo ?? null : null });
        }
        if (req.method === 'POST' && action === 'start') {
          const why = run.canStart();
          if (why) return json(res, 425, { error: why });
          run.start();
          return json(res, 202, { ok: true });
        }
        if (req.method === 'POST' && action === 'code') {
          const code = str((await readBody(req)).code, 20).trim();
          return code && run.provideCode(code) ? json(res, 200, { ok: true }) : json(res, 409, { error: 'No code is needed right now.' });
        }
        if (req.method === 'POST' && action === 'decision') {
          const b = await readBody(req);
          return run.decide(b.approve === true) ? json(res, 200, { ok: true }) : json(res, 409, { error: 'Nothing to approve right now.' });
        }
        if (req.method === 'POST' && action === 'stop') { run.stop(); return json(res, 200, { ok: true }); }
        // Generic runs: the agent tool asks here before a risky click (waits for the owner), the dashboard answers through /allow.
        if (req.method === 'POST' && action === 'ask') {
          if (!local || !(run instanceof GenericRun)) return json(res, 403, { error: 'Not available.' });
          const b = await readBody(req);
          const allow = await run.ask({ name: str(b.name, 120), why: str(b.why, 240), page: str(b.page, 200) });
          return json(res, 200, { allow });
        }
        if (req.method === 'POST' && action === 'allow') {
          if (!(run instanceof GenericRun)) return json(res, 404, { error: 'Not available.' });
          return run.decideClick((await readBody(req)).allow === true) ? json(res, 200, { ok: true }) : json(res, 409, { error: 'Nothing to decide right now.' });
        }
        // Session mode: the launching Claude session reports what the agent used (tokens, seconds) once it is done.
        if (req.method === 'POST' && action === 'stats') {
          if (!local) return json(res, 403, { error: 'Local only.' });
          const b = await readBody(req);
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          run.setStats({ tokens: num(b.tokens) ?? 0, seconds: num(b.seconds) ?? 0, turns: num(b.turns), costUsd: num(b.costUsd) });
          return json(res, 200, { ok: true });
        }
      }
      json(res, 404, { error: 'Not found.' });
    } catch (e) {
      json(res, 400, { error: e instanceof Error ? e.message : 'Bad request.' });
    }
  });
}
