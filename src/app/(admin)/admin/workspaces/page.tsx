"use client";

import * as React from "react";
import Link from "next/link";
import { Search, AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui";
import { formatDate } from "@/lib/utils";
import {
  ErrorState,
  LoadingState,
  ModeNote,
  useAdminFetch,
} from "@/components/admin/AdminBits";

interface AdminWorkspaceRow {
  id: string;
  name: string;
  plan: string;
  status?: string;
  created_at: string;
  owner: { id: string; email: string; full_name: string | null } | null;
  member_count: number;
  subscription: {
    plan: string;
    status: string;
    stripe_subscription_id: string | null;
    current_period_end: string | null;
  } | null;
}

interface ListResponse {
  mode?: string;
  workspaces: AdminWorkspaceRow[];
}

/**
 * Admin → Workspaces (ADM-02). Lists every workspace with its owner,
 * plan, member count and subscription; each row links to the detail
 * page for suspend / delete / transfer / plan actions. Data comes
 * from GET /api/admin/workspaces (admin-gated, service role).
 */
export default function AdminWorkspacesPage() {
  const { data, error, loading, reload } =
    useAdminFetch<ListResponse>("/api/admin/workspaces");
  const [searchQuery, setSearchQuery] = React.useState("");

  const rows = (data?.workspaces ?? []).filter((w) => {
    const q = searchQuery.toLowerCase();
    return (
      !q ||
      w.name.toLowerCase().includes(q) ||
      (w.owner?.email ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 pb-14">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-24 sm:text-28 font-bold tracking-tight text-white">
            Workspace Management
          </h1>
          <span className="demo-badge">Admin Controls</span>
        </div>
        <p className="mt-1 text-14 text-black-300">
          Every workspace with its owner, plan, members and subscription.
          Open one to suspend, transfer, delete or change its plan.
        </p>
      </div>

      {data && <ModeNote mode={data.mode ?? "live"} />}
      {loading && <LoadingState label="Loading workspaces…" />}
      {error && <ErrorState message={error} onRetry={reload} />}

      {data && (
        <>
          <div className="glass-card p-4 flex items-center gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-black-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by workspace or owner email..."
                className="input-field pl-10 py-2.5 text-13"
              />
            </div>
            <span className="text-12 text-black-400 ml-auto">
              {rows.length} workspace{rows.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="glass-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-13 border-collapse">
                <thead>
                  <tr className="border-b border-black-700/80 bg-black-800/40 text-11 font-semibold uppercase tracking-wider text-black-400">
                    <th className="py-3.5 px-5">Workspace</th>
                    <th className="py-3.5 px-4">Owner</th>
                    <th className="py-3.5 px-4">Plan</th>
                    <th className="py-3.5 px-4">Members</th>
                    <th className="py-3.5 px-4">Subscription</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black-700/50">
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-10 px-4 text-center text-black-400">
                        No workspaces found.
                      </td>
                    </tr>
                  )}
                  {rows.map((w) => (
                    <tr key={w.id} className="table-row-hover">
                      <td className="py-4 px-5">
                        <Link
                          href={`/admin/workspaces/${w.id}`}
                          className="font-semibold text-white hover:text-purple-300"
                        >
                          {w.name}
                        </Link>
                      </td>
                      <td className="py-4 px-4 text-12 text-black-200">
                        {w.owner?.email ?? "—"}
                      </td>
                      <td className="py-4 px-4 uppercase text-12 font-medium text-black-200">
                        {w.plan}
                      </td>
                      <td className="py-4 px-4 text-12 text-black-200">{w.member_count}</td>
                      <td className="py-4 px-4 text-12 text-black-200">
                        {w.subscription
                          ? `${w.subscription.plan} · ${w.subscription.status}`
                          : "—"}
                      </td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        {w.status === "suspended" ? (
                          <Badge variant="red">Suspended</Badge>
                        ) : (
                          <Badge variant="green">Active</Badge>
                        )}
                      </td>
                      <td className="py-4 px-4 text-12 text-black-400 whitespace-nowrap">
                        {formatDate(w.created_at, "short")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-12 text-black-500 flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            Suspension is recorded on the workspace; writes in a
            suspended workspace are refused with 403 on the shared
            write paths (see the detail page note).
          </p>
        </>
      )}
    </div>
  );
}
