import { NextResponse } from "next/server";
import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import {
  addressKey,
  discoverJourneyAddresses,
  searchJourneyDirectory,
  journeyFilters,
  journeyStats,
  permitsJourney,
  supervisorJourneyOptions,
  journeysForContacts,
  resolveJourneyContact,
  searchJourneyContacts,
} from "@/lib/contact-center/customer-journey.mjs";
import { readJourneyCosts } from "@/lib/contact-center/customer-journey-costs.mjs";

import { generateJourneySummary } from "@/lib/contact-center/journey-summary.mjs";

export const dynamic = "force-dynamic";
const pageSize = 12;
const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function journeyHandler(request, _context, authz) {
  if (!permitsJourney(authz.can)) {
    return reply({ error: "Forbidden" }, 403);
  }
  const db = getPostgresPool();
  if (!db) return reply({ error: "Service unavailable" }, 503);
  const params = new URL(request.url).searchParams;
  try {
    const filters = journeyFilters(params);
    const mode = params.get("directory");
    const query = (params.get("q") || "").trim();
    const page = Number(params.get("page") || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
      return reply({ error: "Invalid page" }, 400);
    const options = await supervisorJourneyOptions(
      db, authz, filters, request.signal, params.get("revision")?.slice(0, 64) || "",
    );
    const { scopes } = options;
    if (request.method === "POST") {
      if (mode || params.has("q") || params.has("costs") || (!params.has("contactId") && !params.has("address"))) {
        return reply({ error: "Select one contact" }, 400);
      }
      const readJourney = async () => {
        const identity = await resolveJourneyContact(db, params.get("contactId"), params.get("address") || "");
        const [journey] = await journeysForContacts(db, [identity], scopes, options);
        return journey;
      };
      return reply(await generateJourneySummary({ db, request, authz, readJourney }));
    }
    if (params.has("costs"))
      return reply(await readJourneyCosts(db, params.get("costs"), scopes, request.signal));
    let contacts;
    if (mode || params.has("q")) {
      const type = params.get("type") || "all";
      if (!["all", "saved", "unsaved"].includes(type))
        return reply({ error: "Invalid directory filter" }, 400);
      const discoveries =
        mode && type !== "saved"
          ? await discoverJourneyAddresses(scopes, options)
          : { addresses: [], partial: false };
      const listed = mode
        ? await searchJourneyDirectory(db, query, {
            ...options,
            limit: pageSize + 1,
            offset: (page - 1) * pageSize,
            type,
            addresses: discoveries.addresses,
          })
        : await searchJourneyContacts(db, query);
      contacts = mode ? listed.slice(0, pageSize) : listed;
      if (mode !== "stats") {
        const key = addressKey(query);
        const match =
          key && listed.some((row) => [...row.phones, ...row.emails].some((v) => addressKey(v) === key));
        // A raw address must be unique across the complete directory, including other pages.
        let address = null;
        if (type !== "saved" && key && !match && page === 1) {
          try {
            await resolveJourneyContact(db, null, query);
            address = query;
          } catch (error) {
            if (error.status !== 409) throw error;
          }
        }
        return reply({
          contacts,
          address,
          partial: discoveries.partial,
          hasNext: Boolean(mode && listed.length > pageSize),
        });
      }
    }
    const identities = contacts
      ? await Promise.all(contacts.map((row) => resolveJourneyContact(db, row.id, row.address || "")))
      : [await resolveJourneyContact(db, params.get("contactId"), params.get("address") || "")];
    const journeys = await journeysForContacts(db, identities, scopes, options);
    if (mode === "stats")
      return reply({
        stats: journeys.map((row) => ({
          id: row.contact.id,
          address: row.contact.address,
          ...journeyStats(row.items),
          partial: row.aiPartial,
        })),
      });
    return reply(journeys[0]);
  } catch (error) {
    return reply(
      { error: error.status ? error.message : "Customer journey unavailable" },
      error.status || 500,
    );
  }
}

export const GET = withPermission("interactions_history:read", journeyHandler, {
  route: "/api/contact-center/customer-journey",
});

export const POST = withPermission("interactions_history:read", journeyHandler, {
  route: "/api/contact-center/customer-journey",
});
