import { withDeps } from '../src/experiment/deps.js';
import { handleSession } from '../src/experiment/handlers.js';
export const POST = withDeps(handleSession);
