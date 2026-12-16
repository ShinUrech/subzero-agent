import { withDeps } from '../src/backend/deps.js';
import { handleContact } from '../src/backend/handlers.js';
export const POST = withDeps(handleContact);
