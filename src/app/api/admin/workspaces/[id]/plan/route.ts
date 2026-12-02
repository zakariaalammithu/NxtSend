import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { getStripeClient } from "@/lib/billing/stripe-client";
import { PLAN_CATALOG } from "@/lib/billing/plans";
import { insertAuditLog, logErrorEvent } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspacePlanSchema } from "@/lib/validation/schemas";
import type { PlanType } from "@/types";

export const dynamic = "force-dynamic";

const PLANS: PlanType[] = ["free", "starter", "growth", "agency"];

/**
 * POST /api/admin/workspaces/[id]/plan (ADM-03) — super_admin only.
 *
 * Actions (all audited):
 *  - grant { plan } — comp/grant a plan WITHOUT a Stripe checkout:
 *    upserts the subscriptions row with the plan and status 'active'.
 *    The row carries no Stripe subscription id, so entitlement
 *    resolves the plan without any Stripe charge; the audit entry
 *    records it as a comp. Cancelling a comped plan just flips the
 *    row to 'canceled'.
 *  - cancel — cancels the live Stripe subscription when one exists
 *    (status → 'canceled'), or flips a comped row to 'canceled'.
 *  - refund { paymentIntentId, amount? } — Stripe refund. Requires
 *    the Stripe payment-intent id; amount is in the currency's minor
 *    unit when given, otherwise a full refund.
 *
 * Stripe calls are defensive: when STRIPE_SECRET_KEY is not
 * configured the route returns 503 for cancel/refund (grant needs no
 * Stripe). Live Stripe is NOT TESTABLE in this environment — the
 * route logic is unit-tested with a mocked Stripe client and live
 * verification needs the owner's Stripe credentials.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const gate = await requireSuperAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  // SEC-07: `{action, plan?, paymentIntentId?, amount?}` is
  // validated before any Stripe or subscription write — an unknown
  // action/plan or a non-positive amount is 400, and the 256 KiB
  // cap applies. The per-action required-field checks below stay
  // (their specific messages are preserved).
  const parsedBody = await readValidatedJsonBody(request, workspacePlanSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const action = body.action;

  const { data: ws } = await admin
    .from("workspaces")
    .select("id, name")
    .eq("id", params.id)
    .single();
  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  const { data: sub } = await admin
    .from("subscriptions")
    .select("workspace_id, plan, status, stripe_subscription_id, stripe_customer_id")
    .eq("workspace_id", params.id)
    .maybeSingle();
  const subRow = sub as
    | {
        plan: string;
        status: string;
        stripe_subscription_id: string | null;
        stripe_customer_id: string | null;
      }
    | null;

  const audit = async (act: string, metadata: Record<string, unknown>) =>
    insertAuditLog(admin, {
      actorId: caller.id,
      workspaceId: params.id,
      action: act,
      resource: `workspace:${params.id}`,
      metadata: { ...metadata, actor_email: caller.email },
    });

  if (action === "grant") {
    const plan = body.plan as PlanType;
    if (!PLANS.includes(plan)) {
      return NextResponse.json(
        { error: 'plan must be "free", "starter", "growth" or "agency"' },
        { status: 400 }
      );
    }
    const { error } = await admin.from("subscriptions").upsert(
      {
        workspace_id: params.id,
        plan,
        status: "active",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "workspace_id" }
    );
    if (error) {
      return NextResponse.json({ error: `Failed to grant plan: ${error.message}` }, { status: 500 });
    }
    await audit("PLAN_GRANT", {
      plan,
      comp: true,
      plan_name: PLAN_CATALOG[plan].name,
      previous_plan: subRow?.plan ?? "free",
    });
    return NextResponse.json({ granted: true, plan, comp: true });
  }

  if (action === "cancel") {
    const stripe = getStripeClient();
    const stripeSubId = subRow?.stripe_subscription_id;
    if (stripeSubId) {
      if (!stripe) {
        return NextResponse.json(
          { error: "Stripe is not configured on the server, so the live subscription cannot be cancelled. The local row was left unchanged." },
          { status: 503 }
        );
      }
      try {
        await stripe.subscriptions.cancel(stripeSubId);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Stripe cancel failed";
        await logErrorEvent(admin, {
          userId: caller.id,
          workspaceId: params.id,
          source: "api/admin/plan",
          message: `Stripe subscription cancel failed for ${stripeSubId}`,
          details: { error: message },
        });
        return NextResponse.json({ error: `Stripe cancel failed: ${message}` }, { status: 502 });
      }
    }
    const { error } = await admin
      .from("subscriptions")
      .update({ status: "canceled", updated_at: new Date().toISOString() })
      .eq("workspace_id", params.id);
    if (error) {
      return NextResponse.json({ error: `Failed to update subscription: ${error.message}` }, { status: 500 });
    }
    await audit("PLAN_CANCEL", {
      previous_plan: subRow?.plan ?? "free",
      stripe_subscription_id: stripeSubId ?? null,
      stripe_cancelled: !!stripeSubId,
    });
    return NextResponse.json({ cancelled: true, stripeCancelled: !!stripeSubId });
  }

  if (action === "refund") {
    const paymentIntentId =
      typeof body.paymentIntentId === "string" ? body.paymentIntentId : "";
    if (!paymentIntentId) {
      return NextResponse.json({ error: "paymentIntentId is required" }, { status: 400 });
    }
    const amount =
      typeof body.amount === "number" && body.amount > 0 ? Math.floor(body.amount) : undefined;
    const stripe = getStripeClient();
    if (!stripe) {
      return NextResponse.json(
        { error: "Stripe is not configured on the server, so no refund can be issued." },
        { status: 503 }
      );
    }
    try {
      const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
        ...(amount ? { amount } : {}),
      });
      await audit("PLAN_REFUND", {
        payment_intent: paymentIntentId,
        amount: amount ?? "full",
        refund_id: (refund as { id: string }).id,
        previous_plan: subRow?.plan ?? "free",
      });
      return NextResponse.json({
        refunded: true,
        refundId: (refund as { id: string }).id,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Stripe refund failed";
      await logErrorEvent(admin, {
        userId: caller.id,
        workspaceId: params.id,
        source: "api/admin/plan",
        message: `Stripe refund failed for ${paymentIntentId}`,
        details: { error: message },
      });
      return NextResponse.json({ error: `Stripe refund failed: ${message}` }, { status: 502 });
    }
  }

  return NextResponse.json(
    { error: 'action must be "grant", "cancel" or "refund"' },
    { status: 400 }
  );
}
