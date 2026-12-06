import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import UserEditor from "../../components/users/EditSheet";
import QueueEditor from "../../components/queues/EditSheet";
import PhonesPage from "../../app/(portal)/admin/phones-provisioning/page";

const kind = new URLSearchParams(location.search).get("kind") || "user";
const phone = { id: "phone-1", mac: "0004f2000010", vendor: "yealink", model: "T46U", phone_name: "Test phone", label: "Custom before selection", extension: "1100", provisioning_state: "pending", settings: {} };
window.fixture = { writes: [], searches: [], current: "1100", failSave: false, notifications: [], readonly: false, failLoad: false, phones: [phone] };
window.fetch = async (input, options = {}) => {
  const url = new URL(input, location.href);
  if (url.pathname.endsWith("/cti")) return Response.json({ result: { ok: true } });
  if (options.method && options.method !== "GET") {
    const body = JSON.parse(options.body || "{}");
    fixture.writes.push({ path: url.pathname, body });
    if (fixture.failSave) return Response.json({ error: "This extension is already assigned" }, { status: 409 });
    if (url.pathname === "/api/admin/phones-provisioning/phones" && options.method === "POST") {
      fixture.current = body.extensionAssignment?.number || null;
      const createdPhone = { ...phone, ...body, id: "created-phone", extension: fixture.current };
      fixture.phones = [createdPhone, ...fixture.phones];
      return Response.json({ phone: createdPhone }, { status: 201 });
    }
    if (body.extensionAssignment) fixture.current = body.extensionAssignment.number;
    Object.assign(phone, body, { extension: fixture.current });
    return Response.json({ ok: true, phone });
  }
  if (url.pathname === "/api/admin/extensions") {
    fixture.searches.push(url.searchParams.get("search"));
    if (fixture.failLoad) return Response.json({ error: "Directory unavailable" }, { status: 503 });
    const search = url.searchParams.get("search") || "";
    return Response.json({ current: url.searchParams.has("targetId") ? fixture.current : null, pool: { name: "Test extensions", start_number: 1100, end_number: 1199 }, numbers: ["1100", "1101", "1102"].filter(number => number.startsWith(search)) });
  }
  if (url.pathname === "/api/admin/sla") return Response.json({ channels: [], policies: {}, effective: {}, revision: "original" });
  if (url.pathname.includes("/utilization/")) return Response.json({ policies: [], budget: 1, releasedChannels: [], revision: "original" });
  if (url.pathname === "/api/admin/users/user-1") return Response.json({ id: "user-1", username: "test@example.com", first_name: "Test", last_name: "User", roles: ["agent"], skills: {} });
  if (url.pathname === "/api/admin/queues/queue-1") return Response.json({ id: "queue-1", name: "Test queue", skill_requirements: {}, priority_rules: [] });
  if (url.pathname === "/api/admin/phones-provisioning/phones") return Response.json({ phones: fixture.phones, config: { phoneAdminPasswordConfigured: true, outboundVoiceProfileConfigured: true } });
  return Response.json({ items: [], rows: [], data: [], bridges: [], roles: [] });
};
function Fixture() {
  const [open, setOpen] = useState(true);
  const props = { open, onOpenChange: setOpen };
  return <><button id="reopen" onClick={() => setOpen(true)}>Reopen</button>
    {kind.startsWith("user") ? <UserEditor {...props} userId={kind === "user-new" ? null : "user-1"} createMode={kind === "user-new"} />
      : kind.startsWith("queue") ? <QueueEditor {...props} queueId={kind === "queue-new" ? null : "queue-1"} /> : <PhonesPage />}
  </>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
