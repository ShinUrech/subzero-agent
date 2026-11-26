import { withDeps } from '../src/experiment/deps.js';
import { handleWebhook } from '../src/experiment/handlers.js';
export const POST = withDeps(handleWebhook);
