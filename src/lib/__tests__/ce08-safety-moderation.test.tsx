import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));

import {
  adminGetDmReportEvidenceServer,
  adminListDmReportsServer,
  adminResolveDmReportServer,
  dmBlockUserWithDeps,
  dmListBlockedUsersWithDeps,
  dmSubmitReportWithDeps,
  dmUnblockUserWithDeps,
  type AdminDmReportReviewDeps,
  type DmServerDeps,
} from "@/lib/dm.server";
import type { AdminSecurityDeps } from "@/lib/admin-security.server";
import { DmPrivacySettingsCard } from "@/components/DmPrivacySettingsCard";
import { MessageReportsCard } from "@/components/admin/MessageReportsCard";
import { AdminStepUpProvider } from "@/lib/admin-stepup";
import { readFileSync } from "node:fs";
import path from "node:path";

const USER_ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_CAROL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const THREAD_A = "11111111-1111-4111-8111-111111111111";
const MSG_1 = "22222222-2222-4222-8222-222222222222";
const REPORT_1 = "33333333-3333-4333-8333-333333333333";

function buildAdminDeps(overrides?: Partial<AdminSecurityDeps>): AdminSecurityDeps {
  return {
    hasAdminRole: vi.fn().mockResolvedValue(true),
    verifyStepUp: vi.fn().mockResolvedValue({
      ok: true,
      stepup_id: "stepup-1",
      expires_at: "2026-12-17T08:00:00Z",
    }),
    recordAudit: vi.fn().mockResolvedValue("audit-1"),
    ...overrides,
  } as unknown as AdminSecurityDeps;
}

