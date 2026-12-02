"use client";

import * as React from "react";
import { AdminPageHeader } from "@/components/admin/AdminBits";
import {
  ErrorState,
  LoadingState,
  ModeNote,
  useAdminFetch,
} from "@/components/admin/AdminBits";

interface LoginEventRow {
  id: string;
  user_id: string;
  workspace_id: string | null;
  event: string;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  user: { id: string; email: string; full_name: string | null } | null;
}

interface ErrorRow {
  id: string;
  source: string;
  message: string;
  created_at: string;
  workspace_id: string | null;
}

interface SessionsResponse {
  mode?: string;
  events: LoginEventRow[];
}

interface ErrorsResponse {
  mode?: string;
  errors: ErrorRow[];
}

/**
 * Admin → System → Sessions (AUTH-02 + ADM-06).
 *
 * There is still no realtime presence system — this page does not
 * pretend otherwise. What it does show, from persisted server data:
 *  - Login history (migration 040 `login_events`, written on sign-in)
 *    with a per-user Revoke button (auth.admin.signOut(userId) via
 *    POST /api/admin/sessions). Revoking signs the user out on their
 *    next request.
 *  - Error log (migration 040 `error_events`) — persisted server
 *    errors, newest first.
 */
export default function AdminOnlinePage() {
  const [tab, setTab] = React.useState<"sessions" | "errors">("sessions");
  const sessions = useAdminFetch<SessionsResponse>("/api/admin/sessions");
  const errors = useAdminFetch<ErrorsResponse>("/api/admin/sessions?view=errors");
  const [busyUser, setBusyUser] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);

  async function revoke(userId: string, email: string) {
    if (!window.confirm(`Revoke all sessions for ${email}? They will have to sign in again.`)) return;
    setBusyUser(userId);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await fetch("/api/admin/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Revoke failed (${res.status})`);
      setActionNote(`Sessions revoked for ${email}.`);
      sessions.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke sessions.");
    } finally {
      setBusyUser(null);
    }
  }

  return (
    <div className="space-y-6 pb-14 max-w-4xl">
      <AdminPageHeader
        title="Sessions"
        description="Recent sign-ins (login history) with per-user session revocation, plus the persisted error log. There is no live presence system — 'online now' is not tracked."
        badge="Admin Console"
      />

      {actionError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/20 px-5 py-3 text-13 text-rose-200">
          {actionError}
        </div>
      )}
      {actionNote && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/20 px-5 py-3 text-13 text-emerald-200">
          {actionNote}
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-black-700/80 pb-px">
        {(
          [
            { key: "sessions", label: "Login history" },
            { key: "errors", label: "Error log" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-13 font-medium ${
              tab === t.key
                ? "text-white border-b-2 border-purple-500"
                : "text-black-400 hover:text-white"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "sessions" && (
        <div className="space-y-4">
          {sessions.data && <ModeNote mode={sessions.data.mode ?? "live"} />}
          {sessions.loading && <LoadingState label="Loading login history…" />}
          {sessions.error && <ErrorState message={sessions.error} onRetry={sessions.reload} />}
          {sessions.data && sessions.data.events.length === 0 && (
            <div className="glass-card p-6">
              <p className="text-13 text-black-400">
                No sign-ins recorded yet. Login events are written when a
                user signs in (migration 040 `login_events`).
              </p>
            </div>
          )}
          {sessions.data && sessions.data.events.length > 0 && (
            <div className="glass-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-13 border-collapse">
                  <thead>
                    <tr className="border-b border-black-700/80 bg-black-800/40 text-11 font-semibold uppercase tracking-wider text-black-400">
                      <th className="py-3.5 px-5">User</th>
                      <th className="py-3.5 px-4">Event</th>
                      <th className="py-3.5 px-4">IP</th>
                      <th className="py-3.5 px-4">When</th>
                      <th className="py-3.5 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black-700/50">
                    {sessions.data.events.map((e) => (
                      <tr key={e.id} className="table-row-hover">
                        <td className="py-3 px-5">
                          <span className="font-semibold text-white block">
                            {e.user?.full_name ?? e.user?.email?.split("@")[0] ?? "User"}
                          </span>
                          <span className="text-11 text-black-400 block">{e.user?.email ?? e.user_id}</span>
                        </td>
                        <td className="py-3 px-4 text-12 text-black-200">{e.event}</td>
                        <td className="py-3 px-4 text-12 text-black-400">{e.ip ?? "—"}</td>
                        <td className="py-3 px-4 text-12 text-black-400 whitespace-nowrap">
                          {new Date(e.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-5 text-right">
                          <button
                            type="button"
                            disabled={busyUser === e.user_id}
                            onClick={() => void revoke(e.user_id, e.user?.email ?? e.user_id)}
                            className="rounded-lg bg-rose-950/40 text-rose-300 hover:bg-rose-900/50 px-2.5 py-1 text-11 font-medium disabled:opacity-50"
                          >
                            {busyUser === e.user_id ? "Revoking…" : "Revoke sessions"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className="glass-card p-6 space-y-3">
            <h2 className="text-16 font-bold text-white">How sessions actually work</h2>
            <ul className="list-disc pl-5 space-y-2 text-13 text-black-300">
              <li>
                Users authenticate with <strong className="text-black-100">Supabase Auth</strong>;
                the browser holds a session cookie that the middleware refreshes on
                each request. There is no server-side session table in this
                application.
              </li>
              <li>
                A user is &ldquo;active&rdquo; only in the sense that their cookie has not
                expired — the app cannot distinguish &ldquo;looking at the dashboard
                right now&rdquo; from &ldquo;closed the tab an hour ago&rdquo;.
              </li>
              <li>
                Account-level control exists without presence: revoking a
                user&apos;s sessions here signs them out everywhere, and
                suspending a user (Admin → Users) blocks their next sign-in.
              </li>
            </ul>
          </div>
        </div>
      )}

      {tab === "errors" && (
        <div className="space-y-4">
          {errors.data && <ModeNote mode={errors.data.mode ?? "live"} />}
          {errors.loading && <LoadingState label="Loading error log…" />}
          {errors.error && <ErrorState message={errors.error} onRetry={errors.reload} />}
          {errors.data && errors.data.errors.length === 0 && (
            <div className="glass-card p-6">
              <p className="text-13 text-black-400">
                No errors recorded. Server errors caught by the admin and
                workspace routes are persisted to `error_events`.
              </p>
            </div>
          )}
          {errors.data && errors.data.errors.length > 0 && (
            <div className="glass-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-13 border-collapse">
                  <thead>
                    <tr className="border-b border-black-700/80 bg-black-800/40 text-11 font-semibold uppercase tracking-wider text-black-400">
                      <th className="py-3.5 px-5">When</th>
                      <th className="py-3.5 px-4">Source</th>
                      <th className="py-3.5 px-4">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black-700/50">
                    {errors.data.errors.map((e) => (
                      <tr key={e.id} className="table-row-hover">
                        <td className="py-3 px-5 text-12 text-black-400 whitespace-nowrap">
                          {new Date(e.created_at).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-12 text-black-200">{e.source}</td>
                        <td className="py-3 px-4 text-12 text-black-200">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
