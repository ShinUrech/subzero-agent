import { apiRunner, claudeRunner } from './audit.js';
import { aiFromEnv } from './ai/fallback.js';
import { openDb } from './db.js';
import { flows } from './flows/index.js';
import { logins } from './logins.js';
import { createApp } from './server.js';
import type { Host } from './types.js';

const passcode = process.env.TESTER_PASSCODE ?? '';
if ((process.env.AUDIT_BACKEND === 'api' || process.env.AGENT_MODE === 'api') && !process.env.ANTHROPIC_API_KEY) {
  console.error('AUDIT_BACKEND=api and AGENT_MODE=api need ANTHROPIC_API_KEY.');
  process.exit(1);
}
if (passcode.length < 8) {
  console.error('Set TESTER_PASSCODE (at least 8 characters). Product mode stays off without it.');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const adSeconds = Math.max(15, Number(process.env.AD_SECONDS ?? 15)); // the placeholder ad is 15 s or more

createApp({
  passcode,
  deps: {
    flows, logins, db: openDb(), ai: aiFromEnv(), host: (process.env.HOST_LABEL ?? 'other') as Host, adSeconds,
    // Demo: DEMO_OWNER = whose saved session may be used without typing a password; HEADED=1 shows the browser window.
    ...(process.env.DEMO_OWNER ? { demoOwner: process.env.DEMO_OWNER } : {}),
    headless: process.env.HEADED !== '1',
    // AI-agent mode (needs DEMO_OWNER and the `claude` command). AI_AGENT=off disables it.
    ...(process.env.AI_AGENT === 'off' ? {} : { aiAgent: { bin: process.env.CLAUDE_BIN ?? 'claude', model: process.env.AI_AGENT_MODEL ?? 'sonnet' } }),
    // AGENT_MODE=session: the server does NOT start the agent. It waits (GET /api/pending) for the Claude session running the demo.
    // Statement reader. AUDIT_BACKEND=api: Messages API with ANTHROPIC_API_KEY (hosted); otherwise the local `claude` command.
    ...(process.env.AUDIT_BACKEND === 'api'
      ? { audit: apiRunner({ model: process.env.AUDIT_MODEL || undefined }) }
      : process.env.AI_AGENT === 'off' ? {} : { audit: claudeRunner({ bin: process.env.CLAUDE_BIN ?? 'claude', model: process.env.AI_AGENT_MODEL ?? 'sonnet' }) }),
    // AUDIT_PUBLIC=1: let other computers upload statements (hosted site), limited per IP and per day.
    ...(process.env.AUDIT_PUBLIC === '1' ? { auditPublic: { perIpPerHour: Number(process.env.AUDIT_PER_IP_HOUR ?? 5), perDay: Number(process.env.AUDIT_PER_DAY ?? 200) } } : {}),
    ...(process.env.AGENT_MODE === 'session' ? { agentMode: 'session' as const } : {}),
    // AGENT_MODE=api: no Claude Code at all, a Claude API tool loop runs the agent here (needs ANTHROPIC_API_KEY). AGENT_API_MODEL picks the model.
    ...(process.env.AGENT_MODE === 'api' ? { agentMode: 'api' as const, apiAgent: { model: process.env.AGENT_API_MODEL ?? 'claude-sonnet-5-5' } } : {}),
    // DEMO_OPEN=1: no tester passcode for demo runs from this computer (the server only listens on 127.0.0.1 by default).
    ...(process.env.DEMO_OPEN === '1' ? { openDemo: true } : {}),
    // Generic ("any service") runs need the visible browser, session mode and a demo owner; the agent tool calls back on serverUrl.
    ...(process.env.DEMO_OWNER && ['session', 'api'].includes(process.env.AGENT_MODE ?? '') && process.env.HEADED === '1' ? { generic: true, serverUrl: `http://127.0.0.1:${port}` } : {}),
    ...(process.env.DEMO_PACE_MS ? { demoPaceMs: Number(process.env.DEMO_PACE_MS) } : {}),
  },
}).listen(port, host, () => console.log(`Subzero product mode on http://${host}:${port} (put HTTPS in front of it)`));
