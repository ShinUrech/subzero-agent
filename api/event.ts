import { withDeps } from '../src/experiment/deps.js';
import { handleEvent } from '../src/experiment/handlers.js';
export const POST = withDeps(handleEvent);
