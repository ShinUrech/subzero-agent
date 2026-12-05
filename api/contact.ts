import { withDeps } from '../src/experiment/deps.js';
import { handleContact } from '../src/experiment/handlers.js';
export const POST = withDeps(handleContact);
