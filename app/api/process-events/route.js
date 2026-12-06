import { integrationPrincipal } from "@/lib/processes/policy.mjs";
import { receiveSignal, transaction } from "@/lib/processes/runtime.mjs";
import {
  processPool,
  processResponse,
  readProcessJson,
} from "@/lib/processes/http";
export function POST(request) {
  return processResponse(async () => {
    const pool = processPool(),
      principal = integrationPrincipal(request),
      body = await readProcessJson(request);
    return transaction(pool, (db) => receiveSignal(db, principal, body));
  });
}