describe("CE-08 Messaging Safety, Admin Moderation & Account Privacy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Customer block management, reporting & access isolation", () => {
    it("lists blocked accounts strictly for actor, enforces gate/session, and renders unblock UI", async () => {
      const profiles = new Map([
        [
          USER_BOB,
          { id: USER_BOB, handle: "bob_fx", display_name: "Bob FX", avatar_url: null },
        ],
      ]);
      const baseDeps = {
        isFeatureEnabled: () => true,
        verifyAccess: vi.fn().mockResolvedValue({ error: null }),
        callBlockUserRpc: vi.fn().mockResolvedValue({ data: { blocked: true }, error: null }),
        callUnblockUserRpc: vi.fn().mockResolvedValue({ data: { unblocked: true }, error: null }),
        callSubmitReportRpc: vi.fn().mockResolvedValue({
          data: { ok: true, report_id: REPORT_1, duplicate: false },
          error: null,
        }),
        listBlockedUsers: vi.fn().mockResolvedValue([
          { blocked_id: USER_BOB, reason: "Unsolicited promo", created_at: "2026-12-17T05:00:00Z" },
        ]),
        loadParticipantProfiles: vi.fn().mockResolvedValue(profiles),
      } as unknown as DmServerDeps;

      const disabledRes = await dmListBlockedUsersWithDeps(USER_ALICE, "sess-1", {
        ...baseDeps,
        isFeatureEnabled: () => false,
      });
      expect(disabledRes.ok).toBe(false);
      expect(disabledRes.blocked).toEqual([]);

      const revokedRes = await dmListBlockedUsersWithDeps(USER_ALICE, "sess-revoked", {
        ...baseDeps,
        verifyAccess: vi.fn().mockResolvedValue({ error: { message: "session_revoked" } }),
      });
      expect(revokedRes.ok).toBe(false);

      const listRes = await dmListBlockedUsersWithDeps(USER_ALICE, "sess-1", baseDeps);
      expect(listRes.ok).toBe(true);
      expect(listRes.blocked).toEqual([
        {
          blocked_id: USER_BOB,
          reason: "Unsolicited promo",
          created_at: "2026-12-17T05:00:00Z",
          profile: { id: USER_BOB, handle: "bob_fx", display_name: "Bob FX", avatar_url: null },
        },
      ]);

      const blk = await dmBlockUserWithDeps(
        USER_ALICE,
        "sess-1",
        { targetUserId: USER_BOB, reason: "Spam" },
        baseDeps,
      );
      expect(blk.ok).toBe(true);
      const unblk = await dmUnblockUserWithDeps(USER_ALICE, "sess-1", USER_BOB, baseDeps);
      expect(unblk.ok).toBe(true);
      const rep = await dmSubmitReportWithDeps(
        USER_ALICE,
        "sess-1",
        { threadId: THREAD_A, messageId: MSG_1, category: "scam_fraud", details: "Fake VIP" },
        baseDeps,
      );
      expect(rep.ok).toBe(true);

      const html = renderToStaticMarkup(
        <DmPrivacySettingsCard
          allowMessagesFrom="followers"
          readReceiptsEnabled={true}
          messageNotificationsEnabled={true}
          blockedUsers={listRes.blocked}
          onChangeMode={vi.fn()}
          onToggleReadReceipts={vi.fn()}
          onToggleMessageNotifications={vi.fn()}
          onUnblockUser={vi.fn()}
        />,
      );
      expect(html).toContain("Blocked accounts");
      expect(html).toContain("@bob_fx");
      expect(html).toContain("Unsolicited promo");
      expect(html).toContain("Unblock @bob_fx");
    });
  });

  describe("Admin abuse moderation, step-up gate & audit trail", () => {
    it("denies non-admin, missing auth session, or missing PIN step-up before reading or resolving reports", async () => {
      const listReports = vi.fn();
      const fetchReportEvidence = vi.fn();
      const resolveReport = vi.fn();

      const nonAdminDeps: AdminDmReportReviewDeps = {
        adminSecurityDeps: buildAdminDeps({ hasAdminRole: vi.fn().mockResolvedValue(false) }),
        listReports,
        fetchReportEvidence,
        resolveReport,
      };
      await expect(
        adminListDmReportsServer(
          { actorUserId: USER_CAROL, authSessionId: "sess-c", stepUpToken: "tok" },
          nonAdminDeps,
        ),
      ).rejects.toThrow(/forbidden/i);

      const badStepUpDeps: AdminDmReportReviewDeps = {
        adminSecurityDeps: buildAdminDeps({
          verifyStepUp: vi.fn().mockResolvedValue({ ok: false, error: "pin_required" }),
        }),
        listReports,
        fetchReportEvidence,
        resolveReport,
      };
      await expect(
        adminGetDmReportEvidenceServer(
          { actorUserId: ADMIN_ID, authSessionId: "sess-a", stepUpToken: "bad", reportId: REPORT_1 },
          badStepUpDeps,
        ),
      ).rejects.toThrow(/STEPUP_REQUIRED/i);
      await expect(
        adminResolveDmReportServer(
          {
            actorUserId: ADMIN_ID,
            authSessionId: "sess-a",
            stepUpToken: "bad",
            reportId: REPORT_1,
            status: "resolved_action",
            resolutionNote: "Warned user",
          },
          badStepUpDeps,
        ),
      ).rejects.toThrow(/STEPUP_REQUIRED/i);

      const missingSessDeps: AdminDmReportReviewDeps = {
        adminSecurityDeps: buildAdminDeps(),
        listReports,
        fetchReportEvidence,
        resolveReport,
      };
      await expect(
        adminListDmReportsServer(
          { actorUserId: ADMIN_ID, authSessionId: null, stepUpToken: "tok" },
          missingSessDeps,
        ),
      ).rejects.toThrow(/session/i);

      expect(listReports).not.toHaveBeenCalled();
      expect(fetchReportEvidence).not.toHaveBeenCalled();
      expect(resolveReport).not.toHaveBeenCalled();
    });

    it("audits report listing, evidence inspection, and moderation resolution with valid PIN step-up", async () => {
      const secDeps = buildAdminDeps();
      const reviewDeps: AdminDmReportReviewDeps = {
        adminSecurityDeps: secDeps,
        listReports: vi.fn().mockResolvedValue([
          {
            id: REPORT_1,
            reporter_id: USER_ALICE,
            reported_user_id: USER_BOB,
            thread_id: THREAD_A,
            message_id: MSG_1,
            category: "scam_fraud",
            details: "Promoted off-platform USDT flip",
            message_excerpt: "Send $200 USDT now",
            status: "pending",
            reviewed_by: null,
            reviewed_at: null,
            resolution_note: null,
            created_at: "2026-12-17T06:00:00Z",
            reporter_profile: null,
            reported_profile: null,
            reported_creator_access: true,
          },
        ]),
        fetchReportEvidence: vi.fn().mockResolvedValue({
          report: { id: REPORT_1, status: "pending" },
          context_messages: [{ id: MSG_1, sender_id: USER_BOB, body: "Send $200 USDT now" }],
        }),
        resolveReport: vi.fn().mockResolvedValue({ ok: true, id: REPORT_1, status: "resolved_action" }),
      };

      const list = await adminListDmReportsServer(
        {
          actorUserId: ADMIN_ID,
          authSessionId: "sess-adm",
          stepUpToken: "valid-pin-token",
          status: "pending",
          limit: 25,
        },
        reviewDeps,
      );
      expect(list).toHaveLength(1);
      expect(secDeps.recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          adminUserId: ADMIN_ID,
          action: "dm.report.list",
          resourceType: "dm_reports",
          outcome: "success",
        }),
      );

      const ev = await adminGetDmReportEvidenceServer(
        {
          actorUserId: ADMIN_ID,
          authSessionId: "sess-adm",
          stepUpToken: "valid-pin-token",
          reportId: REPORT_1,
        },
        reviewDeps,
      );
      expect((ev as { report: { id: string } }).report.id).toBe(REPORT_1);
      expect(reviewDeps.fetchReportEvidence).toHaveBeenCalledWith(ADMIN_ID, REPORT_1);

      const res = await adminResolveDmReportServer(
        {
          actorUserId: ADMIN_ID,
          authSessionId: "sess-adm",
          stepUpToken: "valid-pin-token",
          reportId: REPORT_1,
          status: "resolved_action",
          resolutionNote: "Confirmed scam attempt; creator posting revoked",
        },
        reviewDeps,
      );
      expect((res as { status: string }).status).toBe("resolved_action");
      expect(reviewDeps.resolveReport).toHaveBeenCalledWith(
        ADMIN_ID,
        REPORT_1,
        "resolved_action",
        "Confirmed scam attempt; creator posting revoked",
      );

      const qc = new QueryClient();
      const uiHtml = renderToStaticMarkup(
        <QueryClientProvider client={qc}>
          <AdminStepUpProvider>
            <MessageReportsCard />
          </AdminStepUpProvider>
        </QueryClientProvider>,
      );
      expect(uiHtml).toContain("Community Safety · Message Reports");
      expect(uiHtml).toContain("PIN Step-Up Audited");
      expect(uiHtml).toContain("Pending");
      expect(uiHtml).toContain("Reviewing");
      expect(uiHtml).toContain("Resolved");
      expect(uiHtml).toContain("Dismissed");
    });
  });

  describe("Privacy policy honesty & factual disclosures", () => {
    it("accurately discloses DM storage, lack of E2EE, notification privacy, moderation, and honest deletion status", () => {
      const privacySrc = readFileSync(
        path.resolve(__dirname, "../../routes/privacy.tsx"),
        "utf8",
      ).replace(/\s+/g, " ");
      expect(privacySrc).toContain("Planned messaging functionality (currently disabled)");
      expect(privacySrc).toContain("Not end-to-end encrypted");
      expect(privacySrc).toContain("You have a new private message. Open NjikoTrade to view.");
      expect(privacySrc).toContain("up to 10 surrounding messages");
      expect(privacySrc).toContain("administrative audit log");
      expect(privacySrc).toContain("Automated self-service account deletion is not currently active");
      expect(privacySrc).toContain("support@njikotrade.com");
      expect(privacySrc).toContain("Account Deletion Request");
      expect(privacySrc).not.toContain("You can delete your account at any time from Settings → Danger zone");
    });
  });
});
