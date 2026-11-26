import { withDeps } from '../src/experiment/deps.js';
import { handleSubs } from '../src/experiment/handlers.js';
export const GET = withDeps(handleSubs);
export const PUT = withDeps(handleSubs);
