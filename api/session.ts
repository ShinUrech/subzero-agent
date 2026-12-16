import { withDeps } from '../src/backend/deps.js';
import { handleSession } from '../src/backend/handlers.js';
export const POST = withDeps(handleSession);
