import { withDeps } from '../src/experiment/deps.js';
import { handleAuditAuthed } from '../src/experiment/handlers.js';

/** Statement reader (Vercel Function): logged-in users only, 10 statements a day each. */
export const POST = withDeps((request, d) => handleAuditAuthed(request, d));
