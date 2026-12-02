"use client";

import * as React from "react";
import Link from "next/link";
import { TrendingUp, Zap, MessageSquare, CheckCircle2, CalendarCheck } from "lucide-react";
import { DemoBanner, Badge } from "@/components/ui";
import { StatsCard } from "@/components/dashboard/StatsCard";
import {
  getCampaignsRepository,
  getInboxRepository,
  getLeadsRepository,
  resolveWorkspaceId,
} from "@/lib/data";
import {
  aggregateCampaignStats,
  loadCampaignStats,
  type CampaignStats,
  type StatsTruncation,
} from "@/lib/data/campaign-stats";
import type { Campaign } from "@/types";
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

function pct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

export default function AnalyticsPage() {
  const campaignsRepo = React.useMemo(() => getCampaignsRepository(), []);
  const inboxRepo = React.useMemo(() => getInboxRepository(), []);
  const leadsRepo = React.useMemo(() => getLeadsRepository(), []);
  const isDemo = campaignsRepo.mode === "demo";

  const [aggregate, setAggregate] = React.useState<CampaignStats | null>(null);
  const [byCampaign, setByCampaign] = React.useState<
    { campaign: Campaign; stats: CampaignStats }[]
  >([]);
  const [truncation, setTruncation] = React.useState<StatsTruncation | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // UI-21: retry state — bumping this re-runs the load.
  const [reloadNonce, setReloadNonce] = React.useState(0);
  // UI-21: filters. The date range filters CAMPAIGNS BY CREATION
  // DATE (the stats loader has no per-message date filter), and the
  // campaign filter narrows to one campaign; the totals below are
  // recomputed from the filtered set, never from a stale aggregate.
  const [campaignFilter, setCampaignFilter] = React.useState<string>("all");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const ws = await resolveWorkspaceId();
        if (!ws) {
          if (!cancelled) setIsLoading(false);
          return;
        }
        const list = await campaignsRepo.listCampaigns(ws);
        const result = await loadCampaignStats(
          {
            campaignsRepo,
            inboxRepo,
            leadsRepo,
            mode: campaignsRepo.mode,
          },
          ws,
          list,
        );
        if (cancelled) return;
        setAggregate(result.aggregate);
        setTruncation(result.truncation);
        setByCampaign(
          list.map((campaign) => ({
            campaign,
            stats:
              result.byCampaign.get(campaign.id) ??
              result.aggregate,
          })),
        );
      } catch {
        if (!cancelled)
          setLoadError("Could not load analytics. Please try again.");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [campaignsRepo, inboxRepo, leadsRepo, reloadNonce]);

  // Filtered view (UI-21): one campaign and/or campaigns created in
  // the selected range. The aggregate is recomputed from the filtered
  // per-campaign stats so distinct-lead counting (WF-08) still holds.
  const filteredByCampaign = React.useMemo(() => {
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`) : null;
    const to = dateTo ? new Date(`${dateTo}T23:59:59.999`) : null;
    return byCampaign.filter(({ campaign }) => {
      if (campaignFilter !== "all" && campaign.id !== campaignFilter) return false;
      const created = campaign.created_at ? new Date(campaign.created_at) : null;
      if (from && (!created || created < from)) return false;
      if (to && (!created || created > to)) return false;
      return true;
    });
  }, [byCampaign, campaignFilter, dateFrom, dateTo]);

  const filteredAggregate = React.useMemo(() => {
    if (
      campaignFilter === "all" &&
      !dateFrom &&
      !dateTo
    ) {
      return aggregate;
    }
    if (filteredByCampaign.length === 0) return null;
    return aggregateCampaignStats(filteredByCampaign.map((r) => r.stats));
  }, [aggregate, filteredByCampaign, campaignFilter, dateFrom, dateTo]);

  // Real recorded totals only, for the FILTERED set. LinkedIn
  // "accepted" has no data source anywhere in the product, so it is
  // shown as "—", never estimated.
  const shown = filteredAggregate ?? aggregate;
  const linkedinSent = shown
    ? shown.linkedin.connectionRequestsSent + shown.linkedin.messagesSent
    : 0;
  const emailSent = shown ? shown.email.sent : 0;
  const totalSent = linkedinSent + emailSent;
  // WF-08: the reply rate uses the honest inputs — replies that may
  // enter the rate over provider-confirmed email sends. Simulated
  // sends never enter the denominator, and LinkedIn replies are
  // excluded until LinkedIn sends exist.
  const replyRatePct = shown
    ? pct(shown.replyRate.replies, shown.replyRate.sentProviderConfirmed)
    : "—";

  const channelBreakdownData = [
    { name: "LinkedIn", value: linkedinSent },
    { name: "Cold Email", value: emailSent },
  ];

  const performanceData = filteredByCampaign.map(({ campaign, stats }) => ({
    name: campaign.name,
    messages: stats.email.sent,
    connections: stats.linkedin.connectionRequestsSent,
  }));

  const topCampaigns = [...filteredByCampaign]
    .sort((a, b) => {
      const sentA =
        a.stats.email.sent +
        a.stats.linkedin.connectionRequestsSent +
        a.stats.linkedin.messagesSent;
      const sentB =
        b.stats.email.sent +
        b.stats.linkedin.connectionRequestsSent +
        b.stats.linkedin.messagesSent;
      return sentB - sentA;
    })
    .slice(0, 5);

  // UI-21: CSV export of the FILTERED per-campaign rows — a real
  // download of what the table shows, not a fixed report.
  const handleExportCsv = () => {
    const header = [
      "Campaign",
      "Type",
      "Status",
      "Prospects",
      "Sent",
      "Replies",
      "Reply rate (provider-confirmed)",
      "Enrollments total",
      "Enrollments in progress",
      "Enrollments completed",
      "Enrollments stopped",
      "Executions failed",
      "Executions stopped",
      "Meetings booked",
      "Opened",
      "Clicked",
    ];
    const esc = (v: string | number | null | undefined) => {
      const text = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = filteredByCampaign.map(({ campaign, stats }) => {
      const sent =
        stats.email.sent +
        stats.linkedin.connectionRequestsSent +
        stats.linkedin.messagesSent;
      return [
        campaign.name,
        campaign.type,
        campaign.status,
        stats.prospects,
        sent,
        stats.repliesTotal,
        pct(stats.replyRate.replies, stats.replyRate.sentProviderConfirmed),
        stats.enrollments.total,
        stats.enrollments.inProgress,
        stats.enrollments.completed,
        stats.enrollments.stopped,
        stats.executions.failed,
        stats.executions.stopped,
        stats.meetingsBooked,
        stats.email.opened,
        stats.email.clicked,
      ].map(esc).join(",");
    });
    const csv = [header.map(esc).join(","), ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nxtsend-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-7 pb-14">
      <DemoBanner feature="Analytics Engine" />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-24 sm:text-28 font-bold tracking-tight text-white">
              Outreach Analytics
            </h1>
            {isDemo && <span className="demo-badge">Demo Data</span>}
          </div>
          <p className="mt-1 text-14 text-black-300">
            Totals computed from recorded enrollments, messages and step
            executions. The date range filters campaigns by creation date;
            the campaign filter narrows to one campaign. LinkedIn
            acceptance is shown as “—” because no data source reports it
            yet.
          </p>
        </div>
        <button
          type="button"
          onClick={handleExportCsv}
          disabled={isLoading || filteredByCampaign.length === 0}
          className="rounded-xl bg-purple-600 hover:bg-purple-500 px-4 py-2 text-13 font-semibold text-white shadow-glow-purple disabled:opacity-40 shrink-0"
          data-testid="analytics-export-csv"
        >
          Export CSV
        </button>
      </div>

      {/* UI-21: filters + retry state. */}
      <div className="glass-card p-4 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="analytics-campaign" className="block text-12 text-black-300 mb-1">
            Campaign
          </label>
          <select
            id="analytics-campaign"
            value={campaignFilter}
            onChange={(e) => setCampaignFilter(e.target.value)}
            className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
            data-testid="analytics-campaign-filter"
          >
            <option value="all">All campaigns</option>
            {byCampaign.map(({ campaign }) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="analytics-from" className="block text-12 text-black-300 mb-1">
            Created from
          </label>
          <input
            id="analytics-from"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
          />
        </div>
        <div>
          <label htmlFor="analytics-to" className="block text-12 text-black-300 mb-1">
            Created to
          </label>
          <input
            id="analytics-to"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
          />
        </div>
        {(campaignFilter !== "all" || dateFrom || dateTo) && (
          <button
            type="button"
            onClick={() => {
              setCampaignFilter("all");
              setDateFrom("");
              setDateTo("");
            }}
            className="rounded-xl bg-black-800 hover:bg-black-700 px-3 py-2 text-13 font-medium text-white"
          >
            Clear filters
          </button>
        )}
        <span className="text-12 text-black-400">
          {filteredByCampaign.length} of {byCampaign.length} campaigns shown
          {dateFrom || dateTo ? " · date range applies to campaign creation date" : ""}
        </span>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-600/10 p-3.5 text-13 text-rose-300 flex flex-wrap items-center justify-between gap-3">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="rounded-lg bg-rose-600/20 hover:bg-rose-600/30 px-3 py-1.5 text-12 font-semibold text-rose-200"
            data-testid="analytics-retry"
          >
            Retry
          </button>
        </div>
      )}

      {/* WF-09: truncation badge — the stats were computed from the
          shown records only when the workspace history exceeds the cap. */}
      {truncation?.truncated && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-600/10 p-3.5 text-13 text-amber-200" data-testid="analytics-truncation">
          Showing first {truncation.messagesShown} of{" "}
          {truncation.messagesTotal ?? "unknown"} messages and first{" "}
          {truncation.executionsShown} of {truncation.executionsTotal ?? "unknown"}{" "}
          executions — the counts below are computed from those shown
          records only.
        </div>
      )}

      {isLoading || !shown ? (
        <p className="text-13 text-black-400">
          {isLoading
            ? "Loading analytics…"
            : filteredByCampaign.length === 0 && byCampaign.length > 0
              ? "No campaigns match the selected filters."
              : "No analytics data available."}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4.5">
            <StatsCard
              label="Total Outreach"
              value={totalSent}
              icon={Zap}
              sublabel="recorded sends (email + LinkedIn)"
              isDemo={isDemo}
              href="/dashboard/campaigns"
            />
            <StatsCard
              label="Meetings booked"
              value={shown.meetingsBooked}
              icon={CalendarCheck}
              sublabel="manually marked on leads"
              isDemo={isDemo}
              href="/dashboard/leads"
            />
            <StatsCard
              label="Acceptance Rate"
              value="—"
              icon={CheckCircle2}
              sublabel="no LinkedIn acceptance source yet"
              isDemo={isDemo}
            />
            <StatsCard
              label="Reply Rate"
              value={replyRatePct}
              icon={MessageSquare}
              sublabel={
                shown.replyRate.linkedinRepliesExcluded
                  ? "replies / provider-confirmed email sends · LinkedIn replies excluded (no LinkedIn sends yet)"
                  : "replies / provider-confirmed email sends · simulated sends excluded"
              }
              isDemo={isDemo}
              href="/dashboard/inbox"
            />
            <StatsCard
              label="Steps Skipped"
              value={shown.executions.skipped}
              icon={TrendingUp}
              sublabel="LinkedIn steps without a provider"
              isDemo={isDemo}
              href="/dashboard/campaigns"
            />
          </div>

          {/* WF-19: enrollment-outcome breakdown + WF-09 email
              engagement, where null means "unavailable", never zero. */}
          <div className="glass-card p-6" data-testid="enrollment-breakdown">
            <h3 className="text-16 font-semibold text-white">Enrollment outcomes</h3>
            <p className="text-12 text-black-400 mt-0.5">
              Distinct prospects: {shown.prospects} lead
              {shown.prospects === 1 ? "" : "s"} across the shown campaigns
              (a lead in two campaigns counts once).
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 mt-4 text-center">
              <div>
                <p className="text-20 font-bold text-white">{shown.enrollments.inProgress}</p>
                <p className="text-12 text-black-400">In progress</p>
              </div>
              <div>
                <p className="text-20 font-bold text-white">{shown.enrollments.completed}</p>
                <p className="text-12 text-black-400">Completed</p>
              </div>
              <div>
                <p className="text-20 font-bold text-white">{shown.enrollments.stopped}</p>
                <p className="text-12 text-black-400">Stopped</p>
              </div>
              <div>
                <p className="text-20 font-bold text-rose-300">{shown.executions.failed}</p>
                <p className="text-12 text-black-400">Failed executions</p>
              </div>
              <div>
                <p className="text-20 font-bold text-white">{shown.executions.stopped}</p>
                <p className="text-12 text-black-400">Stopped executions</p>
              </div>
              <div>
                <p className="text-20 font-bold text-white">{shown.executions.total}</p>
                <p className="text-12 text-black-400">Executions total</p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-5 pt-4 border-t border-black-700/60 text-center">
              <div>
                <p className="text-16 font-bold text-white">
                  {shown.email.opened === null ? "—" : shown.email.opened}
                </p>
                <p className="text-12 text-black-400">
                  Opened{shown.email.opened === null ? " (unavailable)" : ""}
                </p>
              </div>
              <div>
                <p className="text-16 font-bold text-white">
                  {shown.email.clicked === null ? "—" : shown.email.clicked}
                </p>
                <p className="text-12 text-black-400">
                  Clicked{shown.email.clicked === null ? " (unavailable)" : ""}
                </p>
              </div>
              <div>
                <p className="text-16 font-bold text-white">
                  {shown.email.sentProviderConfirmed}
                </p>
                <p className="text-12 text-black-400">Provider-confirmed sends</p>
              </div>
              <div>
                <p className="text-16 font-bold text-white">
                  {shown.email.sentSimulated}
                </p>
                <p className="text-12 text-black-400">Simulated sends (not in reply rate)</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="glass-card p-6 flex flex-col justify-between">
              <div className="flex items-center justify-between pb-3 border-b border-black-700">
                <div>
                  <h3 className="text-16 font-semibold text-white">
                    Campaign Performance
                  </h3>
                  <p className="text-12 text-black-400 mt-0.5">
                    Connections vs messages sent, by campaign
                  </p>
                </div>
              </div>
              <div className="pt-6 h-[260px]">
                {performanceData.length === 0 ? (
                  <p className="text-13 text-black-400">
                    No campaign activity recorded yet.
                  </p>
                ) : (
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={performanceData}>
                      <XAxis dataKey="name" />
                      <YAxis />
                      <Tooltip />
                      <Bar dataKey="messages" name="Messages" fill="#642cff" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="connections" name="Connections" fill="#ff4d00" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="glass-card p-6 flex flex-col justify-between">
              <div className="pb-3 border-b border-black-700">
                <h3 className="text-16 font-semibold text-white">
                  Channel Volume
                </h3>
                <p className="text-12 text-black-400 mt-0.5">
                  LinkedIn vs email sends, recorded totals
                </p>
              </div>
              <div className="py-6 flex items-center justify-center">
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie data={channelBreakdownData} dataKey="value" nameKey="name">
                      <Cell fill="#642cff" />
                      <Cell fill="#ff4d00" />
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <p className="rounded-xl border border-black-700 bg-black-800/60 p-3 text-12 text-black-300 text-center">
                LinkedIn steps are recorded as skipped until an authorized
                LinkedIn provider is connected — they are not counted as
                sent.
              </p>
            </div>
          </div>

          <div className="glass-card p-6">
            <div className="flex items-center justify-between pb-4 border-b border-black-700">
              <div>
                <h3 className="text-16 font-semibold text-white">
                  Top Performing Campaigns
                </h3>
                <p className="text-12 text-black-400 mt-0.5">
                  Campaigns ranked by recorded sends
                </p>
              </div>
            </div>
            <div className="overflow-x-auto mt-2">
              {topCampaigns.length === 0 ? (
                <p className="text-13 text-black-400">
                  No campaigns yet. Create a campaign to see it here.
                </p>
              ) : (
                <table className="w-full text-left text-13">
                  <thead>
                    <tr className="border-b border-black-700/60 text-11 font-semibold uppercase tracking-wider text-black-400">
                      <th className="py-3 px-3">Campaign</th>
                      <th className="py-3 px-3">Channel</th>
                      <th className="py-3 px-3">Sent</th>
                      <th className="py-3 px-3">Replies</th>
                      <th className="py-3 px-3 text-right">Reply Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black-700/40">
                    {topCampaigns.map(({ campaign, stats }) => {
                      const sent =
                        stats.email.sent +
                        stats.linkedin.connectionRequestsSent +
                        stats.linkedin.messagesSent;
                      return (
                        <tr key={campaign.id} className="table-row-hover">
                          <td className="py-3.5 px-3 font-semibold text-white">
                            <Link
                              href={`/dashboard/campaigns/${campaign.id}`}
                              className="hover:underline"
                            >
                              {campaign.name}
                            </Link>
                          </td>
                          <td className="py-3.5 px-3">
                            <Badge
                              variant={
                                campaign.type === "mixed"
                                  ? "orange"
                                  : campaign.type === "linkedin"
                                  ? "blue"
                                  : "purple"
                              }
                            >
                              {campaign.type}
                            </Badge>
                          </td>
                          <td className="py-3.5 px-3 text-black-300">{sent}</td>
                          <td className="py-3.5 px-3 text-black-300">
                            {stats.repliesTotal}
                          </td>
                          <td className="py-3.5 px-3 text-right font-bold text-emerald-400">
                            {pct(stats.replyRate.replies, stats.replyRate.sentProviderConfirmed)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
