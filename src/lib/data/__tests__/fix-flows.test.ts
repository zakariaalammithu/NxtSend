/**
 * Fix-Flows wave — tests for WF-04/05/06/07/08/10/11/12/14/16/17/18/21
 * and the CSV chunking (PERF-03). Each test pins the behaviour the
 * repair claims; nothing here stubs the unit under test.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { createMemoryStorage, setDemoStorage } from "@/lib/data/demo-store";
import { DEMO_WORKSPACE_ID } from "@/lib/data/workspace";
import {
  createCampaignsRepository,
  validateCampaignLaunch,
  getCampaignScheduledStartAt,
  isCampaignScheduledInFuture,
  resolveWorkspaceTimezone,
  isWithinWorkingWindowInTimezone,
  dayStartInTimezone,
  type CampaignStepDraft,
} from "../campaigns";
import { createLeadsRepository, sortLeads } from "../leads";
import { createInboxRepository } from "../inbox";
import {
  aggregateCampaignStats,
  computeCampaignStats,
  type CampaignStatsSource,
} from "../campaign-stats";
import { chunkArray, importLeadsChunked, type NewLeadInput } from "../csv";
import {
  countRunnableSteps,
  countBranchSteps,
} from "@/components/dashboard/sequence/SequenceBuilder";
import { moveStepAt } from "@/components/dashboard/sequence/SequenceCanvas";
import {
  longestRenderedLength,
  renderedLengthIssues,
} from "@/components/dashboard/sequence/StepEditorDrawer";
import { SupabaseExecutorStore } from "@/lib/executor/supabase-store";
import type { SequenceStepDraft } from "@/lib/sequence";
import type { EnrollmentRecord } from "../campaigns";
import type { HistoryMessage } from "../message-history";
import type { StepExecutionRecord } from "@/lib/executor/types";
import type { Lead } from "@/types";

beforeEach(() => {
  setDemoStorage(createMemoryStorage());
});

function draftStep(
  partial: Partial<CampaignStepDraft>
): CampaignStepDraft {
  return { step_type: "email", delay_hours: 0, content: "Hi", ...partial };
}

function seqStep(partial: Partial<SequenceStepDraft>): SequenceStepDraft {
  return {
    id: `s_${Math.random().toString(36).slice(2, 8)}`,
    step_type: "email",
    delay_hours: 0,
    subject: "",
    content: "Hi",
    config: {},
    ...partial,
  };
}

// ── WF-04: step-replace failure survival ────────────────────────────────────

describe("WF-04 replaceCampaignSteps (demo)", () => {
  it("a failed replace leaves the previous steps untouched and archives nothing", async () => {
    const repo = createCampaignsRepository("demo");
    const campaign = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "WF-04 campaign",
      type: "email",
      steps: [draftStep({ content: "one" }), draftStep({ content: "two" })],
    });
    const replaced = await repo.replaceCampaignSteps(campaign.id, [
      draftStep({ content: "replacement" }),
    ]);
    expect(replaced).toHaveLength(1);
    // Version 1 is the empty set archived by createCampaign itself;
    // version 2 is the original two steps.
    expect(await repo.listStepVersions(campaign.id)).toHaveLength(2);

    await expect(
      repo.replaceCampaignSteps(campaign.id, [
        // Unknown step_type: the whole replace must abort.
        draftStep({ step_type: "bogus" as never, content: "bad" }),
      ])
    ).rejects.toThrow();

    const surviving = await repo.getCampaignSteps(campaign.id);
    expect(surviving).toHaveLength(1);
    expect(surviving[0].content).toBe("replacement");
    // The failed attempt archived nothing.
    expect(await repo.listStepVersions(campaign.id)).toHaveLength(2);
  });

  it("restoreStepVersion brings back the archived set", async () => {
    const repo = createCampaignsRepository("demo");
    const campaign = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "WF-04 restore",
      type: "email",
      steps: [draftStep({ content: "original" })],
    });
    await repo.replaceCampaignSteps(campaign.id, [
      draftStep({ content: "newer" }),
    ]);
    const versions = await repo.listStepVersions(campaign.id);
    // Newest first: v2 archives the original steps, v1 the empty set.
    expect(versions).toHaveLength(2);
    expect(versions[0].version).toBe(2);
    const restored = await repo.restoreStepVersion(campaign.id, versions[0].version);
    expect(restored).toHaveLength(1);
    expect(restored[0].content).toBe("original");
  });
});

// ── WF-05: launch validation ────────────────────────────────────────────────

describe("WF-05 validateCampaignLaunch", () => {
  const base = {
    name: "Launch me",
    steps: [{ step_type: "email" as const, content: "Hello" }],
    email_account_id: "acct_1",
    enrolledLeadCount: 3,
    existingNames: ["Other campaign"],
  };

  it("passes a complete campaign", () => {
    expect(validateCampaignLaunch(base)).toEqual([]);
  });

  it("flags an empty name, no steps, and zero enrolled leads", () => {
    expect(
      validateCampaignLaunch({ ...base, name: "   ", steps: [], enrolledLeadCount: 0 })
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/name/i),
        expect.stringMatching(/at least one step/i),
        expect.stringMatching(/no leads/i),
      ])
    );
  });

  it("flags an email sequence with no email account and empty step content", () => {
    const errors = validateCampaignLaunch({
      ...base,
      email_account_id: null,
      steps: [{ step_type: "email", content: "   ", subject: "" }],
    });
    expect(errors.some((e) => /email account/i.test(e))).toBe(true);
    expect(errors.some((e) => /no message content/i.test(e))).toBe(true);
  });

  it("flags a duplicate name case-insensitively", () => {
    const errors = validateCampaignLaunch({
      ...base,
      name: "other CAMPAIGN",
    });
    expect(errors.some((e) => /already exists|duplicate/i.test(e))).toBe(true);
  });
});

// ── WF-06: branch steps are stored, never run ───────────────────────────────

describe("WF-06 branch step counts", () => {
  it("counts only root steps as runnable; branch steps are separate", () => {
    const steps: SequenceStepDraft[] = [
      seqStep({ step_type: "email", content: "first" }),
      seqStep({
        step_type: "condition",
        config: {
          branches: {
            yes: [seqStep({ step_type: "email", content: "yes-branch" })],
            no: [seqStep({ step_type: "linkedin_message", content: "no-branch" })],
          },
        },
      }),
      seqStep({ step_type: "wait", content: "" }),
    ];
    expect(countRunnableSteps(steps)).toBe(3);
    expect(countBranchSteps(steps)).toBe(2);
  });
});

// ── WF-07: rendered-length validation ───────────────────────────────────────

describe("WF-07 rendered length", () => {
  const longName = "Alexandrina Montgomery-Wetherell"; // 32 chars
  // TemplateVariables uses camelCase keys — firstName, not first_name.
  const vars = [{ firstName: longName }];

  it("measures the rendered template, not the raw template", () => {
    const template = "Hi {{first_name}},";
    // Raw template is 18 chars; rendered with the long name it is 38.
    expect(template.length).toBe(18);
    expect(longestRenderedLength(template, vars)).toBe(
      "Hi ".length + longName.length + ",".length
    );
  });

  it("blocks a connection note that renders past 250 chars", () => {
    const content = "Hi {{first_name}}, " + "x".repeat(230);
    const issues = renderedLengthIssues("connection_request", content, "", vars);
    expect(issues).toHaveLength(1);
    expect(issues[0].blocking).toBe(true);
    expect(issues[0].limit).toBe(250);
  });

  it("warns (does not block) on a LinkedIn message past 8000 and an email subject past 78", () => {
    const msg = renderedLengthIssues(
      "linkedin_message",
      "y".repeat(8001),
      "",
      []
    );
    expect(msg).toHaveLength(1);
    expect(msg[0].blocking).toBe(false);
    expect(msg[0].limit).toBe(8000);

    const subj = renderedLengthIssues(
      "email",
      "body",
      "s".repeat(79),
      []
    );
    expect(subj).toHaveLength(1);
    expect(subj[0].blocking).toBe(false);
    expect(subj[0].field).toBe("subject");
  });
});

// ── WF-08: analytics counting ──────────────────────────────────────────────

function statsLead(partial: Partial<Lead>): Lead {
  return {
    id: "lead_1",
    workspace_id: "ws_1",
    first_name: "Pat",
    last_name: "Doe",
    email: "pat@example.com",
    status: "new",
    tags: [],
    custom_fields: {},
    created_at: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

function statsEnrollment(partial: Partial<EnrollmentRecord>): EnrollmentRecord {
  return {
    id: "enr_1",
    campaign_id: "cmp_1",
    lead_id: "lead_1",
    status: "pending",
    current_step: 0,
    enrolled_at: "2026-01-01T00:00:00.000Z",
    last_step_at: null,
    ...partial,
  };
}

function statsMessage(partial: Partial<HistoryMessage>): HistoryMessage {
  return {
    id: "msg_1",
    workspace_id: "ws_1",
    lead_id: "lead_1",
    campaign_id: "cmp_1",
    channel: "email",
    direction: "outbound",
    content: "hello",
    status: "sent",
    is_demo: false,
    provider_message_id: null,
    sent_at: "2026-01-02T00:00:00.000Z",
    conversation_subject: null,
    contact_name: "Pat",
    contact_email: "pat@example.com",
    company: null,
    verification: "recorded",
    ...partial,
  } as HistoryMessage;
}

function statsExecution(
  partial: Partial<StepExecutionRecord>
): StepExecutionRecord {
  return {
    id: "exec_1",
    workspace_id: "ws_1",
    campaign_id: "cmp_1",
    enrollment_id: "enr_1",
    lead_id: "lead_1",
    step_order: 1,
    step_type: "connection_request",
    channel: "linkedin",
    status: "skipped",
    detail: "",
    account_id: null,
    message_id: null,
    provider: null,
    provider_message_id: null,
    idempotency_key: "k",
    simulated: false,
    created_at: "2026-01-02T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...partial,
  };
}

function statsSource(partial: Partial<CampaignStatsSource>): CampaignStatsSource {
  return { enrollments: [], messages: [], executions: [], emailEvents: null, ...partial };
}

describe("WF-08 analytics counting", () => {
  it("counts a lead enrolled in two campaigns once in the aggregate", () => {
    const a = computeCampaignStats(
      "cmp_1",
      statsSource({ enrollments: [statsEnrollment({ id: "e1" })] })
    );
    const b = computeCampaignStats(
      "cmp_2",
      statsSource({
        enrollments: [statsEnrollment({ id: "e2", campaign_id: "cmp_2" })],
      })
    );
    expect(a.prospects).toBe(1);
    expect(b.prospects).toBe(1);
    expect(aggregateCampaignStats([a, b]).prospects).toBe(1);
  });

  it("excludes LinkedIn replies from the reply rate until LinkedIn sends exist", () => {
    const stats = computeCampaignStats(
      "cmp_1",
      statsSource({
        messages: [
          statsMessage({
            id: "m1",
            status: "delivered",
            verification: "provider",
            provider_message_id: "pm_1",
          }),
          statsMessage({ id: "m2", direction: "inbound", status: "replied" }),
          statsMessage({
            id: "m3",
            channel: "linkedin",
            direction: "inbound",
            status: "replied",
          }),
          statsMessage({
            id: "m4",
            status: "simulated",
            verification: "simulated",
            is_demo: true,
          }),
        ],
      })
    );
    // repliesTotal still counts every inbound reply; the RATE counts
    // only the email reply, over provider-confirmed sends only.
    expect(stats.repliesTotal).toBe(2);
    expect(stats.replyRate.replies).toBe(1);
    expect(stats.replyRate.sentProviderConfirmed).toBe(1);
    expect(stats.replyRate.sentSimulated).toBe(1);
    expect(stats.replyRate.linkedinRepliesExcluded).toBe(true);
  });

  it("counts LinkedIn replies in the rate once a LinkedIn step was sent", () => {
    const stats = computeCampaignStats(
      "cmp_1",
      statsSource({
        messages: [
          statsMessage({
            id: "m1",
            status: "delivered",
            verification: "provider",
            provider_message_id: "pm_1",
          }),
          statsMessage({
            id: "m3",
            channel: "linkedin",
            direction: "inbound",
            status: "replied",
          }),
        ],
        executions: [
          statsExecution({ id: "x1", status: "sent", step_type: "connection_request" }),
        ],
      })
    );
    expect(stats.replyRate.replies).toBe(1);
    expect(stats.replyRate.linkedinRepliesExcluded).toBe(false);
  });
});

// ── WF-10: batched tag operations ───────────────────────────────────────────

describe("WF-10 tag operations return applied/failed counts", () => {
  it("applyTag reports only the leads actually changed", async () => {
    const repo = createLeadsRepository("demo");
    const leads = await repo.listLeads(DEMO_WORKSPACE_ID);
    const [a, b, c] = leads;
    await repo.applyTag(DEMO_WORKSPACE_ID, [a.id], "Tagged");
    const result = await repo.applyTag(
      DEMO_WORKSPACE_ID,
      [a.id, b.id, c.id],
      "Tagged"
    );
    expect(result).toEqual({ applied: 2, failed: 0 });
    const renamed = await repo.renameTag(DEMO_WORKSPACE_ID, "Tagged", "Renamed");
    expect(renamed.failed).toBe(0);
    expect(renamed.applied).toBe(3);
  });
});

// ── WF-11 / WF-12: thread pagination + draft persistence ───────────────────

describe("WF-11/WF-12 inbox (demo)", () => {
  it("getThread paginates and reports the true total", async () => {
    const repo = createInboxRepository("demo");
    const { conversations } = await repo.listConversations(DEMO_WORKSPACE_ID, {});
    expect(conversations.length).toBeGreaterThan(0);
    const full = await repo.getThread(DEMO_WORKSPACE_ID, conversations[0].id);
    expect(full).not.toBeNull();
    const page = await repo.getThread(DEMO_WORKSPACE_ID, conversations[0].id, {
      limit: 1,
      offset: 0,
    });
    expect(page!.total).toBe(full!.total);
    expect(page!.messages.length).toBe(Math.min(1, full!.total));
    if (full!.total > 1) {
      const second = await repo.getThread(DEMO_WORKSPACE_ID, conversations[0].id, {
        limit: 1,
        offset: 1,
      });
      expect(second!.messages[0].id).not.toBe(page!.messages[0].id);
    }
  });

  it("drafts persist per conversation and an empty draft deletes", async () => {
    const repo = createInboxRepository("demo");
    const { conversations } = await repo.listConversations(DEMO_WORKSPACE_ID, {});
    const id = conversations[0].id;
    const userId = "usr_test_001";
    expect(await repo.getDraft(DEMO_WORKSPACE_ID, id, userId)).toBeNull();
    await repo.saveDraft(DEMO_WORKSPACE_ID, id, userId, "hello draft");
    expect(await repo.getDraft(DEMO_WORKSPACE_ID, id, userId)).toBe("hello draft");
    await repo.saveDraft(DEMO_WORKSPACE_ID, id, userId, "   ");
    expect(await repo.getDraft(DEMO_WORKSPACE_ID, id, userId)).toBeNull();
    await repo.saveDraft(DEMO_WORKSPACE_ID, id, userId, "again");
    await repo.deleteDraft(DEMO_WORKSPACE_ID, id, userId);
    expect(await repo.getDraft(DEMO_WORKSPACE_ID, id, userId)).toBeNull();
  });
});

// ── WF-16: workspace timezone ───────────────────────────────────────────────

describe("WF-16 timezone helpers", () => {
  it("resolves valid zones and falls back to UTC for garbage", () => {
    expect(resolveWorkspaceTimezone("Asia/Dhaka")).toBe("Asia/Dhaka");
    expect(resolveWorkspaceTimezone("Not/AZone")).toBe("UTC");
    expect(resolveWorkspaceTimezone(null)).toBe("UTC");
    expect(resolveWorkspaceTimezone("")).toBe("UTC");
  });

  it("applies the 09:00–18:00 window in the workspace zone, not UTC", () => {
    // 2026-12-03 is a Thursday. 03:00 UTC == 09:00 in Dhaka (UTC+6).
    const nineDhaka = new Date("2026-12-03T03:00:00.000Z");
    expect(
      isWithinWorkingWindowInTimezone(nineDhaka, "09:00", "18:00", [1, 2, 3, 4, 5], "Asia/Dhaka")
    ).toBe(true);
    // 02:00 UTC == 08:00 Dhaka: before the window in Dhaka, but
    // inside it in UTC — the zone must win.
    const eightDhaka = new Date("2026-12-03T02:00:00.000Z");
    expect(
      isWithinWorkingWindowInTimezone(eightDhaka, "09:00", "18:00", [1, 2, 3, 4, 5], "Asia/Dhaka")
    ).toBe(false);
    // Saturday in Dhaka is outside Mon–Fri.
    const saturday = new Date("2026-12-05T03:00:00.000Z");
    expect(
      isWithinWorkingWindowInTimezone(saturday, "09:00", "18:00", [1, 2, 3, 4, 5], "Asia/Dhaka")
    ).toBe(false);
  });

  it("dayStartInTimezone is local midnight expressed in UTC", () => {
    const start = dayStartInTimezone(new Date("2026-12-03T10:00:00.000Z"), "Asia/Dhaka");
    expect(start.toISOString()).toBe("2026-12-02T18:00:00.000Z");
  });
});

// ── WF-17: per-campaign scheduling ──────────────────────────────────────────

describe("WF-17 scheduled_start_at", () => {
  it("a future start is scheduled; a past start is not", async () => {
    const repo = createCampaignsRepository("demo");
    const future = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "Future campaign",
      type: "email",
      steps: [draftStep({})],
      scheduled_start_at: "2999-01-01T00:00:00.000Z",
    });
    expect(getCampaignScheduledStartAt(future)).toBe("2999-01-01T00:00:00.000Z");
    expect(isCampaignScheduledInFuture(future, new Date("2026-12-03T00:00:00.000Z"))).toBe(true);

    const past = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "Past campaign",
      type: "email",
      steps: [draftStep({})],
      scheduled_start_at: "2020-01-01T00:00:00.000Z",
    });
    expect(isCampaignScheduledInFuture(past, new Date("2026-12-03T00:00:00.000Z"))).toBe(false);

    const unscheduled = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "No schedule",
      type: "email",
      steps: [draftStep({})],
    });
    expect(getCampaignScheduledStartAt(unscheduled)).toBeNull();
    expect(isCampaignScheduledInFuture(unscheduled)).toBe(false);
  });
});

// ── WF-18: sorting + edit drawer (repo layer) ───────────────────────────────

describe("WF-18 leads sorting and updateLead", () => {
  it("sortLeads orders by company and puts missing values last", () => {
    const leads = [
      statsLead({ id: "l1", company: "Zulu", first_name: "Zed" }),
      statsLead({ id: "l2", company: "", first_name: "Amy" }),
      statsLead({ id: "l3", company: "Alpha", first_name: "Bob" }),
    ];
    const sorted = sortLeads(leads, "company", "asc");
    expect(sorted.map((l) => l.id)).toEqual(["l3", "l1", "l2"]);
    expect(sortLeads(leads, "company", "desc").map((l) => l.id)).toEqual([
      "l1",
      "l3",
      "l2",
    ]);
  });

  it("updateLead persists the edit", async () => {
    const repo = createLeadsRepository("demo");
    const leads = await repo.listLeads(DEMO_WORKSPACE_ID);
    const updated = await repo.updateLead(leads[0].id, {
      company: "Renamed Co",
      job_title: "CTO",
    });
    expect(updated.company).toBe("Renamed Co");
    expect(updated.job_title).toBe("CTO");
    const reloaded = await repo.listLeads(DEMO_WORKSPACE_ID);
    expect(reloaded.find((l) => l.id === leads[0].id)!.company).toBe("Renamed Co");
  });
});

// ── PERF-03: CSV chunking ───────────────────────────────────────────────────

describe("CSV chunked import", () => {
  it("chunkArray splits into bounded batches", () => {
    const chunks = chunkArray(Array.from({ length: 550 }, (_, i) => i), 250);
    expect(chunks.map((c) => c.length)).toEqual([250, 250, 50]);
    expect(chunkArray([1, 2, 3], 0)).toEqual([[1], [2], [3]]);
    expect(chunkArray([1, 2, 3], 9999).map((c) => c.length)).toEqual([3]);
  });

  it("importLeadsChunked continues past a failed batch and reports it", async () => {
    const made: string[] = [];
    const importFn = async (chunk: NewLeadInput[]) => {
      if (chunk[0].email === "bad@x.com") throw new Error("batch exploded");
      const out = chunk.map((l) => l.email!);
      made.push(...out);
      return out;
    };
    const leads: NewLeadInput[] = [
      { first_name: "A", email: "a@x.com", tags: [] },
      { first_name: "Bad", email: "bad@x.com", tags: [] },
      { first_name: "C", email: "c@x.com", tags: [] },
    ];
    const result = await importLeadsChunked(importFn, leads, 1);
    expect(result.created).toEqual(["a@x.com", "c@x.com"]);
    expect(result.chunks).toHaveLength(3);
    expect(result.chunks[1].error).toMatch(/batch exploded/);
    expect(result.chunks[0].error).toBeNull();
    expect(result.chunks[2].error).toBeNull();
  });
});

// ── WF-21: move up/down ─────────────────────────────────────────────────────

describe("WF-21 moveStepAt", () => {
  it("moves a step within its own list and is a no-op at the edges", () => {
    const steps = [
      seqStep({ id: "a", content: "one" }),
      seqStep({ id: "b", content: "two" }),
      seqStep({ id: "c", content: "three" }),
    ];
    const up = moveStepAt(steps, "1", "up");
    expect(up.steps.map((s) => s.id)).toEqual(["b", "a", "c"]);
    expect(up.newPath).toBe("0");
    const down = moveStepAt(steps, "1", "down");
    expect(down.steps.map((s) => s.id)).toEqual(["a", "c", "b"]);
    expect(moveStepAt(steps, "0", "up").steps.map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(moveStepAt(steps, "2", "down").steps.map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("moves inside a branch without crossing out of it", () => {
    const steps = [
      seqStep({ id: "a", content: "one" }),
      seqStep({
        id: "cond",
        step_type: "condition",
        config: {
          branches: {
            yes: [
              seqStep({ id: "y1", content: "yes 1" }),
              seqStep({ id: "y2", content: "yes 2" }),
            ],
            no: [],
          },
        },
      }),
    ];
    const moved = moveStepAt(steps, "1.yes.1", "up");
    expect(moved.newPath).toBe("1.yes.0");
    const branches = moved.steps[1].config.branches as {
      yes: SequenceStepDraft[];
    };
    expect(branches.yes.map((s) => s.id)).toEqual(["y2", "y1"]);
    expect(moved.steps[0].id).toBe("a");
  });
});

// ── WF-14: reply-signal scoping ─────────────────────────────────────────────

describe("WF-14 getLeadSignals scoping", () => {
  type Row = { campaign_id: string; channel: string; sent_at: string };

  function fakeAdmin(rows: Row[]) {
    const seenEqs: Array<Array<[string, unknown]>> = [];
    const builder = () => {
      const eqs: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          eqs.push([col, val]);
          return q;
        },
        gte: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => {
          seenEqs.push([...eqs]);
          const hit = rows.find((r) =>
            eqs.every(([col, val]) => {
              if (col === "campaign_id") return r.campaign_id === val;
              if (col === "channel") return r.channel === val;
              return true;
            })
          );
          return { data: hit ?? null };
        },
      };
      return q;
    };
    return {
      seenEqs,
      from: (table: string) => {
        if (table === "suppression_list") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: null }) }),
              }),
            }),
          };
        }
        return builder();
      },
    };
  }

  const lead = statsLead({ id: "lead_9", email: "" });
  const rows: Row[] = [
    { campaign_id: "cmp_A", channel: "email", sent_at: "2026-01-03T00:00:00.000Z" },
    { campaign_id: "cmp_B", channel: "email", sent_at: "2026-01-04T00:00:00.000Z" },
    { campaign_id: "cmp_B", channel: "linkedin", sent_at: "2026-01-05T00:00:00.000Z" },
  ];

  it("with a campaign scope it sees only that campaign's replies", async () => {
    const admin = fakeAdmin(rows);
    const store = new SupabaseExecutorStore(admin as never);
    const a = await store.getLeadSignals("ws_1", lead, "2026-01-01T00:00:00.000Z", {
      campaignId: "cmp_A",
    });
    expect(a.repliedAt).toBe("2026-01-03T00:00:00.000Z");
    const b = await store.getLeadSignals("ws_1", lead, "2026-01-01T00:00:00.000Z", {
      campaignId: "cmp_B",
    });
    expect(b.repliedAt).toBe("2026-01-04T00:00:00.000Z");
  });

  it("with a campaign + channel scope it sees only that channel's replies", async () => {
    const admin = fakeAdmin(rows);
    const store = new SupabaseExecutorStore(admin as never);
    const linkedIn = await store.getLeadSignals(
      "ws_1",
      lead,
      "2026-01-01T00:00:00.000Z",
      { campaignId: "cmp_B", channel: "linkedin" }
    );
    expect(linkedIn.repliedAt).toBe("2026-01-05T00:00:00.000Z");
    const emailOnly = await store.getLeadSignals(
      "ws_1",
      lead,
      "2026-01-01T00:00:00.000Z",
      { campaignId: "cmp_A", channel: "linkedin" }
    );
    expect(emailOnly.repliedAt).toBeNull();
  });

  it("without a scope it keeps the old cross-campaign behaviour", async () => {
    const admin = fakeAdmin(rows);
    const store = new SupabaseExecutorStore(admin as never);
    const any = await store.getLeadSignals("ws_1", lead, "2026-01-01T00:00:00.000Z");
    expect(any.repliedAt).toBe("2026-01-03T00:00:00.000Z");
    // No campaign_id eq was issued.
    expect(
      admin.seenEqs.flat().some(([col]) => col === "campaign_id")
    ).toBe(false);
  });
});
