import { withDeps } from '../src/experiment/deps.js';
import { handleAgent } from '../src/experiment/handlers.js';
export const GET = withDeps(handleAgent);
export const POST = withDeps(handleAgent);
