"use strict";
// Real-world follow-through via Composio (GitHub, Google Calendar).
// Every write is previewed in Lucia and only runs after the user presses Confirm.
// Simulation mode shows exactly what would be sent without calling any service.
const { randomUUID } = require("node:crypto");
const { addMinutes } = require("../core/meeting");

const BASE = "https://backend.composio.dev/api";

function credentials(settings) {
  const key = process.env.COMPOSIO_API_KEY || settings.composioKey;
  const user = process.env.COMPOSIO_USER_ID || settings.composioUser || "default";
  return { key, user };
}

function configured(settings) {
  return !!credentials(settings).key;
}

async function execute(settings, slug, args, signal) {
  const { key, user } = credentials(settings);
  if (!key) throw Error("Add your Composio API key in Settings › Connections (or turn on Simulation).");
  let last;
  for (const version of ["v3.1", "v3"]) {
    const res = await fetch(`${BASE}/${version}/tools/execute/${slug}`, {
      method: "POST",
      signal,
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ user_id: user, arguments: args }),
    });
    if (res.status === 404 && version === "v3.1") {
      last = res;
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.successful === false || data.error) {
      const reason = data.error?.message || data.error || data.message || res.status;
      throw Error(`Composio ${slug} failed: ${String(reason).slice(0, 160)}`);
    }
    return data.data ?? data;
  }
  throw Error("Composio endpoint unavailable (" + last?.status + ").");
}

const unwrap = (d) => d?.response_data ?? d?.data ?? d;

function zone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function offsetIso(local) {
  const date = new Date(local);
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  return `${local.length === 16 ? local + ":00" : local}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

async function freeBusy(settings, start, minutes, signal) {
  if (settings.simulate) return { free: true, simulated: true, events: [] };
  const data = unwrap(
    await execute(settings, "GOOGLECALENDAR_EVENTS_LIST", {
      calendarId: "primary",
      singleEvents: true,
      timeMin: offsetIso(start),
      timeMax: offsetIso(addMinutes(start, minutes)),
      fields: "items(id,status,summary,start,end,transparency,attendees(self,responseStatus))",
    }, signal),
  );
  const items = (data.items || []).filter(
    (e) => e.status !== "cancelled" && e.transparency !== "transparent" && !e.attendees?.some((a) => a.self && a.responseStatus === "declined"),
  );
  return { free: items.length === 0, events: items.map((e) => e.summary || "Busy") };
}

// plan.kind: issue | event | close | cancel
function preview(plan) {
  switch (plan.kind) {
    case "issue":
      return { slug: "GITHUB_CREATE_AN_ISSUE", args: { owner: plan.owner, repo: plan.repo, title: plan.title, body: plan.body, labels: ["bug"] } };
    case "event":
      return {
        slug: "GOOGLECALENDAR_CREATE_EVENT",
        args: {
          calendar_id: "primary",
          summary: plan.title,
          start_datetime: plan.start + ":00",
          timezone: zone(),
          event_duration_hour: Math.floor(plan.minutes / 60),
          event_duration_minutes: plan.minutes % 60,
          attendees: plan.email ? [plan.email] : [],
          send_updates: plan.email ? "all" : "none",
          create_meeting_room: !!plan.email,
        },
      };
    case "close":
      return { slug: "GITHUB_UPDATE_AN_ISSUE", args: { owner: plan.owner, repo: plan.repo, issue_number: plan.number, state: "closed", state_reason: "not_planned" } };
    case "cancel":
      return { slug: "GOOGLECALENDAR_DELETE_EVENT", args: { calendar_id: "primary", event_id: plan.id, send_updates: "all" } };
    default:
      throw Error("Unknown action " + plan.kind);
  }
}

async function publish(settings, plan, signal) {
  const { slug, args } = preview(plan);
  if (settings.simulate) {
    const fake = randomUUID().slice(0, 8);
    const undo = plan.kind === "issue" ? { kind: "close", owner: plan.owner, repo: plan.repo, number: 0, simulated: true } : plan.kind === "event" ? { kind: "cancel", id: "sim-" + fake, simulated: true } : null;
    return { text: `Simulated ${slug} — nothing was sent.`, simulated: true, slug, args, undo };
  }
  const data = unwrap(await execute(settings, slug, args, signal));
  if (plan.kind === "issue") {
    if (!data?.number) throw Error("GitHub did not return an issue number. Check the repository before retrying.");
    return { text: `Filed issue #${data.number} in ${plan.owner}/${plan.repo}`, url: data.html_url, undo: { kind: "close", owner: plan.owner, repo: plan.repo, number: data.number } };
  }
  if (plan.kind === "event") {
    const id = data?.id || data?.event?.id;
    if (!id) throw Error("Calendar did not confirm the event. Check your calendar before retrying.");
    return { text: `Booked “${plan.title}” · ${plan.label || plan.start}`, url: data.htmlLink, undo: { kind: "cancel", id } };
  }
  if (plan.kind === "close") return { text: `Closed issue #${plan.number}` };
  if (plan.kind === "cancel") return { text: "Cancelled the calendar event." };
  return { text: "Done." };
}

module.exports = { execute, publish, preview, freeBusy, configured, offsetIso };
