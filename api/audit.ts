import { handleAudit } from '../src/hosted/audit-handler.js';

/** Statement reader (Vercel Function). */
export async function POST(request: Request): Promise<Response> {
  return handleAudit(request, process.env);
}

/** Lets the page know whether an access code is needed (it never says what the code is). */
export function GET(): Response {
  return Response.json({ needsCode: !!process.env.ACCESS_CODE }, { headers: { 'cache-control': 'no-store' } });
}
