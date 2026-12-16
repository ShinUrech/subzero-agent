import { withDeps } from '../src/backend/deps.js';
import { handleAuditAuthed } from '../src/backend/handlers.js';

/** Statement reader (Vercel Function): logged-in users only, 10 statements a day each. */
export const POST = withDeps((request, d) => handleAuditAuthed(request, d));
