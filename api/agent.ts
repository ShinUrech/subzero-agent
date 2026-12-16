import { withDeps } from '../src/backend/deps.js';
import { handleAgent } from '../src/backend/handlers.js';
export const GET = withDeps(handleAgent);
export const POST = withDeps(handleAgent);
