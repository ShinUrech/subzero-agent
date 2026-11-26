import { withDeps } from '../src/experiment/deps.js';
import { handleResults } from '../src/experiment/handlers.js';
export const GET = withDeps(handleResults);
