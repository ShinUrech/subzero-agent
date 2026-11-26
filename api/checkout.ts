import { withDeps } from '../src/experiment/deps.js';
import { handleCheckout } from '../src/experiment/handlers.js';
export const POST = withDeps(handleCheckout);
