"use client";

import * as React from "react";
import { Plus, Upload, Download, Trash2, Search, Linkedin, Target, Check, AlertTriangle, Tags, Copy, ChevronLeft, ChevronRight, X, CalendarCheck, Pencil } from "lucide-react";
import { DemoBanner, Badge, Modal } from "@/components/ui";
import { CsvImport } from "@/components/dashboard/CsvImport";
import { formatDate } from "@/lib/utils";
import {
  getCampaignsRepository,
  getLeadsRepository,
  resolveWorkspaceId,
} from "@/lib/data";
import {
  findDuplicateGroups,
  countDuplicatedLeads,
  type DuplicateGroup,
} from "@/lib/data/duplicates";
import { leadsToCsv } from "@/lib/data/csv";
import {
  meetingBookedAt,
  meetingBookedPatch,
  sortLeads,
  type LeadSortKey,
  type TagOperationResult,
} from "@/lib/data/leads";
import type { Campaign, Lead } from "@/types";

export default function LeadsPage() {
  const leadsRepo = React.useMemo(() => getLeadsRepository(), []);
  const campaignsRepo = React.useMemo(() => getCampaignsRepository(), []);
  const isDemo = leadsRepo.mode === "demo";

  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);
  const [leads, setLeads] = React.useState<Lead[]>([]);
  const [campaigns, setCampaigns] = React.useState<Campaign[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>("all");
  const [companyFilter, setCompanyFilter] = React.useState<string>("all");
  // WF-18: sorting controls (same keys as the repository's server-side
  // sort — the page sorts the loaded list with the shared helper).
  const [sortBy, setSortBy] = React.useState<LeadSortKey>("created_at");
  const [sortDir, setSortDir] = React.useState<"asc" | "desc">("desc");
  // WF-18: lead detail/edit drawer, persisted through updateLead.
  const [editingLead, setEditingLead] = React.useState<Lead | null>(null);
  const [editFirstName, setEditFirstName] = React.useState("");
  const [editLastName, setEditLastName] = React.useState("");
  const [editEmail, setEditEmail] = React.useState("");
  const [editCompany, setEditCompany] = React.useState("");
  const [editJobTitle, setEditJobTitle] = React.useState("");
  const [editLinkedin, setEditLinkedin] = React.useState("");
  const [editStatus, setEditStatus] = React.useState<string>("new");
  const [editTags, setEditTags] = React.useState("");
  const [isEditSaving, setIsEditSaving] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNotice, setActionNotice] = React.useState<string | null>(null);

  // CRM polish: tag (list) filter + management, pagination, duplicates.
  const [tagFilter, setTagFilter] = React.useState<string>("all");
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(10);
  const [showTagManager, setShowTagManager] = React.useState(false);
  const [showDuplicates, setShowDuplicates] = React.useState(false);
  const [renameDrafts, setRenameDrafts] = React.useState<Record<string, string>>({});
  const [confirmDeleteTag, setConfirmDeleteTag] = React.useState<string | null>(null);
  const [bulkTagName, setBulkTagName] = React.useState("");

  // Modals
  const [isAddModalOpen, setIsAddModalOpen] = React.useState(false);
  const [isCsvModalOpen, setIsCsvModalOpen] = React.useState(false);
  const [isEnrollModalOpen, setIsEnrollModalOpen] = React.useState(false);
  const [enrollTargetLeadId, setEnrollTargetLeadId] = React.useState<string | null>(null);

  // Add lead form state
  const [newFirstName, setNewFirstName] = React.useState("");
  const [newLastName, setNewLastName] = React.useState("");
  const [newEmail, setNewEmail] = React.useState("");
  const [newCompany, setNewCompany] = React.useState("");
  const [newJobTitle, setNewJobTitle] = React.useState("");
  const [newLinkedin, setNewLinkedin] = React.useState("");
  const [newTags, setNewTags] = React.useState("Outreach, Q4");

  // CSV import lives in the shared CsvImport component (P4 Stage 2);
  // this counter remounts it fresh every time the modal opens.
  const [csvSession, setCsvSession] = React.useState(0);

  // ---------------------------------------------------------------------------
  // Data loading through the repository layer (Supabase when configured,
  // labelled demo store otherwise).
  // ---------------------------------------------------------------------------
  const loadData = React.useCallback(async () => {
    const ws = await resolveWorkspaceId();
    setWorkspaceId(ws);
    if (!ws) {
      setLeads([]);
      setCampaigns([]);
      return;
    }
    const [leadRows, campaignRows] = await Promise.all([
      leadsRepo.listLeads(ws),
      campaignsRepo.listCampaigns(ws),
    ]);
    setLeads(leadRows);
    setCampaigns(campaignRows);
  }, [leadsRepo, campaignsRepo]);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await loadData();
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load leads."
          );
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadData]);

  // Tags are the list model: derived from the loaded leads (which come
  // from the repository), with per-tag counts for the manager panel.
  const tagCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const lead of leads) {
      for (const t of lead.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => a.tag.localeCompare(b.tag));
  }, [leads]);

  const duplicateGroups: DuplicateGroup[] = React.useMemo(
    () => findDuplicateGroups(leads),
    [leads]
  );

  // UI-30: distinct companies for the wired company filter.
  const companies = React.useMemo(
    () =>
      Array.from(
        new Set(leads.map((l) => (l.company ?? "").trim()).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b)),
    [leads]
  );

  // Filtered + sorted Leads (WF-18).
  const filteredLeads = sortLeads(
    leads.filter((lead) => {
    const fullName = `${lead.first_name || ""} ${lead.last_name || ""}`.toLowerCase();
    const matchesSearch =
      fullName.includes(searchQuery.toLowerCase()) ||
      (lead.email || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
      (lead.company || "").toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus = statusFilter === "all" || lead.status === statusFilter;
    const matchesCompany =
      companyFilter === "all" ||
      (lead.company && lead.company.toLowerCase() === companyFilter.toLowerCase());
    const matchesTag = tagFilter === "all" || (lead.tags ?? []).includes(tagFilter);

    return matchesSearch && matchesStatus && matchesCompany && matchesTag;
    }),
    sortBy,
    sortDir
  );

  // Pagination over the filtered set.
  const pageCount = Math.max(1, Math.ceil(filteredLeads.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pagedLeads = filteredLeads.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize
  );

  React.useEffect(() => {
    setPage(1);
  }, [searchQuery, statusFilter, tagFilter, companyFilter, sortBy, sortDir, pageSize]);

  // Select all toggle
  const allSelected =
    filteredLeads.length > 0 && selectedIds.length === filteredLeads.length;

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredLeads.map((l) => l.id));
    }
  };

  const handleToggleLead = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  // Add Lead submit — persists through the repository.
  const handleAddLeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail || !newFirstName || !workspaceId) return;
    setActionError(null);
    try {
      const newLead = await leadsRepo.createLead(workspaceId, {
        first_name: newFirstName,
        last_name: newLastName || undefined,
        email: newEmail,
        company: newCompany || undefined,
        job_title: newJobTitle || undefined,
        linkedin_url: newLinkedin || undefined,
        tags: newTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setLeads((prev) => [newLead, ...prev]);
      setIsAddModalOpen(false);
      setNewFirstName("");
      setNewLastName("");
      setNewEmail("");
      setNewCompany("");
      setNewJobTitle("");
      setNewLinkedin("");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to add the lead."
      );
    }
  };

  // Bulk actions
  const handleBulkDelete = async () => {
    setActionError(null);
    try {
      await leadsRepo.deleteLeads(selectedIds);
      setLeads((prev) => prev.filter((l) => !selectedIds.includes(l.id)));
      setSelectedIds([]);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to delete the leads."
      );
    }
  };

  const handleDeleteSingle = async (id: string) => {
    setActionError(null);
    try {
      await leadsRepo.deleteLead(id);
      setLeads((prev) => prev.filter((l) => l.id !== id));
      setSelectedIds((prev) => prev.filter((i) => i !== id));
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to delete the lead."
      );
    }
  };

  // ---------------------------------------------------------------------------
  // Meeting booked — manual outcome tracking (no calendar integration
  // exists and nothing auto-detects meetings). Marks the lead
  // `converted` and records when the meeting was booked. One-shot:
  // a lead with a meeting already booked shows its booked date
  // instead of this action.
  // ---------------------------------------------------------------------------
  const handleMarkMeetingBooked = async (lead: Lead) => {
    if (meetingBookedAt(lead)) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await leadsRepo.updateLead(
        lead.id,
        meetingBookedPatch(lead)
      );
      setLeads((prev) => prev.map((l) => (l.id === lead.id ? updated : l)));
      setActionNotice(
        `Meeting booked for ${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim() +
          ` — marked as converted${isDemo ? " (demo store)." : "."}`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to mark the meeting booked."
      );
    }
  };

  // ---------------------------------------------------------------------------
  // Lists & tags management — tags are the list model; every operation
  // goes through the repository and the list is re-read afterwards.
  // ---------------------------------------------------------------------------
  const runTagOp = async (op: () => Promise<TagOperationResult>, done: string) => {
    if (!workspaceId) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const result = await op();
      await loadData();
      setActionNotice(
        `${done} (${result.applied} lead${result.applied === 1 ? "" : "s"} updated` +
          (result.failed > 0 ? `, ${result.failed} failed` : "") +
          ")."
      );
      if (result.failed > 0) {
        setActionError(
          `${result.failed} lead(s) could not be updated — see the notice above. The rest were updated.`
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "The tag operation failed.");
    }
  };

  const handleRenameTag = async (from: string) => {
    const to = (renameDrafts[from] ?? "").trim();
    if (!to || to === from || !workspaceId) return;
    await runTagOp(
      () => leadsRepo.renameTag(workspaceId, from, to),
      `Renamed list "${from}" to "${to}"`
    );
    setRenameDrafts((prev) => {
      const next = { ...prev };
      delete next[from];
      return next;
    });
    if (tagFilter === from) setTagFilter(to);
  };

  const handleDeleteTag = async (tag: string) => {
    if (!workspaceId) return;
    await runTagOp(
      () => leadsRepo.deleteTag(workspaceId, tag),
      `Removed list "${tag}" from its leads`
    );
    setConfirmDeleteTag(null);
    if (tagFilter === tag) setTagFilter("all");
  };

  const handleBulkTag = async (mode: "apply" | "remove") => {
    const tag = bulkTagName.trim();
    if (!tag || selectedIds.length === 0 || !workspaceId) return;
    await runTagOp(
      () =>
        mode === "apply"
          ? leadsRepo.applyTag(workspaceId, selectedIds, tag)
          : leadsRepo.removeTag(workspaceId, selectedIds, tag),
      mode === "apply" ? `Tagged selected leads as "${tag}"` : `Removed "${tag}" from selected leads`
    );
    if (mode === "apply") setBulkTagName("");
  };

  // WF-18: open the detail/edit drawer for one lead.
  const openEditDrawer = (lead: Lead) => {
    setEditingLead(lead);
    setEditFirstName(lead.first_name ?? "");
    setEditLastName(lead.last_name ?? "");
    setEditEmail(lead.email ?? "");
    setEditCompany(lead.company ?? "");
    setEditJobTitle(lead.job_title ?? "");
    setEditLinkedin(lead.linkedin_url ?? "");
    setEditStatus(lead.status ?? "new");
    setEditTags((lead.tags ?? []).join(", "));
    setActionError(null);
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLead) return;
    setIsEditSaving(true);
    setActionError(null);
    try {
      const updated = await leadsRepo.updateLead(editingLead.id, {
        first_name: editFirstName.trim() || undefined,
        last_name: editLastName.trim() || undefined,
        email: editEmail.trim() || undefined,
        company: editCompany.trim() || undefined,
        job_title: editJobTitle.trim() || undefined,
        linkedin_url: editLinkedin.trim() || undefined,
        status: editStatus as Lead["status"],
        tags: editTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      setEditingLead(null);
      setActionNotice(`Updated ${updated.first_name ?? ""} ${updated.last_name ?? ""}`.trim() + ".");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to save the lead."
      );
    } finally {
      setIsEditSaving(false);
    }
  };

  // ---------------------------------------------------------------------------
  // CSV export — a real download of the currently filtered leads.
  // ---------------------------------------------------------------------------
  const handleExportCsv = () => {
    const csv = leadsToCsv(filteredLeads);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nxtsend-leads.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // ---------------------------------------------------------------------------
  // Enrollment — records a real assignment in the campaigns repository.
  // Sequence execution stays simulated; only the assignment is recorded.
  // ---------------------------------------------------------------------------
  const handleEnroll = async (campaign: Campaign) => {
    if (!workspaceId) return;
    const leadIds = enrollTargetLeadId
      ? [enrollTargetLeadId]
      : selectedIds;
    if (leadIds.length === 0) return;
    setActionError(null);
    setActionNotice(null);
    try {
      const { enrolled, skipped } = await campaignsRepo.enrollLeads(
        workspaceId,
        campaign.id,
        leadIds
      );
      setActionNotice(
        `Enrolled ${enrolled} lead(s) into "${campaign.name}"` +
          (skipped > 0 ? ` — ${skipped} already enrolled, skipped.` : ".") +
          (isDemo ? " Assignment saved in the demo store; sequence execution is simulated." : "")
      );
      setIsEnrollModalOpen(false);
      setEnrollTargetLeadId(null);
      setSelectedIds([]);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to enroll the leads."
      );
      setIsEnrollModalOpen(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      <DemoBanner feature="Lead Database" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-24 sm:text-28 font-bold tracking-tight text-white">
              Leads & Contacts
            </h1>
            {isDemo && <span className="demo-badge">Demo Data</span>}
          </div>
          <p className="mt-1 text-14 text-black-300">
            Manage prospects, enrich contacts, and enroll leads into outreach pipelines.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              setCsvSession((s) => s + 1);
              setIsCsvModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2.5 text-13 font-medium text-white transition-colors"
          >
            <Upload className="h-4 w-4 text-orange-400" />
            <span>Import CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredLeads.length === 0}
            className="inline-flex items-center gap-2 rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2.5 text-13 font-medium text-white transition-colors disabled:opacity-40"
          >
            <Download className="h-4 w-4 text-emerald-400" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => setIsAddModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-purple-600 hover:bg-purple-500 px-4 py-2.5 text-13 font-semibold text-white shadow-glow-purple transition-all"
          >
            <Plus className="h-4 w-4" />
            <span>Add Lead</span>
          </button>
        </div>
      </div>

      {/* Load / action feedback */}
      {loadError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/20 px-5 py-3 text-13 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}
      {actionError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/20 px-5 py-3 text-13 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}
      {actionNotice && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/20 px-5 py-3 text-13 text-emerald-200">
          {actionNotice}
        </div>
      )}

      {/* Search and Filters Bar */}
      <div className="glass-card p-4 flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative w-full md:w-80">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-black-400 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, email, company..."
            className="input-field pl-10 py-2.5 text-13"
          />
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto flex-wrap">
          {/* Status Filter */}
          <div className="flex items-center gap-2 flex-1 md:flex-initial">
            <span className="text-12 text-black-400 font-medium">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
            >
              <option value="all">All</option>
              <option value="new">New</option>
              <option value="contacted">Contacted</option>
              <option value="replied">Replied</option>
              <option value="converted">Converted</option>
              <option value="unresponsive">Unresponsive</option>
            </select>
          </div>

          {/* List (tag) Filter */}
          <div className="flex items-center gap-2 flex-1 md:flex-initial">
            <span className="text-12 text-black-400 font-medium">List:</span>
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
              aria-label="Filter by list (tag)"
            >
              <option value="all">All lists</option>
              {tagCounts.map(({ tag }) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </div>

          {/* Company Filter (UI-30: was dead state, now wired) */}
          <div className="flex items-center gap-2 flex-1 md:flex-initial">
            <span className="text-12 text-black-400 font-medium">Company:</span>
            <select
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
              aria-label="Filter by company"
            >
              <option value="all">All companies</option>
              {companies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {/* Sort (WF-18) */}
          <div className="flex items-center gap-2 flex-1 md:flex-initial">
            <span className="text-12 text-black-400 font-medium">Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LeadSortKey)}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
              aria-label="Sort leads by"
            >
              <option value="created_at">Newest first</option>
              <option value="first_name">First name</option>
              <option value="last_name">Last name</option>
              <option value="company">Company</option>
              <option value="email">Email</option>
              <option value="status">Status</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white hover:bg-black-700"
              aria-label={sortDir === "asc" ? "Sort ascending — switch to descending" : "Sort descending — switch to ascending"}
              title={sortDir === "asc" ? "Ascending — click for descending" : "Descending — click for ascending"}
            >
              {sortDir === "asc" ? "↑ A–Z" : "↓ Z–A"}
            </button>
          </div>

          {/* Page size */}
          <div className="flex items-center gap-2">
            <span className="text-12 text-black-400 font-medium">Per page:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
              aria-label="Leads per page"
            >
              <option value={5}>5</option>
              <option value={10}>10</option>
              <option value={25}>25</option>
            </select>
          </div>
        </div>
      </div>

      {/* CRM tools toolbar: lists & tags manager + duplicates review */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => setShowTagManager((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-12 font-medium transition-colors border ${
            showTagManager
              ? "bg-purple-600 text-white border-purple-500"
              : "bg-black-800 hover:bg-black-700 border-black-600 text-white"
          }`}
        >
          <Tags className="h-3.5 w-3.5" />
          <span>Manage Lists & Tags ({tagCounts.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setShowDuplicates((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-12 font-medium transition-colors border ${
            showDuplicates
              ? "bg-purple-600 text-white border-purple-500"
              : "bg-black-800 hover:bg-black-700 border-black-600 text-white"
          }`}
        >
          <Copy className="h-3.5 w-3.5" />
          <span>
            Possible Duplicates ({duplicateGroups.length} groups ·{" "}
            {countDuplicatedLeads(duplicateGroups)} leads)
          </span>
        </button>
      </div>

      {/* Lists & Tags manager panel */}
      {showTagManager && (
        <div className="glass-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-15 font-semibold text-white">Lists & Tags</h3>
              <p className="text-12 text-black-400 mt-0.5">
                Lists are tags on leads. Renaming or removing a list updates
                every lead in it, through the data layer.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowTagManager(false)}
              className="h-7 w-7 flex items-center justify-center rounded-lg text-black-400 hover:text-white hover:bg-black-700/50"
              aria-label="Close lists manager"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {tagCounts.length === 0 && (
            <p className="text-13 text-black-400">
              No lists yet. Tag a lead (Add Lead, CSV import, or select leads
              and use the tag box in the selection bar) to create one.
            </p>
          )}
          <div className="divide-y divide-black-700/50">
            {tagCounts.map(({ tag, count }) => (
              <div key={tag} className="py-3 flex flex-wrap items-center gap-3">
                <span className="rounded-md bg-purple-600/15 border border-purple-500/30 px-2 py-1 text-12 font-semibold text-purple-200 min-w-[90px] text-center">
                  {tag}
                </span>
                <span className="text-12 text-black-400">
                  {count} lead{count === 1 ? "" : "s"}
                </span>
                <div className="flex items-center gap-2 ml-auto flex-wrap">
                  <input
                    type="text"
                    value={renameDrafts[tag] ?? ""}
                    onChange={(e) =>
                      setRenameDrafts((prev) => ({ ...prev, [tag]: e.target.value }))
                    }
                    placeholder={`Rename "${tag}" to…`}
                    className="input-field py-1.5 text-12 w-44"
                    aria-label={`New name for ${tag}`}
                  />
                  <button
                    type="button"
                    disabled={!renameDrafts[tag]?.trim() || renameDrafts[tag]?.trim() === tag}
                    onClick={() => handleRenameTag(tag)}
                    className="rounded-lg bg-black-700 hover:bg-black-600 px-3 py-1.5 text-12 font-medium text-white disabled:opacity-40"
                  >
                    Rename
                  </button>
                  {confirmDeleteTag === tag ? (
                    <>
                      <span className="text-12 text-rose-300">Remove from all leads?</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteTag(tag)}
                        className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-12 font-semibold text-white"
                      >
                        Confirm remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTag(null)}
                        className="rounded-lg bg-black-700 hover:bg-black-600 px-3 py-1.5 text-12 font-medium text-white"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTag(tag)}
                      className="rounded-lg bg-rose-950/60 hover:bg-rose-900 border border-rose-500/40 px-3 py-1.5 text-12 font-medium text-rose-300"
                    >
                      Delete list
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Possible duplicates panel */}
      {showDuplicates && (
        <div className="glass-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-15 font-semibold text-white">Possible Duplicates</h3>
              <p className="text-12 text-black-400 mt-0.5">
                Groups sharing an email address, or the same name at the same
                company. Nothing is merged automatically — review and delete
                the records you don&apos;t need.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDuplicates(false)}
              className="h-7 w-7 flex items-center justify-center rounded-lg text-black-400 hover:text-white hover:bg-black-700/50"
              aria-label="Close duplicates review"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {duplicateGroups.length === 0 && (
            <p className="text-13 text-black-400">
              No possible duplicates found in the current lead set.
            </p>
          )}
          <div className="space-y-4">
            {duplicateGroups.map((group) => (
              <div
                key={`${group.reason}:${group.key}`}
                className="rounded-xl border border-black-700 bg-black-800/40 p-4 space-y-2"
              >
                <p className="text-12 font-semibold text-amber-300">
                  {group.reason === "email"
                    ? `Same email: ${group.key}`
                    : `Same name & company: ${group.key}`}
                </p>
                <div className="divide-y divide-black-700/50">
                  {group.leads.map((lead) => (
                    <div key={lead.id} className="py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-13 font-medium text-white truncate">
                          {lead.first_name} {lead.last_name}
                          <span className="text-black-400 font-normal">
                            {" "}
                            · {lead.email} · {lead.company || "—"} · {lead.status}
                          </span>
                        </p>
                        <p className="text-11 text-black-500">
                          Added {formatDate(lead.created_at, "short")} · tags:{" "}
                          {lead.tags.length ? lead.tags.join(", ") : "none"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteSingle(lead.id)}
                        className="h-7 w-7 shrink-0 flex items-center justify-center rounded-lg text-rose-400 hover:bg-rose-950/30"
                        title="Delete this lead"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bulk Action Banner (when items are checked) */}
      {selectedIds.length > 0 && (
        <div className="flex items-center justify-between rounded-2xl bg-purple-950/40 border border-purple-500/40 px-5 py-3 text-13 text-white animate-fade-in">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-purple-300">
              {selectedIds.length} leads selected
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Tag / untag the selection */}
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={bulkTagName}
                onChange={(e) => setBulkTagName(e.target.value)}
                placeholder="List / tag name…"
                className="rounded-lg border border-purple-500/40 bg-black-900/60 px-2.5 py-1.5 text-12 text-white placeholder-black-500 focus:outline-none focus:border-purple-400 w-36"
                aria-label="Tag name for selected leads"
              />
              <button
                type="button"
                disabled={!bulkTagName.trim()}
                onClick={() => handleBulkTag("apply")}
                className="rounded-lg bg-black-700 hover:bg-black-600 px-3 py-1.5 text-12 font-medium text-white disabled:opacity-40"
              >
                Tag
              </button>
              <button
                type="button"
                disabled={!bulkTagName.trim()}
                onClick={() => handleBulkTag("remove")}
                className="rounded-lg bg-black-700 hover:bg-black-600 px-3 py-1.5 text-12 font-medium text-white disabled:opacity-40"
              >
                Untag
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setEnrollTargetLeadId(null);
                setIsEnrollModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 px-3 py-1.5 text-12 font-medium text-white transition-colors"
            >
              <Target className="h-3.5 w-3.5" />
              <span>Enroll in Campaign</span>
            </button>

            <button
              type="button"
              onClick={handleBulkDelete}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900 border border-rose-500/40 px-3 py-1.5 text-12 font-medium text-rose-300 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Selected</span>
            </button>
          </div>
        </div>
      )}

      {/* Leads Table */}
      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-13 border-collapse">
            <thead>
              <tr className="border-b border-black-700/80 bg-black-800/40 text-11 font-semibold uppercase tracking-wider text-black-400">
                <th className="py-3.5 px-4 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={handleToggleSelectAll}
                    className="h-4 w-4 rounded border-black-600 bg-black-800 text-purple-600"
                  />
                </th>
                <th className="py-3.5 px-4">Lead Name</th>
                <th className="py-3.5 px-4">Company</th>
                <th className="py-3.5 px-4">Job Title</th>
                <th className="py-3.5 px-3">LinkedIn</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4">Tags</th>
                <th className="py-3.5 px-4">Added</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black-700/50">
              {isLoading && (
                <tr>
                  <td colSpan={9} className="py-10 px-4 text-center text-black-400">
                    Loading leads…
                  </td>
                </tr>
              )}
              {!isLoading && filteredLeads.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-10 px-4 text-center text-black-400">
                    No leads found. Add a lead or import a CSV to get started.
                  </td>
                </tr>
              )}
              {pagedLeads.map((lead) => {
                const isSelected = selectedIds.includes(lead.id);
                const initials = `${lead.first_name?.[0] || ""}${lead.last_name?.[0] || ""}`.toUpperCase();
                const bookedAt = meetingBookedAt(lead);

                return (
                  <tr
                    key={lead.id}
                    className={`table-row-hover ${isSelected ? "bg-purple-950/20" : ""}`}
                  >
                    <td className="py-4 px-4 text-center">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleLead(lead.id)}
                        className="h-4 w-4 rounded border-black-600 bg-black-800 text-purple-600"
                      />
                    </td>

                    {/* Avatar + Name + Email */}
                    <td className="py-4 px-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-purple-600/20 text-purple-300 text-11 font-bold border border-purple-500/30">
                          {initials || "LD"}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate flex items-center gap-1.5">
                            <span>
                              {lead.first_name} {lead.last_name}
                            </span>
                            {isDemo && (
                              <span className="demo-badge text-10 py-0 px-1.5">
                                Demo
                              </span>
                            )}
                          </div>
                          <div className="text-11 text-black-400 truncate">
                            {lead.email}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Company */}
                    <td className="py-4 px-4 font-medium text-white">
                      {lead.company || "—"}
                    </td>

                    {/* Job Title */}
                    <td className="py-4 px-4 text-black-300">
                      {lead.job_title || "—"}
                    </td>

                    {/* LinkedIn Link */}
                    <td className="py-4 px-3">
                      {lead.linkedin_url ? (
                        <a
                          href={lead.linkedin_url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600/15 text-blue-400 hover:bg-blue-600/30 transition-colors"
                          title="LinkedIn Profile"
                        >
                          <Linkedin className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        <span className="text-black-600">—</span>
                      )}
                    </td>

                    {/* Status badge */}
                    <td className="py-4 px-4">
                      <Badge
                        variant={
                          lead.status === "replied"
                            ? "green"
                            : lead.status === "contacted"
                            ? "blue"
                            : lead.status === "converted"
                            ? "purple"
                            : lead.status === "unresponsive"
                            ? "red"
                            : "gray"
                        }
                      >
                        {lead.status}
                      </Badge>
                    </td>

                    {/* Tags */}
                    <td className="py-4 px-4">
                      <div className="flex flex-wrap gap-1 max-w-[160px]">
                        {lead.tags.slice(0, 2).map((t, idx) => (
                          <span
                            key={idx}
                            className="rounded-md bg-black-700/80 px-1.5 py-0.5 text-10 text-black-300"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </td>

                    {/* Added Date */}
                    <td className="py-4 px-4 text-12 text-black-400 whitespace-nowrap">
                      {formatDate(lead.created_at, "short")}
                    </td>

                    {/* Actions */}
                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        {bookedAt ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/15 border border-emerald-500/30 px-2 py-1 text-11 font-medium text-emerald-300"
                            title={`Meeting booked ${formatDate(bookedAt, "short")}`}
                          >
                            <CalendarCheck className="h-3.5 w-3.5" />
                            <span>
                              Meeting {formatDate(bookedAt, "short")}
                            </span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleMarkMeetingBooked(lead)}
                            className="h-7 w-7 flex items-center justify-center rounded-lg text-emerald-400 hover:bg-emerald-600/20"
                            title="Mark meeting booked"
                          >
                            <CalendarCheck className="h-3.5 w-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openEditDrawer(lead)}
                          className="h-7 w-7 flex items-center justify-center rounded-lg text-black-300 hover:bg-black-700 hover:text-white"
                          title="View / edit lead"
                          data-testid={`edit-lead-${lead.id}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setEnrollTargetLeadId(lead.id);
                            setIsEnrollModalOpen(true);
                          }}
                          className="h-7 w-7 flex items-center justify-center rounded-lg text-purple-400 hover:bg-purple-600/20"
                          title="Enroll in Campaign"
                        >
                          <Target className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteSingle(lead.id)}
                          className="h-7 w-7 flex items-center justify-center rounded-lg text-rose-400 hover:bg-rose-950/30"
                          title="Delete Lead"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {filteredLeads.length > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-black-700/70 text-12 text-black-300">
            <span>
              Showing{" "}
              <strong className="text-white">
                {(safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, filteredLeads.length)}
              </strong>{" "}
              of <strong className="text-white">{filteredLeads.length}</strong>{" "}
              leads
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage(safePage - 1)}
                className="inline-flex items-center gap-1 rounded-lg bg-black-800 hover:bg-black-700 border border-black-600 px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Prev</span>
              </button>
              <span className="text-black-400">
                Page <strong className="text-white">{safePage}</strong> of{" "}
                {pageCount}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount}
                onClick={() => setPage(safePage + 1)}
                className="inline-flex items-center gap-1 rounded-lg bg-black-800 hover:bg-black-700 border border-black-600 px-2.5 py-1.5 font-medium text-white disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* CSV IMPORT MODAL — the shared CsvImport component (P4 Stage 2):
          same pipeline the campaign wizard's Audience step uses. */}
      <Modal
        isOpen={isCsvModalOpen}
        onClose={() => setIsCsvModalOpen(false)}
        title="Import Leads via CSV"
        size="lg"
      >
        <CsvImport
          key={csvSession}
          workspaceId={workspaceId}
          isDemo={isDemo}
          existingLeads={leads}
          onImported={(created) => {
            if (created.length > 0) {
              setLeads((prev) => [...created, ...prev]);
            }
          }}
          onCancel={() => setIsCsvModalOpen(false)}
        />
      </Modal>

      {/* ADD LEAD MODAL */}
      <Modal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        title="Add New Lead"
      >
        <form onSubmit={handleAddLeadSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-12 text-black-300 mb-1">First Name *</label>
              <input
                type="text"
                required
                value={newFirstName}
                onChange={(e) => setNewFirstName(e.target.value)}
                placeholder="Jane"
                className="input-field py-2 text-13"
              />
            </div>
            <div>
              <label className="block text-12 text-black-300 mb-1">Last Name</label>
              <input
                type="text"
                value={newLastName}
                onChange={(e) => setNewLastName(e.target.value)}
                placeholder="Doe"
                className="input-field py-2 text-13"
              />
            </div>
          </div>

          <div>
            <label className="block text-12 text-black-300 mb-1">Work Email *</label>
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="jane.doe@company.com"
              className="input-field py-2 text-13"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-12 text-black-300 mb-1">Company</label>
              <input
                type="text"
                value={newCompany}
                onChange={(e) => setNewCompany(e.target.value)}
                placeholder="Linear"
                className="input-field py-2 text-13"
              />
            </div>
            <div>
              <label className="block text-12 text-black-300 mb-1">Job Title</label>
              <input
                type="text"
                value={newJobTitle}
                onChange={(e) => setNewJobTitle(e.target.value)}
                placeholder="Head of Engineering"
                className="input-field py-2 text-13"
              />
            </div>
          </div>

          <div>
            <label className="block text-12 text-black-300 mb-1">LinkedIn Profile URL</label>
            <input
              type="url"
              value={newLinkedin}
              onChange={(e) => setNewLinkedin(e.target.value)}
              placeholder="https://linkedin.com/in/janedoe"
              className="input-field py-2 text-13"
            />
          </div>

          <div>
            <label className="block text-12 text-black-300 mb-1">Tags (comma-separated)</label>
            <input
              type="text"
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder="Executive, Fintech, High Priority"
              className="input-field py-2 text-13"
            />
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
            <button
              type="button"
              onClick={() => setIsAddModalOpen(false)}
              className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-purple-600 hover:bg-purple-500 px-5 py-2 text-13 font-semibold text-white shadow-glow-purple"
            >
              Add Lead
            </button>
          </div>
        </form>
      </Modal>

      {/* LEAD DETAIL / EDIT DRAWER (WF-18) — reuses updateLead; edits
          persist across reload through the repository. */}
      <Modal
        isOpen={editingLead !== null}
        onClose={() => setEditingLead(null)}
        title={editingLead ? `Lead: ${editingLead.first_name ?? ""} ${editingLead.last_name ?? ""}`.trim() : "Lead"}
      >
        {editingLead && (
          <form onSubmit={handleEditSave} className="space-y-4" data-testid="lead-edit-drawer">
            <p className="text-12 text-black-400">
              Added {formatDate(editingLead.created_at, "short")}
              {editingLead.updated_at
                ? ` · updated ${formatDate(editingLead.updated_at, "short")}`
                : ""}
              {" · "}status: {editingLead.status}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-12 text-black-300 mb-1">First Name</label>
                <input
                  type="text"
                  value={editFirstName}
                  onChange={(e) => setEditFirstName(e.target.value)}
                  className="input-field py-2 text-13"
                />
              </div>
              <div>
                <label className="block text-12 text-black-300 mb-1">Last Name</label>
                <input
                  type="text"
                  value={editLastName}
                  onChange={(e) => setEditLastName(e.target.value)}
                  className="input-field py-2 text-13"
                />
              </div>
            </div>
            <div>
              <label className="block text-12 text-black-300 mb-1">Work Email</label>
              <input
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className="input-field py-2 text-13"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-12 text-black-300 mb-1">Company</label>
                <input
                  type="text"
                  value={editCompany}
                  onChange={(e) => setEditCompany(e.target.value)}
                  className="input-field py-2 text-13"
                />
              </div>
              <div>
                <label className="block text-12 text-black-300 mb-1">Job Title</label>
                <input
                  type="text"
                  value={editJobTitle}
                  onChange={(e) => setEditJobTitle(e.target.value)}
                  className="input-field py-2 text-13"
                />
              </div>
            </div>
            <div>
              <label className="block text-12 text-black-300 mb-1">LinkedIn Profile URL</label>
              <input
                type="url"
                value={editLinkedin}
                onChange={(e) => setEditLinkedin(e.target.value)}
                className="input-field py-2 text-13"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-12 text-black-300 mb-1">Status</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value)}
                  className="w-full rounded-xl border border-black-600 bg-black-800 px-3 py-2 text-13 text-white focus:outline-none focus:border-purple-500"
                >
                  <option value="new">New</option>
                  <option value="contacted">Contacted</option>
                  <option value="replied">Replied</option>
                  <option value="converted">Converted</option>
                  <option value="unresponsive">Unresponsive</option>
                </select>
              </div>
              <div>
                <label className="block text-12 text-black-300 mb-1">Tags (comma-separated)</label>
                <input
                  type="text"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  className="input-field py-2 text-13"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
              <button
                type="button"
                onClick={() => setEditingLead(null)}
                className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isEditSaving}
                className="rounded-xl bg-purple-600 hover:bg-purple-500 px-5 py-2 text-13 font-semibold text-white shadow-glow-purple disabled:opacity-40"
                data-testid="lead-edit-save"
              >
                {isEditSaving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* ENROLL MODAL */}
      <Modal
        isOpen={isEnrollModalOpen}
        onClose={() => setIsEnrollModalOpen(false)}
        title="Enroll in Campaign"
      >
        <div className="space-y-4">
          <p className="text-13 text-black-300">
            Select a campaign to enroll{" "}
            {enrollTargetLeadId ? "this lead" : "the selected leads"}:
          </p>
          <div className="space-y-2">
            {campaigns.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => handleEnroll(c)}
                className="flex w-full items-center justify-between rounded-xl border border-black-700 bg-black-800/80 hover:bg-purple-600/15 hover:border-purple-500 p-3 text-left transition-colors"
              >
                <div>
                  <span className="font-semibold text-white text-13 block">
                    {c.name}
                  </span>
                  <span className="text-11 text-black-400 capitalize">
                    {c.type} sequence &bull; {c.status}
                  </span>
                </div>
                <Check className="h-4 w-4 text-purple-400" />
              </button>
            ))}
            {campaigns.length === 0 && (
              <p className="text-12 text-black-400">
                No campaigns exist yet. Create a campaign first.
              </p>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
