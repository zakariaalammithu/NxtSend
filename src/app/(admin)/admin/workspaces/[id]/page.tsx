"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Trash2 } from "lucide-react";
import { Badge, Modal } from "@/components/ui";
import { formatDate } from "@/lib/utils";
import {
  ErrorState,
  LoadingState,
  useAdminFetch,
} from "@/components/admin/AdminBits";

interface DetailResponse {
  workspace: {
    id: string;
    name: string;
    plan: string;
    status?: string;
    owner_id: string;
    created_at: string;
  };
  owner: { id: string; email: string; full_name: string | null } | null;
  members: {
    user_id: string;
    email: string;
    full_name: string | null;
    role: string;
    joined_at: string;
  }[];
  subscription: {
    plan: string;
    status: string;
    stripe_subscription_id: string | null;
    stripe_customer_id: string | null;
    stripe_price_id: string | null;
    current_period_end: string | null;
  } | null;
  audit: {
    id: string;
    action: string;
    resource: string | null;
    created_at: string;
  }[];
}

/**
 * Admin → Workspaces → detail (ADM-02 + ADM-03). Members,
 * subscription, suspend/unsuspend, transfer, delete and plan actions
 * (grant / cancel via Stripe / refund via Stripe — super_admin only).
 */
export default function AdminWorkspaceDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const { data, error, loading, reload } = useAdminFetch<DetailResponse>(
    `/api/admin/workspaces/${params.id}`
  );
  const [busy, setBusy] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNote, setActionNote] = React.useState<string | null>(null);

  const [transferTarget, setTransferTarget] = React.useState("");
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [grantPlan, setGrantPlan] = React.useState("growth");
  const [refundPi, setRefundPi] = React.useState("");
  const [refundAmount, setRefundAmount] = React.useState("");

  async function call(
    key: string,
    url: string,
    options: RequestInit,
    okNote: string
  ): Promise<boolean> {
    setBusy(key);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await fetch(url, options);
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setActionNote(okNote);
      reload();
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Request failed.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  const ws = data?.workspace;
  const suspended = ws?.status === "suspended";

  return (
    <div className="space-y-6 pb-14 max-w-4xl">
      <div>
        <Link
          href="/admin/workspaces"
          className="text-12 font-semibold text-purple-400 hover:text-purple-300 inline-flex items-center gap-1"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Workspaces
        </Link>
        <h1 className="text-24 sm:text-28 font-bold tracking-tight text-white mt-2">
          {ws?.name ?? "Workspace"}
        </h1>
        <p className="mt-1 text-14 text-black-300">
          Owner: {data?.owner?.email ?? "—"}
          {ws ? ` · created ${formatDate(ws.created_at, "short")}` : ""}
        </p>
      </div>

      {loading && <LoadingState label="Loading workspace…" />}
      {error && <ErrorState message={error} onRetry={reload} />}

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

      {data && ws && (
        <>
          {/* Status + subscription */}
          <div className="glass-card p-6 space-y-3">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-13 text-black-300">Plan:</span>
              <span className="text-13 font-semibold text-white uppercase">{ws.plan}</span>
              {suspended ? (
                <Badge variant="red">Suspended</Badge>
              ) : (
                <Badge variant="green">Active</Badge>
              )}
            </div>
            <p className="text-13 text-black-300">
              Subscription:{" "}
              {data.subscription
                ? `${data.subscription.plan} · ${data.subscription.status}` +
                  (data.subscription.stripe_subscription_id
                    ? ` · Stripe ${data.subscription.stripe_subscription_id}`
                    : " · no Stripe subscription (comped / free)")
                : "none"}
            </p>
            {suspended && (
              <p className="text-12 text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" />
                Suspended workspaces are flagged here, but member writes are
                NOT yet blocked at the route level — suspension enforcement
                is a follow-up (see the repair report).
              </p>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={busy === "suspend"}
                onClick={() =>
                  void call(
                    "suspend",
                    `/api/admin/workspaces/${ws.id}`,
                    {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: suspended ? "unsuspend" : "suspend" }),
                    },
                    suspended ? "Workspace unsuspended." : "Workspace suspended."
                  )
                }
                className="rounded-xl bg-amber-600 hover:bg-amber-500 px-4 py-2 text-13 font-semibold text-white disabled:opacity-50"
              >
                {busy === "suspend" ? "Applying…" : suspended ? "Unsuspend" : "Suspend"}
              </button>
            </div>
          </div>

          {/* Members + transfer */}
          <div className="glass-card p-6 space-y-4">
            <h2 className="text-16 font-bold text-white">
              Members ({data.members.length})
            </h2>
            <div className="divide-y divide-black-700/60">
              {data.members.map((m) => (
                <div key={m.user_id} className="py-2.5 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-13 font-semibold text-white">
                      {m.full_name ?? m.email.split("@")[0]}
                    </p>
                    <p className="text-12 text-black-400">{m.email}</p>
                  </div>
                  <Badge variant={m.role === "owner" ? "purple" : "blue"}>
                    {m.role.toUpperCase()}
                  </Badge>
                </div>
              ))}
            </div>
            <div className="pt-3 border-t border-black-700 space-y-2">
              <h3 className="text-13 font-semibold text-white">Transfer ownership</h3>
              <p className="text-12 text-black-400">
                The new owner must already be a member. The current owner
                becomes an admin.
              </p>
              <div className="flex gap-2">
                <select
                  value={transferTarget}
                  onChange={(e) => setTransferTarget(e.target.value)}
                  className="flex-1 rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
                  aria-label="New owner"
                >
                  <option value="">Choose a member…</option>
                  {data.members
                    .filter((m) => m.role !== "owner")
                    .map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.email} ({m.role})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={!transferTarget || busy === "transfer"}
                  onClick={() =>
                    void call(
                      "transfer",
                      `/api/admin/workspaces/${ws.id}`,
                      {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "transfer", newOwnerId: transferTarget }),
                      },
                      "Ownership transferred."
                    )
                  }
                  className="rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2 text-13 font-medium text-white disabled:opacity-50"
                >
                  Transfer
                </button>
              </div>
            </div>
          </div>

          {/* Plan actions (ADM-03, super_admin only) */}
          <div className="glass-card p-6 space-y-4">
            <h2 className="text-16 font-bold text-white">Plan actions</h2>
            <p className="text-12 text-black-400">
              Grant, cancel and refund require a super_admin. Grant comps a
              plan without a Stripe checkout. Cancel and refund use Stripe
              when a live subscription / payment exists; without Stripe
              credentials they return an honest error instead of pretending
              to work.
            </p>
            <div className="flex gap-2 items-center">
              <select
                value={grantPlan}
                onChange={(e) => setGrantPlan(e.target.value)}
                className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
                aria-label="Plan to grant"
              >
                <option value="free">Free</option>
                <option value="starter">Starter</option>
                <option value="growth">Growth</option>
                <option value="agency">Agency</option>
              </select>
              <button
                type="button"
                disabled={busy === "grant"}
                onClick={() =>
                  void call(
                    "grant",
                    `/api/admin/workspaces/${ws.id}/plan`,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "grant", plan: grantPlan }),
                    },
                    `Plan ${grantPlan} granted (comp).`
                  )
                }
                className="rounded-xl bg-purple-600 hover:bg-purple-500 px-4 py-2 text-13 font-semibold text-white disabled:opacity-50"
              >
                Grant plan (comp)
              </button>
              <button
                type="button"
                disabled={busy === "cancel"}
                onClick={() => {
                  if (!window.confirm("Cancel this workspace's plan? A live Stripe subscription is cancelled at Stripe.")) return;
                  void call(
                    "cancel",
                    `/api/admin/workspaces/${ws.id}/plan`,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "cancel" }),
                    },
                    "Plan cancelled."
                  );
                }}
                className="rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2 text-13 font-medium text-white disabled:opacity-50"
              >
                Cancel plan
              </button>
            </div>
            <div className="flex gap-2 items-center flex-wrap">
              <input
                type="text"
                value={refundPi}
                onChange={(e) => setRefundPi(e.target.value)}
                placeholder="Stripe payment intent id (pi_…)"
                className="input-field py-2 text-13 flex-1 min-w-52"
                aria-label="Stripe payment intent id"
              />
              <input
                type="number"
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                placeholder="Amount (minor units, blank = full)"
                className="input-field py-2 text-13 w-56"
                aria-label="Refund amount in minor units"
              />
              <button
                type="button"
                disabled={!refundPi.trim() || busy === "refund"}
                onClick={() =>
                  void call(
                    "refund",
                    `/api/admin/workspaces/${ws.id}/plan`,
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "refund",
                        paymentIntentId: refundPi.trim(),
                        ...(refundAmount ? { amount: Number(refundAmount) } : {}),
                      }),
                    },
                    "Refund issued via Stripe."
                  )
                }
                className="rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2 text-13 font-medium text-white disabled:opacity-50"
              >
                Refund via Stripe
              </button>
            </div>
          </div>

          {/* Recent audit */}
          <div className="glass-card p-6 space-y-3">
            <h2 className="text-16 font-bold text-white">Recent workspace activity</h2>
            {data.audit.length === 0 ? (
              <p className="text-13 text-black-400">No audit entries for this workspace yet.</p>
            ) : (
              <ul className="space-y-2">
                {data.audit.slice(0, 20).map((a) => (
                  <li key={a.id} className="text-13 text-black-300">
                    <span className="text-white font-medium">{a.action}</span>{" "}
                    <span className="text-black-500">
                      {new Date(a.created_at).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Delete */}
          <div className="glass-card p-6 space-y-3 border border-rose-500/30">
            <h2 className="text-16 font-bold text-rose-400">Danger Zone</h2>
            <p className="text-13 text-black-300">
              Deletes the workspace and its tenant data. Any live Stripe
              subscription is cancelled; the Stripe customer and billing
              history are kept.
            </p>
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2.5 text-13 font-semibold text-white"
            >
              <Trash2 className="h-4 w-4" /> Delete Workspace
            </button>
          </div>

          <Modal
            isOpen={deleteOpen}
            onClose={() => setDeleteOpen(false)}
            title="Delete Workspace"
          >
            <div className="space-y-4">
              <p className="text-13 text-black-300 leading-relaxed">
                Permanently delete <strong className="text-white">{ws.name}</strong>{" "}
                and all of its campaigns, leads and sequences? Billing
                history and the audit trail are retained. This cannot be
                undone.
              </p>
              <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
                <button
                  type="button"
                  onClick={() => setDeleteOpen(false)}
                  className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy === "delete"}
                  onClick={async () => {
                    const ok = await call(
                      "delete",
                      `/api/admin/workspaces/${ws.id}`,
                      { method: "DELETE" },
                      "Workspace deleted."
                    );
                    if (ok) {
                      setDeleteOpen(false);
                      window.location.href = "/admin/workspaces";
                    }
                  }}
                  className="rounded-xl bg-rose-600 hover:bg-rose-500 px-5 py-2 text-13 font-semibold text-white disabled:opacity-50"
                >
                  {busy === "delete" ? "Deleting…" : "Permanently Delete"}
                </button>
              </div>
            </div>
          </Modal>
        </>
      )}
    </div>
  );
}
