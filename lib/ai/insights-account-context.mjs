import { AsyncLocalStorage } from 'node:async_hooks';
// Scope credentials to one asynchronous workflow operation; never mutate process.env.
const account = new AsyncLocalStorage();
export const withInsightsApiKey = (apiKey, operation) => account.run(apiKey, operation);
export const insightsApiKey = () => account.getStore() || process.env.TELNYX_API_KEY;
