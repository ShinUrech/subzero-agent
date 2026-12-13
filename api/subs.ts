import { withDeps } from '../src/experiment/deps.js';
import { handleSubs } from '../src/experiment/handlers.js';
import { reminderRoute } from '../src/experiment/reminders.js';

/** The saved list (GET, PUT) and, through the same function, the renewal reminders (?reminders=cron|unsub|prefs; vercel.json rewrites /api/reminders/* to them): the Hobby plan has 12 functions. */
const route = withDeps(async (request, d) => (await reminderRoute(request, d)) ?? handleSubs(request, d));
export const GET = route;
export const PUT = route;
export const POST = route;
