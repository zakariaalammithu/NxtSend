"use client";

import * as React from "react";
import Link from "next/link";
import { User, Lock, Bell, Users, AlertTriangle, Check, Plus, Trash2, Loader2, ShieldCheck } from "lucide-react";
import { DemoBanner, Badge, Modal } from "@/components/ui";
import {
  getUserSettingsRepository,
  type UserSettingsData,
} from "@/lib/data/user-settings";
import {
  getSafetySettingsRepository,
  type SafetySettings,
} from "@/lib/data/safety-settings";
import { resolveWorkspaceId } from "@/lib/data";
import { describeLinkedInProvider } from "@/lib/linkedin/state";
import { validatePasswordChange } from "@/lib/user-settings/core";
import { useToast } from "@/components/ui/Toast";

interface Member {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "member";
  avatar: string;
}

export default function SettingsPage() {
  // UI-26: success/error toasts on every save + the invite flow.
  const { toast } = useToast();
  const settingsRepo = React.useMemo(() => getUserSettingsRepository(), []);
  const safetyRepo = React.useMemo(() => getSafetySettingsRepository(), []);
  const isDemo = settingsRepo.mode === "demo";
  const linkedinProvider = React.useMemo(() => describeLinkedInProvider(), []);
  const linkedinConnected = linkedinProvider.state === "connected";

  const [activeTab, setActiveTab] = React.useState<
    "profile" | "password" | "notifications" | "team" | "danger" | "safe"
  >("profile");

  // Profile Form State — loaded from (and saved through) the
  // user-settings repository: profiles.full_name + user_preferences
  // in live mode, the labelled demo store in Demo Mode.
  const [settingsData, setSettingsData] = React.useState<UserSettingsData | null>(null);
  const [settingsError, setSettingsError] = React.useState<string | null>(null);
  const [fullName, setFullName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [bio, setBio] = React.useState("");
  const [profileSaved, setProfileSaved] = React.useState(false);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = React.useState(false);

  // Password Form State (live mode only — see the tab body; Supabase
  // Auth does not re-verify the current password for a signed-in user)
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [passwordSaved, setPasswordSaved] = React.useState(false);
  const [passwordError, setPasswordError] = React.useState<string | null>(null);
  const [isSavingPassword, setIsSavingPassword] = React.useState(false);

  // Notifications State — persisted via the same repository.
  const [emailReplies, setEmailReplies] = React.useState(true);
  const [linkedinConnects, setLinkedinConnects] = React.useState(true);
  const [dailyDigest, setDailyDigest] = React.useState(false);
  const [bounceAlerts, setBounceAlerts] = React.useState(true);
  const [prefsSaved, setPrefsSaved] = React.useState(false);
  const [prefsError, setPrefsError] = React.useState<string | null>(null);
  const [isSavingPrefs, setIsSavingPrefs] = React.useState(false);

  // Safe sending limits — workspace-level (migration 022), loaded
  // from the safety repository: the stored row, or the defaults when
  // no row exists yet. These limits bind LinkedIn sending only once
  // a provider is connected; until then they are stored settings.
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);
  const [safetyLoaded, setSafetyLoaded] = React.useState(false);
  const [safetyError, setSafetyError] = React.useState<string | null>(null);
  const [capDraft, setCapDraft] = React.useState(15);
  const [startDraft, setStartDraft] = React.useState("09:00");
  const [endDraft, setEndDraft] = React.useState("18:00");
  const [daysDraft, setDaysDraft] = React.useState<number[]>([1, 2, 3, 4, 5]);
  const [rampUpDraft, setRampUpDraft] = React.useState(true);
  // WF-16: the timezone the working-hours window is read in.
  const [timezoneDraft, setTimezoneDraft] = React.useState("UTC");
  const [safetySaved, setSafetySaved] = React.useState(false);
  const [safetySaveError, setSafetySaveError] = React.useState<string | null>(null);
  const [isSavingSafety, setIsSavingSafety] = React.useState(false);

  const applySafety = (s: SafetySettings) => {
    setCapDraft(s.daily_connection_cap);
    setStartDraft(s.working_hours_start);
    setEndDraft(s.working_hours_end);
    setDaysDraft(s.working_days);
    setRampUpDraft(s.ramp_up_enabled);
    setTimezoneDraft(s.timezone ?? "UTC");
  };

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await settingsRepo.getSettings();
        if (cancelled) return;
        setSettingsData(data);
        setFullName(data.identity.full_name ?? "");
        setEmail(data.identity.email);
        setBio(data.bio);
        setEmailReplies(data.preferences.notify_replies);
        setLinkedinConnects(data.preferences.notify_connections);
        setDailyDigest(data.preferences.daily_digest);
        setBounceAlerts(data.preferences.bounce_alerts);
      } catch (err) {
        if (!cancelled) {
          setSettingsError(
            err instanceof Error ? err.message : "Failed to load your settings."
          );
        }
      }
      try {
        const ws = await resolveWorkspaceId();
        if (cancelled) return;
        setWorkspaceId(ws);
        if (ws) {
          const safety = await safetyRepo.get(ws);
          if (cancelled) return;
          applySafety(safety);
        }
      } catch (err) {
        if (!cancelled) {
          setSafetyError(
            err instanceof Error ? err.message : "Failed to load safe-sending limits."
          );
        }
      } finally {
        if (!cancelled) setSafetyLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settingsRepo, safetyRepo]);

  // Open on the tab requested by ?tab= (the sidebar's "+ New
  // Workspace" links to ?tab=team, where the create form lives).
  React.useEffect(() => {
    try {
      const tab = new URLSearchParams(window.location.search).get("tab");
      if (tab === "team" || tab === "danger" || tab === "profile" || tab === "password" || tab === "notifications" || tab === "safe") {
        setActiveTab(tab);
      }
    } catch {
      /* ignore malformed query strings */
    }
  }, []);

  // Team Members — real data (RBAC-04/05/06). Loaded from
  // GET /api/workspaces/[id]/members once the workspace resolves;
  // in demo mode there is no server, so the tab says so instead of
  // showing invented members.
  const [members, setMembers] = React.useState<Member[]>([]);
  const [myRole, setMyRole] = React.useState<"owner" | "admin" | "member">("member");
  const [membersLoading, setMembersLoading] = React.useState(false);
  const [membersError, setMembersError] = React.useState<string | null>(null);
  const [pendingInvites, setPendingInvites] = React.useState<
    { id: string; email: string; role: "admin" | "member"; expires_at: string }[]
  >([]);
  const [inviteLink, setInviteLink] = React.useState<string | null>(null);

  // Workspaces (RBAC-05) — the create form lives on this tab.
  const [myWorkspaces, setMyWorkspaces] = React.useState<
    { id: string; name: string; plan: string; role: string }[]
  >([]);
  const [newWorkspaceName, setNewWorkspaceName] = React.useState("");
  const [workspaceCreateError, setWorkspaceCreateError] = React.useState<string | null>(null);
  const [workspaceCreated, setWorkspaceCreated] = React.useState(false);
  const [isCreatingWorkspace, setIsCreatingWorkspace] = React.useState(false);

  // Ownership transfer (RBAC-06) — owner only.
  const [transferTarget, setTransferTarget] = React.useState("");
  const [transferConfirmOpen, setTransferConfirmOpen] = React.useState(false);
  const [transferError, setTransferError] = React.useState<string | null>(null);

  const loadTeam = React.useCallback(async (wsId: string) => {
    setMembersLoading(true);
    setMembersError(null);
    try {
      const res = await fetch(`/api/workspaces/${wsId}/members`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as {
        members?: { user_id: string; email: string; full_name: string | null; role: "owner" | "admin" | "member"; joined_at: string }[];
        pendingInvites?: { id: string; email: string; role: "admin" | "member"; expires_at: string }[];
        myRole?: "owner" | "admin" | "member";
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? `Failed to load members (${res.status})`);
      setMembers(
        (body.members ?? []).map((m) => ({
          id: m.user_id,
          name: m.full_name ?? m.email.split("@")[0] ?? "User",
          email: m.email,
          role: m.role,
          avatar: (m.full_name ?? m.email)
            .split(" ")
            .map((p) => p[0])
            .join("")
            .slice(0, 2)
            .toUpperCase(),
        }))
      );
      setPendingInvites(body.pendingInvites ?? []);
      setMyRole(body.myRole ?? "member");
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : "Failed to load members.");
    } finally {
      setMembersLoading(false);
    }
  }, []);

  const loadMyWorkspaces = React.useCallback(async () => {
    try {
      const res = await fetch("/api/workspaces", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as {
        workspaces?: { id: string; name: string; plan: string; role: string }[];
      };
      setMyWorkspaces(body.workspaces ?? []);
    } catch {
      /* workspaces list is best-effort chrome on this tab */
    }
  }, []);

  React.useEffect(() => {
    if (!workspaceId || isDemo) return;
    void loadTeam(workspaceId);
    void loadMyWorkspaces();
  }, [workspaceId, isDemo, loadTeam, loadMyWorkspaces]);

  // Invite Modal
  const [inviteModalOpen, setInviteModalOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<"admin" | "member">("member");
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);

  // Danger Modal
  const [deleteModalOpen, setDeleteModalOpen] = React.useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = React.useState("");
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [isDeletingWorkspace, setIsDeletingWorkspace] = React.useState(false);
  const [workspaceDeleted, setWorkspaceDeleted] = React.useState(false);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileSaved(false);
    setIsSavingProfile(true);
    try {
      const data = await settingsRepo.updateProfile({
        full_name: fullName,
        bio,
      });
      setSettingsData(data);
      setProfileSaved(true);
      toast("Profile saved.", "success");
      setTimeout(() => setProfileSaved(false), 2500);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to save your profile.";
      setProfileError(message);
      toast(message, "error");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSaved(false);
    const validated = validatePasswordChange({ newPassword, confirmPassword });
    if (!validated.ok) {
      setPasswordError(validated.error);
      return;
    }
    setIsSavingPassword(true);
    try {
      const result = await settingsRepo.changePassword(validated.value);
      if (!result.ok) {
        setPasswordError(result.error);
        return;
      }
      setPasswordSaved(true);
      setNewPassword("");
      setConfirmPassword("");
      setTimeout(() => setPasswordSaved(false), 2500);
    } finally {
      setIsSavingPassword(false);
    }
  };

  const handleSavePreferences = async () => {
    setPrefsError(null);
    setPrefsSaved(false);
    setIsSavingPrefs(true);
    try {
      const data = await settingsRepo.updatePreferences({
        notify_replies: emailReplies,
        notify_connections: linkedinConnects,
        daily_digest: dailyDigest,
        bounce_alerts: bounceAlerts,
      });
      setSettingsData(data);
      setPrefsSaved(true);
      toast("Notification preferences saved.", "success");
      setTimeout(() => setPrefsSaved(false), 2500);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to save preferences.";
      setPrefsError(message);
      toast(message, "error");
    } finally {
      setIsSavingPrefs(false);
    }
  };

  const handleSaveSafety = async () => {
    if (!workspaceId) {
      setSafetySaveError("No workspace loaded yet — please try again.");
      toast("No workspace loaded yet — please try again.", "error");
      return;
    }
    setSafetySaveError(null);
    setSafetySaved(false);
    setIsSavingSafety(true);
    try {
      const saved = await safetyRepo.save(workspaceId, {
        daily_connection_cap: Math.min(100, Math.max(1, Math.floor(capDraft) || 15)),
        working_hours_start: startDraft,
        working_hours_end: endDraft,
        working_days: daysDraft,
        ramp_up_enabled: rampUpDraft,
        timezone: timezoneDraft,
      });
      applySafety(saved);
      setSafetySaved(true);
      toast("Safe-sending limits saved.", "success");
      setTimeout(() => setSafetySaved(false), 2500);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to save safe-sending limits.";
      setSafetySaveError(message);
      toast(message, "error");
    } finally {
      setIsSavingSafety(false);
    }
  };

  const toggleSafetyDay = (day: number) => {
    setDaysDraft((prev) =>
      prev.includes(day)
        ? prev.filter((d) => d !== day)
        : [...prev, day].sort((a, b) => a - b)
    );
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail || !workspaceId) return;
    setInviteError(null);
    setInviteLink(null);
    setIsInviting(true);
    try {
      const res = await fetch("/api/workspaces/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, email: inviteEmail, role: inviteRole }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        acceptUrl?: string;
      };
      if (!res.ok) throw new Error(body.error ?? `Invite failed (${res.status})`);
      // No invite-mail sender exists yet: the inviter shares the
      // accept link (shown below with a copy button).
      setInviteLink(body.acceptUrl ?? null);
      setInviteEmail("");
      toast(
        `Invite link created for ${inviteEmail} — share it with them to join the workspace.`,
        "success"
      );
      await loadTeam(workspaceId);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to send the invite.";
      setInviteError(message);
      toast(message, "error");
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!window.confirm("Revoke this invite? The link will stop working.")) return;
    try {
      const res = await fetch(`/api/workspaces/invites/${inviteId}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Revoke failed (${res.status})`);
      }
      if (workspaceId) await loadTeam(workspaceId);
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : "Failed to revoke the invite.");
    }
  };

  const handleRoleChange = async (userId: string, role: "admin" | "member") => {
    if (!workspaceId) return;
    setMembersError(null);
    try {
      const res = await fetch(`/api/workspaces/${workspaceId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Role change failed (${res.status})`);
      await loadTeam(workspaceId);
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : "Failed to change the role.");
    }
  };

  const handleRemoveMember = async (id: string) => {
    if (!workspaceId) return;
    const member = members.find((m) => m.id === id);
    if (!window.confirm(`Remove ${member?.name ?? member?.email ?? "this member"} from the workspace? They will lose access immediately.`)) return;
    setMembersError(null);
    try {
      const res = await fetch(`/api/workspaces/${workspaceId}/members`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: id }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Remove failed (${res.status})`);
      await loadTeam(workspaceId);
    } catch (err) {
      setMembersError(err instanceof Error ? err.message : "Failed to remove the member.");
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWorkspaceName.trim()) return;
    setWorkspaceCreateError(null);
    setWorkspaceCreated(false);
    setIsCreatingWorkspace(true);
    try {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newWorkspaceName.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Create failed (${res.status})`);
      setNewWorkspaceName("");
      setWorkspaceCreated(true);
      await loadMyWorkspaces();
    } catch (err) {
      setWorkspaceCreateError(err instanceof Error ? err.message : "Failed to create the workspace.");
    } finally {
      setIsCreatingWorkspace(false);
    }
  };

  const handleTransferOwnership = async () => {
    if (!workspaceId || !transferTarget) return;
    setTransferError(null);
    try {
      const res = await fetch(`/api/workspaces/${workspaceId}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newOwnerId: transferTarget, confirm: true }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Transfer failed (${res.status})`);
      setTransferConfirmOpen(false);
      setTransferTarget("");
      await loadTeam(workspaceId);
    } catch (err) {
      setTransferError(err instanceof Error ? err.message : "Failed to transfer ownership.");
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!workspaceId) return;
    setDeleteError(null);
    setIsDeletingWorkspace(true);
    try {
      const res = await fetch(`/api/workspaces/${workspaceId}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Delete failed (${res.status})`);
      try {
        window.localStorage.removeItem("nxtsend:active_workspace_id");
      } catch {
        /* ignore */
      }
      setDeleteModalOpen(false);
      setWorkspaceDeleted(true);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete the workspace.");
    } finally {
      setIsDeletingWorkspace(false);
    }
  };

  const currentWorkspaceName =
    myWorkspaces.find((w) => w.id === workspaceId)?.name ?? "this workspace";

  return (
    <div className="space-y-7 pb-14 max-w-4xl">
      {isDemo && <DemoBanner feature="Workspace Settings" />}

      {/* Header */}
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-24 sm:text-28 font-bold tracking-tight text-white">
            Workspace Settings
          </h1>
          {isDemo && <span className="demo-badge">Demo Mode</span>}
        </div>
        <p className="mt-1 text-14 text-black-300">
          Manage your personal profile, credentials, notifications, and team permissions.
          Profile and notification changes are saved through your account
          settings{isDemo ? " (demo store in this browser)" : ""}.
        </p>
      </div>

      {settingsError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/20 px-5 py-3 text-13 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{settingsError}</span>
        </div>
      )}

      {/* Settings Tabs Navigation */}
      <div className="flex items-center gap-1 border-b border-black-700/80 pb-px overflow-x-auto scrollbar-hide">
        {[
          { key: "profile", label: "Profile", icon: User },
          { key: "password", label: "Password", icon: Lock },
          { key: "notifications", label: "Notifications", icon: Bell },
          { key: "safe", label: "Safe Sending", icon: ShieldCheck },
          { key: "team", label: "Team Members", icon: Users },
          { key: "danger", label: "Danger Zone", icon: AlertTriangle },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;

          return (
            <button
              key={tab.key}
              type="button"
              onClick={() =>
                setActiveTab(
                  tab.key as "profile" | "password" | "notifications" | "team" | "danger" | "safe"
                )
              }
              className={`flex items-center gap-2 rounded-t-xl px-4 py-2.5 text-13 font-medium transition-colors border-b-2 whitespace-nowrap ${
                isActive
                  ? tab.key === "danger"
                    ? "border-rose-500 text-rose-400 bg-rose-950/20"
                    : "border-purple-500 text-white bg-black-800/40"
                  : "border-transparent text-black-400 hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Profile */}
      {activeTab === "profile" && (
        <form onSubmit={handleSaveProfile} className="glass-card p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-tr from-purple-600 to-orange-500 text-white text-20 font-bold shadow-glow-purple">
              {(fullName || "U")
                .split(" ")
                .map((part) => part[0])
                .slice(0, 2)
                .join("")
                .toUpperCase()}
            </div>
            <div>
              <h3 className="text-16 font-semibold text-white">Profile Picture</h3>
              <p className="text-12 text-black-400 mt-0.5">Avatar initials derived from your full name</p>
            </div>
          </div>

          <div className="space-y-4 pt-2">
            <div>
              <label className="block text-13 font-medium text-black-200 mb-1.5">
                Full Name
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="input-field"
              />
            </div>

            <div>
              <label className="block text-13 font-medium text-black-200 mb-1.5">
                Email Address (Read-only)
              </label>
              <input
                type="email"
                disabled
                value={email}
                className="input-field opacity-60 cursor-not-allowed bg-black-900"
              />
            </div>

            <div>
              <label className="block text-13 font-medium text-black-200 mb-1.5">
                Bio / Title
              </label>
              <textarea
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="input-field resize-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-black-700">
            {profileSaved && (
              <span className="flex items-center gap-1.5 text-13 text-emerald-400 font-medium">
                <Check className="h-4 w-4" />
                <span>Profile saved successfully!</span>
              </span>
            )}
            {profileError && (
              <span className="flex items-center gap-1.5 text-13 text-rose-400 font-medium">
                <AlertTriangle className="h-4 w-4" />
                <span>{profileError}</span>
              </span>
            )}
            <div className="ml-auto">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="rounded-xl bg-purple-600 hover:bg-purple-500 px-6 py-2.5 text-14 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSavingProfile && <Loader2 className="h-4 w-4 animate-spin" />}
                Save Changes
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 2: Password & Security */}
      {activeTab === "password" && isDemo && (
        <div className="glass-card p-6 sm:p-8 space-y-6">
          <div>
            <h3 className="text-16 font-semibold text-white">Password & Security</h3>
            <p className="text-13 text-black-300 mt-0.5">
              Session and credential security for your account.
            </p>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4 text-13 text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              <strong className="text-white">Unavailable in Demo Mode.</strong>{" "}
              The demo persona has no real account or password, so there is
              nothing to change — and this page will not pretend otherwise.
              Once Supabase is connected, this tab updates your password
              through Supabase Auth, and password recovery runs through the{" "}
              <Link href="/forgot-password" className="text-purple-300 hover:underline font-medium">
                forgot-password flow
              </Link>
              .
            </span>
          </div>

          <div className="space-y-2 text-13">
            <p className="text-black-300">
              <span className="text-black-500">Signed in as:</span>{" "}
              {settingsData?.identity.email ?? email}
            </p>
            <p className="text-black-300">
              <span className="text-black-500">Mode:</span> Demo Mode (no
              session — the whole app runs on the labelled demo workspace)
            </p>
          </div>
        </div>
      )}

      {activeTab === "password" && !isDemo && (
        <form onSubmit={handleSavePassword} className="glass-card p-6 sm:p-8 space-y-6">
          <div>
            <h3 className="text-16 font-semibold text-white">Change Password</h3>
            <p className="text-13 text-black-300 mt-0.5">
              Updates your password through Supabase Auth for{" "}
              {settingsData?.identity.email ?? email}. Forgot it instead? Use
              the{" "}
              <Link href="/forgot-password" className="text-purple-400 hover:underline">
                password recovery flow
              </Link>
              .
            </p>
          </div>

          <div className="space-y-4">
            <p className="text-12 text-black-400">
              You are already signed in, so Supabase Auth does not ask for
              your current password here — sign out everywhere else from
              your active sessions if you suspect a compromise.
            </p>
            <div>
              <label className="block text-13 font-medium text-black-200 mb-1.5">
                New Password
              </label>
              <input
                type="password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="input-field"
              />
            </div>

            <div>
              <label className="block text-13 font-medium text-black-200 mb-1.5">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-type new password"
                className="input-field"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-black-700">
            {passwordSaved && (
              <span className="flex items-center gap-1.5 text-13 text-emerald-400 font-medium">
                <Check className="h-4 w-4" />
                <span>Password updated!</span>
              </span>
            )}
            {passwordError && (
              <span className="flex items-center gap-1.5 text-13 text-rose-400 font-medium">
                <AlertTriangle className="h-4 w-4" />
                <span>{passwordError}</span>
              </span>
            )}
            <div className="ml-auto">
              <button
                type="submit"
                disabled={isSavingPassword}
                className="rounded-xl bg-purple-600 hover:bg-purple-500 px-6 py-2.5 text-14 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSavingPassword && <Loader2 className="h-4 w-4 animate-spin" />}
                Update Password
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: Notifications */}
      {activeTab === "notifications" && (
        <div className="glass-card p-6 sm:p-8 space-y-6">
          <div>
            <h3 className="text-16 font-semibold text-white">
              Notification Preferences
            </h3>
            <p className="text-13 text-black-300 mt-0.5">
              Choose which alerts you want delivered to your email inbox.
            </p>
          </div>

          <div className="divide-y divide-black-700/60">
            <div className="py-4 flex items-center justify-between">
              <div>
                <p className="text-14 font-medium text-white">Prospect Replies</p>
                <p className="text-12 text-black-400">
                  Receive instant alerts whenever a prospect responds to an outreach touch.
                </p>
              </div>
              <input
                type="checkbox"
                checked={emailReplies}
                onChange={(e) => setEmailReplies(e.target.checked)}
                className="h-5 w-5 rounded border-black-600 bg-black-800 text-purple-600"
              />
            </div>

            <div className="py-4 flex items-center justify-between">
              <div>
                <p className="text-14 font-medium text-white">
                  LinkedIn Connection Accepted
                </p>
                <p className="text-12 text-black-400">
                  Notify me when a high-priority contact accepts my connection request.
                </p>
              </div>
              <input
                type="checkbox"
                checked={linkedinConnects}
                onChange={(e) => setLinkedinConnects(e.target.checked)}
                className="h-5 w-5 rounded border-black-600 bg-black-800 text-purple-600"
              />
            </div>

            <div className="py-4 flex items-center justify-between">
              <div>
                <p className="text-14 font-medium text-white">Daily Digest</p>
                <p className="text-12 text-black-400">
                  Summary email of newly scheduled sequence touches and reply metrics.
                </p>
              </div>
              <input
                type="checkbox"
                checked={dailyDigest}
                onChange={(e) => setDailyDigest(e.target.checked)}
                className="h-5 w-5 rounded border-black-600 bg-black-800 text-purple-600"
              />
            </div>

            <div className="py-4 flex items-center justify-between">
              <div>
                <p className="text-14 font-medium text-white">Bounce & Spam Alerts</p>
                <p className="text-12 text-black-400">
                  Immediate alert if domain bounce rate exceeds recommended safety margin.
                </p>
              </div>
              <input
                type="checkbox"
                checked={bounceAlerts}
                onChange={(e) => setBounceAlerts(e.target.checked)}
                className="h-5 w-5 rounded border-black-600 bg-black-800 text-purple-600"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-black-700">
            {prefsSaved && (
              <span className="flex items-center gap-1.5 text-13 text-emerald-400 font-medium">
                <Check className="h-4 w-4" />
                <span>Preferences saved!</span>
              </span>
            )}
            {prefsError && (
              <span className="flex items-center gap-1.5 text-13 text-rose-400 font-medium">
                <AlertTriangle className="h-4 w-4" />
                <span>{prefsError}</span>
              </span>
            )}
            <div className="ml-auto">
              <button
                type="button"
                onClick={handleSavePreferences}
                disabled={isSavingPrefs}
                className="rounded-xl bg-purple-600 hover:bg-purple-500 px-6 py-2.5 text-14 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSavingPrefs && <Loader2 className="h-4 w-4 animate-spin" />}
                Save Preferences
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB: Safe sending limits */}
      {activeTab === "safe" && (
        <div className="glass-card p-6 sm:p-8 space-y-6">
          <div>
            <h3 className="text-16 font-semibold text-white">
              Safe sending limits
            </h3>
            <p className="text-13 text-black-300 mt-0.5">
              Workspace limits the executor enforces on LinkedIn sending:
              connection requests stay inside the working-hours window and
              under the daily cap. Hours are UTC — there is no
              workspace-timezone setting. An end time at or before the
              start time means an empty window (nothing sends), never an
              overnight window.
              {isDemo ? " Saved in this browser's demo store." : ""}
            </p>
          </div>

          <div className="rounded-xl border border-black-700 bg-black-800/60 p-4 text-13 text-black-300 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-purple-400" />
            <span>
              {linkedinConnected ? (
                <>LinkedIn provider connected — these limits apply to sending now.</>
              ) : (
                <>No LinkedIn provider connected — limits apply automatically once a provider is connected.</>
              )}
            </span>
          </div>

          {safetyError && (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-950/20 px-5 py-3 text-13 text-rose-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{safetyError}</span>
            </div>
          )}

          {!safetyLoaded ? (
            <p className="text-13 text-black-400">Loading safe-sending limits…</p>
          ) : (
            <>
              <div className="divide-y divide-black-700/60">
                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-14 font-medium text-white">Daily connection cap</p>
                    <p className="text-12 text-black-400">
                      Max LinkedIn connection requests per workspace per day (1–100).
                      The sender account&apos;s own daily limit also applies — the
                      lower of the two binds.
                    </p>
                  </div>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={capDraft}
                    onChange={(e) => setCapDraft(Number(e.target.value))}
                    className="input-field w-24 text-center py-2 text-13"
                    aria-label="Daily connection cap"
                  />
                </div>

                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-14 font-medium text-white">Working hours</p>
                    <p className="text-12 text-black-400">
                      LinkedIn steps outside this window are deferred, not dropped —
                      they stay due for a later scan.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="time"
                      value={startDraft}
                      onChange={(e) => setStartDraft(e.target.value)}
                      className="input-field w-32 py-2 text-13"
                      aria-label="Working hours start"
                    />
                    <span className="text-12 text-black-400">to</span>
                    <input
                      type="time"
                      value={endDraft}
                      onChange={(e) => setEndDraft(e.target.value)}
                      className="input-field w-32 py-2 text-13"
                      aria-label="Working hours end"
                    />
                  </div>
                </div>

                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-14 font-medium text-white">Working-hours timezone</p>
                    <p className="text-12 text-black-400">
                      The working-hours window above is read in this timezone
                      — email steps use the same window. Defaults to UTC.
                    </p>
                  </div>
                  <select
                    value={timezoneDraft}
                    onChange={(e) => setTimezoneDraft(e.target.value)}
                    className="input-field w-56 py-2 text-13 shrink-0"
                    aria-label="Working-hours timezone"
                  >
                    {[
                      "UTC",
                      "America/New_York",
                      "America/Chicago",
                      "America/Denver",
                      "America/Los_Angeles",
                      "Europe/London",
                      "Europe/Paris",
                      "Europe/Berlin",
                      "Asia/Dubai",
                      "Asia/Kolkata",
                      "Asia/Dhaka",
                      "Asia/Singapore",
                      "Asia/Tokyo",
                      "Australia/Sydney",
                      "Pacific/Auckland",
                    ]
                      .concat(
                        timezoneDraft &&
                          ![
                            "UTC",
                            "America/New_York",
                            "America/Chicago",
                            "America/Denver",
                            "America/Los_Angeles",
                            "Europe/London",
                            "Europe/Paris",
                            "Europe/Berlin",
                            "Asia/Dubai",
                            "Asia/Kolkata",
                            "Asia/Dhaka",
                            "Asia/Singapore",
                            "Asia/Tokyo",
                            "Australia/Sydney",
                            "Pacific/Auckland",
                          ].includes(timezoneDraft)
                          ? [timezoneDraft]
                          : []
                      )
                      .map((tz) => (
                        <option key={tz} value={tz}>
                          {tz === "UTC" ? "UTC" : tz.replace("_", " ")}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="py-4">
                  <p className="text-14 font-medium text-white">Working days</p>
                  <p className="text-12 text-black-400">
                    LinkedIn steps on other days are deferred until a working day.
                  </p>
                  <div className="flex flex-wrap gap-2 mt-3">
                    {[
                      { day: 1, label: "Mon" },
                      { day: 2, label: "Tue" },
                      { day: 3, label: "Wed" },
                      { day: 4, label: "Thu" },
                      { day: 5, label: "Fri" },
                      { day: 6, label: "Sat" },
                      { day: 7, label: "Sun" },
                    ].map(({ day, label }) => (
                      <label
                        key={day}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-12 font-medium cursor-pointer transition-colors ${
                          daysDraft.includes(day)
                            ? "bg-purple-600 text-white border-purple-500"
                            : "bg-black-800 text-black-300 border-black-600 hover:bg-black-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={daysDraft.includes(day)}
                          onChange={() => toggleSafetyDay(day)}
                          className="sr-only"
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="py-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-14 font-medium text-white">Ramp-up enabled</p>
                    <p className="text-12 text-black-400">
                      When on, accounts on a warm-up program ramp up within
                      their phase caps. When off, warm-up gating is skipped
                      (the cap and working-hours limits above still apply).
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={rampUpDraft}
                    onChange={(e) => setRampUpDraft(e.target.checked)}
                    className="h-5 w-5 shrink-0 rounded border-black-600 bg-black-800 text-purple-600"
                    aria-label="Ramp-up enabled"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-black-700">
                {safetySaved && (
                  <span className="flex items-center gap-1.5 text-13 text-emerald-400 font-medium">
                    <Check className="h-4 w-4" />
                    <span>Safe-sending limits saved!</span>
                  </span>
                )}
                {safetySaveError && (
                  <span className="flex items-center gap-1.5 text-13 text-rose-400 font-medium">
                    <AlertTriangle className="h-4 w-4" />
                    <span>{safetySaveError}</span>
                  </span>
                )}
                <div className="ml-auto">
                  <button
                    type="button"
                    onClick={handleSaveSafety}
                    disabled={isSavingSafety || !workspaceId}
                    className="rounded-xl bg-purple-600 hover:bg-purple-500 px-6 py-2.5 text-14 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {isSavingSafety && <Loader2 className="h-4 w-4 animate-spin" />}
                    Save Limits
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 4: Team */}
      {activeTab === "team" && (
        <div className="space-y-6">
          {/* Workspaces (RBAC-05): create + switch list */}
          <div className="glass-card p-6 sm:p-8 space-y-4">
            <div>
              <h3 className="text-16 font-semibold text-white">Your Workspaces</h3>
              <p className="text-13 text-black-300 mt-0.5">
                Create a workspace, or switch between the ones you belong to
                from the sidebar. The first workspace you joined is the
                default.
              </p>
            </div>
            {isDemo ? (
              <p className="text-13 text-black-400">
                Demo mode: workspaces are not stored anywhere. Connect
                Supabase to create and switch real workspaces.
              </p>
            ) : (
              <>
                <div className="divide-y divide-black-700/60">
                  {myWorkspaces.map((w) => (
                    <div key={w.id} className="py-2.5 flex items-center justify-between gap-4">
                      <div>
                        <p className="text-14 font-semibold text-white">{w.name}</p>
                        <p className="text-12 text-black-400">
                          {w.plan} · your role: {w.role}
                          {w.id === workspaceId ? " · current" : ""}
                        </p>
                      </div>
                      {w.id !== workspaceId && (
                        <button
                          type="button"
                          onClick={() => {
                            try {
                              window.localStorage.setItem("nxtsend:active_workspace_id", w.id);
                            } catch {
                              /* ignore */
                            }
                            window.location.reload();
                          }}
                          className="rounded-lg bg-black-800 hover:bg-black-700 px-3 py-1.5 text-12 font-medium text-white"
                        >
                          Switch
                        </button>
                      )}
                    </div>
                  ))}
                  {myWorkspaces.length === 0 && (
                    <p className="py-2 text-13 text-black-400">No workspaces yet.</p>
                  )}
                </div>
                <form onSubmit={handleCreateWorkspace} className="flex gap-2">
                  <input
                    type="text"
                    value={newWorkspaceName}
                    onChange={(e) => setNewWorkspaceName(e.target.value)}
                    placeholder="New workspace name"
                    maxLength={80}
                    className="input-field py-2 text-13 flex-1"
                    aria-label="New workspace name"
                  />
                  <button
                    type="submit"
                    disabled={isCreatingWorkspace || !newWorkspaceName.trim()}
                    className="rounded-xl bg-purple-600 hover:bg-purple-500 px-4 py-2 text-13 font-semibold text-white disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {isCreatingWorkspace && <Loader2 className="h-4 w-4 animate-spin" />}
                    Create Workspace
                  </button>
                </form>
                {workspaceCreated && (
                  <p className="text-13 text-emerald-400 font-medium flex items-center gap-1.5">
                    <Check className="h-4 w-4" /> Workspace created.
                  </p>
                )}
                {workspaceCreateError && (
                  <p className="text-13 text-rose-400">{workspaceCreateError}</p>
                )}
              </>
            )}
          </div>

          <div className="glass-card p-6 sm:p-8 space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-16 font-semibold text-white">
                  Workspace Members
                </h3>
                <p className="text-13 text-black-300 mt-0.5">
                  Invite teammates to collaborate on sequences and leads.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setInviteModalOpen(true)}
                disabled={isDemo || !workspaceId || (myRole !== "owner" && myRole !== "admin")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 px-4 py-2 text-13 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                <span>Invite Teammate</span>
              </button>
            </div>

            {isDemo ? (
              <p className="text-13 text-black-400">
                Demo mode: team management needs a live Supabase connection.
                No members are stored or shown here.
              </p>
            ) : membersLoading ? (
              <p className="text-13 text-black-400">Loading members…</p>
            ) : (
              <>
                {membersError && (
                  <p className="text-13 text-rose-400">{membersError}</p>
                )}
                <div className="divide-y divide-black-700/60 pt-2">
                  {members.map((m) => (
                    <div
                      key={m.id}
                      className="py-3.5 flex items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-purple-600/20 text-purple-300 text-12 font-bold border border-purple-500/30">
                          {m.avatar}
                        </div>
                        <div>
                          <p className="text-14 font-semibold text-white">{m.name}</p>
                          <p className="text-12 text-black-400">{m.email}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        {myRole === "owner" && m.role !== "owner" ? (
                          <select
                            value={m.role}
                            onChange={(e) => void handleRoleChange(m.id, e.target.value as "admin" | "member")}
                            className="rounded-lg border border-black-700 bg-black-800 px-2 py-1 text-12 font-semibold text-white focus:outline-none focus:border-purple-500 cursor-pointer"
                            aria-label={`Role for ${m.email}`}
                          >
                            <option value="member">MEMBER</option>
                            <option value="admin">ADMIN</option>
                          </select>
                        ) : (
                          <Badge variant={m.role === "owner" ? "purple" : "blue"}>
                            {m.role.toUpperCase()}
                          </Badge>
                        )}

                        {myRole === "owner" && m.role !== "owner" && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveMember(m.id)}
                            className="h-8 w-8 flex items-center justify-center rounded-lg text-rose-400 hover:bg-rose-950/30"
                            title="Remove member"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {members.length === 0 && (
                    <p className="py-3 text-13 text-black-400">No members yet.</p>
                  )}
                </div>

                {pendingInvites.length > 0 && (
                  <div className="pt-2">
                    <h4 className="text-13 font-semibold text-white mb-2">Pending invites</h4>
                    <div className="divide-y divide-black-700/60">
                      {pendingInvites.map((inv) => (
                        <div key={inv.id} className="py-2.5 flex items-center justify-between gap-4">
                          <div>
                            <p className="text-13 font-medium text-white">{inv.email}</p>
                            <p className="text-12 text-black-400">
                              {inv.role} · expires {new Date(inv.expires_at).toLocaleDateString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRevokeInvite(inv.id)}
                            disabled={myRole !== "owner" && myRole !== "admin"}
                            className="rounded-lg bg-black-800 hover:bg-black-700 px-3 py-1.5 text-12 font-medium text-rose-300 disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {inviteLink && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4 space-y-2">
                    <p className="text-13 text-emerald-200 font-medium">
                      Invite created. There is no invite-mail sender yet, so
                      share this link with your teammate:
                    </p>
                    <p className="text-12 text-white break-all">{inviteLink}</p>
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(inviteLink)}
                      className="rounded-lg bg-black-800 hover:bg-black-700 px-3 py-1.5 text-12 font-medium text-white"
                    >
                      Copy invite link
                    </button>
                  </div>
                )}

                {/* Ownership transfer (RBAC-06) — owner only */}
                {myRole === "owner" && members.some((m) => m.role !== "owner") && (
                  <div className="pt-4 border-t border-black-700 space-y-3">
                    <div>
                      <h4 className="text-14 font-semibold text-white">Transfer ownership</h4>
                      <p className="text-12 text-black-400 mt-0.5">
                        The new owner must already be a member. You become an
                        admin. This cannot be undone except by the new owner
                        transferring it back.
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <select
                        value={transferTarget}
                        onChange={(e) => setTransferTarget(e.target.value)}
                        className="flex-1 rounded-xl border border-black-600 bg-black-800 px-4 py-2.5 text-13 text-white focus:outline-none focus:border-purple-500"
                        aria-label="New owner"
                      >
                        <option value="">Choose a member…</option>
                        {members
                          .filter((m) => m.role !== "owner")
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.email})
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!transferTarget}
                        onClick={() => setTransferConfirmOpen(true)}
                        className="rounded-xl bg-black-800 hover:bg-black-700 border border-black-600 px-4 py-2 text-13 font-medium text-white disabled:opacity-50"
                      >
                        Transfer…
                      </button>
                    </div>
                    {transferError && (
                      <p className="text-13 text-rose-400">{transferError}</p>
                    )}
                  </div>
                )}
              </>
            )}

            {/* INVITE MODAL */}
            <Modal
              isOpen={inviteModalOpen}
              onClose={() => setInviteModalOpen(false)}
              title="Invite Teammate"
            >
              <form onSubmit={handleInviteSubmit} className="space-y-4">
                <div>
                  <label className="block text-12 text-black-300 mb-1">
                    Teammate Work Email
                  </label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="colleague@company.com"
                    className="input-field py-2 text-13"
                  />
                </div>

                <div>
                  <label className="block text-12 text-black-300 mb-1">Role</label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as "admin" | "member")}
                    className="w-full rounded-xl border border-black-600 bg-black-800 px-4 py-2.5 text-13 text-white focus:outline-none focus:border-purple-500"
                  >
                    <option value="member">Member (Can create & manage sequences)</option>
                    <option value="admin">Admin (Can manage billing & integrations)</option>
                  </select>
                </div>

                {inviteError && (
                  <p className="text-13 text-rose-400">{inviteError}</p>
                )}

                <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
                  <button
                    type="button"
                    onClick={() => setInviteModalOpen(false)}
                    className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isInviting}
                    className="rounded-xl bg-purple-600 hover:bg-purple-500 px-5 py-2 text-13 font-semibold text-white shadow-glow-purple disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {isInviting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Send Invitation
                  </button>
                </div>
              </form>
            </Modal>

            {/* TRANSFER CONFIRM MODAL */}
            <Modal
              isOpen={transferConfirmOpen}
              onClose={() => setTransferConfirmOpen(false)}
              title="Transfer Workspace Ownership"
            >
              <div className="space-y-4">
                <p className="text-13 text-black-300 leading-relaxed">
                  Transfer ownership of {currentWorkspaceName} to{" "}
                  <strong className="text-white">
                    {members.find((m) => m.id === transferTarget)?.name} (
                    {members.find((m) => m.id === transferTarget)?.email})
                  </strong>
                  ? You will become an admin and will no longer be able to
                  delete the workspace or transfer it again.
                </p>
                {transferError && (
                  <p className="text-13 text-rose-400">{transferError}</p>
                )}
                <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
                  <button
                    type="button"
                    onClick={() => setTransferConfirmOpen(false)}
                    className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTransferOwnership()}
                    className="rounded-xl bg-rose-600 hover:bg-rose-500 px-5 py-2 text-13 font-semibold text-white"
                  >
                    Transfer Ownership
                  </button>
                </div>
              </div>
            </Modal>
          </div>
        </div>
      )}

      {/* TAB 5: Danger Zone */}
      {activeTab === "danger" && (
        <div className="glass-card p-6 sm:p-8 space-y-6 border border-rose-500/30">
          <div>
            <h3 className="text-18 font-bold text-rose-400">Danger Zone</h3>
            <p className="text-13 text-black-300 mt-1">
              Irreversible actions that affect your entire workspace and team.
            </p>
          </div>

          {workspaceDeleted ? (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5 text-13 text-emerald-200">
              Workspace deleted. Your other workspaces (if any) are
              unaffected. Use the sidebar workspace switcher to continue.
            </div>
          ) : myRole !== "owner" ? (
            <div className="rounded-2xl border border-black-600 bg-black-800/60 p-5 text-13 text-black-300">
              Only the workspace owner can delete this workspace.
            </div>
          ) : (
            <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <p className="font-semibold text-white text-14">
                  Delete this workspace
                </p>
                <p className="text-12 text-rose-300/80 mt-0.5">
                  Permanently delete all campaigns, lead contact data, and active sequences.
                  {isDemo
                    ? " Demo mode: nothing is stored, so there is nothing to delete."
                    : " Any live Stripe subscription is cancelled; the Stripe customer and billing history are kept."}
                </p>
              </div>

              <button
                type="button"
                disabled={isDemo}
                onClick={() => setDeleteModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2.5 text-13 font-semibold text-white transition-colors self-start sm:self-auto shrink-0 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                <span>Delete Workspace</span>
              </button>
            </div>
          )}

          {/* DELETE CONFIRMATION MODAL */}
          <Modal
            isOpen={deleteModalOpen}
            onClose={() => setDeleteModalOpen(false)}
            title="Confirm Workspace Deletion"
          >
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-rose-500/30 bg-rose-950/30 p-4 text-rose-200">
                <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400 mt-0.5" />
                <div className="text-13 space-y-1">
                  <p className="font-semibold text-white">
                    Are you absolutely sure?
                  </p>
                  <p className="leading-relaxed">
                    This action cannot be undone. All campaigns, leads,
                    messages and sequences in {currentWorkspaceName} will be
                    permanently deleted. Billing history and the audit trail
                    are retained.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-12 text-black-300 mb-1">
                  Type the workspace name ({currentWorkspaceName}) to confirm
                </label>
                <input
                  type="text"
                  value={deleteConfirmName}
                  onChange={(e) => setDeleteConfirmName(e.target.value)}
                  placeholder={currentWorkspaceName}
                  className="input-field py-2 text-13"
                />
              </div>

              {deleteError && (
                <p className="text-13 text-rose-400">{deleteError}</p>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-black-700">
                <button
                  type="button"
                  onClick={() => setDeleteModalOpen(false)}
                  className="rounded-xl bg-black-800 hover:bg-black-700 px-4 py-2 text-13 font-medium text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    isDeletingWorkspace ||
                    deleteConfirmName.trim() !== currentWorkspaceName
                  }
                  onClick={() => void handleDeleteWorkspace()}
                  className="rounded-xl bg-rose-600 hover:bg-rose-500 px-5 py-2 text-13 font-semibold text-white disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isDeletingWorkspace && <Loader2 className="h-4 w-4 animate-spin" />}
                  Permanently Delete
                </button>
              </div>
            </div>
          </Modal>
        </div>
      )}
    </div>
  );
}
