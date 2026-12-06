import { NextResponse } from "next/server";
import { withPermission } from "@/lib/authz/guard";
import { readTransferQueues } from "@/lib/acd/transfer-directory.mjs";
import { getPostgresPool } from "@/lib/postgres.mjs";

async function handler(_request, _context, authz) {
  const options = await readTransferQueues(
    getPostgresPool(),
    new URLSearchParams(),
    authz.scope,
  );
  return NextResponse.json(options, {
    headers: { "Cache-Control": "no-store" },
  });
}

export const GET = withPermission("queues:read", handler, {
  route: "/api/admin/queues/flow-options",
});
