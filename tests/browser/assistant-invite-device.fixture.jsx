import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { VoiceAssistantInvite } from "../../components/contact-center/VoiceAssistantInvite";
import { adoptStationRegistration } from "../../lib/telephony/endpoint-client";

const assistantId = "assistant-00000000-0000-0000-0000-000000000001";
const registration = { id: "web", token: "web-test-token" };
const fixture = window.fixture = {
  owner: "phone", generation: "1", invite: null, posts: [], reads: [], pending: [], paused: true,
  failure: false, conflict: false,
  endpoints() { return { endpointId: this.owner, generation: this.generation, registration, choice: { kind: "web" } }; },
  control(headers) {
    return { managed: true, endpointId: this.owner, label: this.owner === "phone" ? "My iPhone" : "Computer",
      canControl: this.owner === "web" && headers.get("x-cc-voice-generation") === this.generation,
      reason: this.owner !== "web" ? "other_device" : headers.get("x-cc-voice-generation") !== this.generation ? "stale_generation" : null };
  },
  notify() { window.dispatchEvent(new Event("contact-center:acd-state")); },
  release() { this.paused = false; this.pending.splice(0).forEach(resolve => resolve()); },
  changeOwner(owner, publish = true) {
    this.owner = owner; this.generation = String(Number(this.generation) + 1);
    if (publish) adoptStationRegistration(this.endpoints());
  },
};
adoptStationRegistration(fixture.endpoints());
window.fetch = async (url, options = {}) => {
  if (url === "/api/contact-center/agent/voice-endpoints") return Response.json(fixture.endpoints());
  const headers = new Headers(options.headers);
  if (options.method !== "POST") {
    fixture.reads.push({ url, token: headers.get("x-cc-endpoint-token"), generation: headers.get("x-cc-voice-generation") });
    const state = { ok: true, enabled: true, assistants: [{ id: assistantId, name: "Maya" }], invite: fixture.invite, deviceControl: fixture.control(headers) };
    // Ignore abort deliberately: late responses must not restore stale ownership.
    if (fixture.paused) await new Promise(resolve => fixture.pending.push(resolve));
    return fixture.failure ? Response.json({ error: "Connection unavailable" }, { status: 503 }) : Response.json(state);
  }
  const body = JSON.parse(options.body); fixture.posts.push(body);
  if (fixture.conflict) { fixture.conflict = false; fixture.changeOwner("phone", false); }
  const control = fixture.control(headers);
  if (!control.canControl) return Response.json({ error: "This interaction is controlled on the selected voice device.", details: { code: "VOICE_CONTROL_UNAVAILABLE", deviceControl: control } }, { status: 409 });
  if (fixture.postFailure) {
    if (fixture.postFailure === "terminal") fixture.invite = { id: body.requestId, assistantId, name: "Maya", state: "failed", stopping: false, error: "Invitation unavailable" };
    return Response.json({ error: "Invitation unavailable" }, { status: 503 });
  }
  fixture.invite = body.action === "invite"
    ? { id: body.requestId, assistantId, name: "Maya", state: "joining", stopping: false, error: null }
    : { ...fixture.invite, state: "stopping", stopping: true };
  return Response.json({ ok: true, invite: fixture.invite }, { status: 202 });
};
function Fixture() {
  const [id, setId] = useState("call-1"); useLayoutEffect(() => { fixture.switchInteraction = setId; }, []);
  return <main className="m-6 rounded-xl border bg-card p-5 text-card-foreground">
    <h1 className="mb-4 text-lg font-semibold">Interaction Details</h1>
    <VoiceAssistantInvite interactionId={id} />
    <section className="mt-5 rounded-xl border bg-muted p-4">Agent Assist — transcript and suggestions remain available.</section>
  </main>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
