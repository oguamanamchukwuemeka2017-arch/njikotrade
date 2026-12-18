import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy · NjikoTrade" },
      { name: "description", content: "How NjikoTrade collects, uses, and protects your data as an educational trade-journaling platform." },
      { property: "og:title", content: "Privacy Policy · NjikoTrade" },
      { property: "og:description", content: "How NjikoTrade collects, uses, and protects your data as an educational trade-journaling platform." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <AppShell title="Privacy Policy" subtitle="Last updated: December 17, 2026">
      <article className="mt-2 space-y-5 rounded-2xl border border-border/60 bg-card p-4 text-sm leading-relaxed text-foreground/90">
        <p className="text-[13px] font-semibold text-foreground">
          NjikoTrade ("we", "us", "our") is a proprietary educational platform owned and operated by Joshua
          Oguamanam under Njiko Technologies Limited.
        </p>
        <Section title="1. Overview &amp; Currently Active Features">
          <p>
            This policy explains what data NjikoTrade collects, why we collect it, and how we handle it. NjikoTrade
            is an educational trade-journaling and analytics platform — we do not execute trades or manage funds.
            Currently active platform features include AI chart analysis scans, trade journaling, public feed and
            leaderboards, credit wallet and subscriptions, and opt-in push alerts.
          </p>
          <p>
            <strong>Planned messaging functionality (currently disabled):</strong> Private one-to-one text messaging
            is currently disabled in production behind server and database feature gates and is not yet active for
            customers. The messaging disclosures below apply only if and when private messaging is enabled.
          </p>
        </Section>
        <Section title="2. Data we collect">
          <ul className="list-inside list-disc space-y-1">
            <li><strong>Account data:</strong> email, display name, avatar, and authentication identifiers.</li>
            <li><strong>Trading profile:</strong> account type, prop-firm stage, starting/current balance, risk %,
              lot-sizing mode, and timezone — used to tailor AI grading and lot-size calculations.</li>
            <li><strong>Trade data:</strong> setups you log or upload (charts, pairs, entries, SL/TP, notes) and the
              AI grading results generated for them.</li>
            <li><strong>Private text messaging:</strong> where messaging is enabled, text-only one-to-one messages,
              thread membership, privacy/read-receipt settings, block lists, notification cooldown state, and abuse
              reports you submit.</li>
            <li><strong>Credits &amp; wallet:</strong> credit balance, credit transactions (scans, unlocks, top-ups,
              creator rewards), and subscription/eligibility metrics.</li>
            <li><strong>Payment metadata:</strong> transaction reference, amount, currency, and status. Card and
              banking details are handled by our payment providers and are never stored by NjikoTrade.</li>
            <li><strong>Usage &amp; device data:</strong> basic logs (IP, browser, timestamps) and push device tokens
              (FCM or Web Push subscriptions) when you opt into alerts.</li>
          </ul>
        </Section>
        <Section title="3. How we use your data">
          <ul className="list-inside list-disc space-y-1">
            <li>To provide and operate the platform (auth, feed, scanning, leaderboard, wallet, and optional text messaging).</li>
            <li>To generate AI trade analyses tailored to your trading profile.</li>
            <li>To operate the credit economy: deduct credits for scans and unlocks, credit top-ups, and record
              transactions for your Wallet history.</li>
            <li>To rank traders on public leaderboards using aggregate performance metrics you have generated.</li>
            <li>To deliver opt-in notifications and enforce anti-spam, blocking, and safety controls.</li>
          </ul>
          <p>We do <strong>not</strong> sell your personal data.</p>
        </Section>
        <Section title="4. Private messaging, storage &amp; access controls">
          <ul className="list-inside list-disc space-y-1">
            <li>
              <strong>Not end-to-end encrypted:</strong> Private text messages are protected in transit using TLS and
              stored in our database protected by Row-Level Security (RLS), active session checks, and server-side
              participant authorization so other users cannot browse your threads. Because messages are{" "}
              <strong>not</strong> end-to-end encrypted, authorized system components can enforce anti-spam rules and
              admins can inspect specifically reported evidence as described below.
            </li>
            <li>
              <strong>Notification privacy:</strong> Push notifications for private messages (Android FCM, Web Push, and
              iPhone PWA) use generic alert text (for example, &ldquo;You have a new private message. Open NjikoTrade
              to view.&rdquo;) with no message body, sender text preview, or protected trade details exposed on device lock
              screens.
            </li>
            <li>
              <strong>User controls &amp; abuse moderation:</strong> You control who can message you, whether read receipts
              and push alerts are active, and whom you block or unblock. When you submit an abuse report, an
              authorized administrator with an active session and verified PIN step-up can inspect only the reported
              message excerpt and up to 10 surrounding messages in that thread. Every evidence view and moderation
              resolution is recorded in our administrative audit log; administrators cannot arbitrarily browse
              unreported private conversations.
            </li>
          </ul>
        </Section>
        <Section title="5. AI processing">
          <p>
            When you run a scan, the chart image and structured trade context (market, pair, timeframe, trade type,
            and your trading profile fields) are sent to our AI model provider to generate an analysis. Providers
            process this content under their own terms and do not use your data to train foundation models where such
            controls are available to us. Private direct messages are never sent to AI models or billed against credits.
          </p>
        </Section>
        <Section title="6. Payments">
          <p>
            Payments and subscriptions are processed by third-party providers (such as Korapay, Paystack, and BlockBee).
            When you pay, you are subject to the applicable provider&apos;s terms and privacy policy. We receive payment
            references, amounts, and verification statuses to fulfill credits or plans and do not store card numbers,
            CVVs, or private banking credentials.
          </p>
        </Section>
        <Section title="7. Sharing your data">
          <p>We share data only with:</p>
          <ul className="list-inside list-disc space-y-1">
            <li>Infrastructure providers hosting the app, database, and push delivery (Cloudflare, Supabase, Firebase).</li>
            <li>AI model providers used strictly to grade uploaded chart scans.</li>
            <li>Payment processors used to process purchases.</li>
            <li>Authorities, if required by law or to protect the safety and rights of users.</li>
          </ul>
          <p>
            Trades you explicitly <strong>share to the feed</strong> and your public profile (handle, avatar, win
            rate, ROI, drawdown, follower counts) are visible to other users on the platform.
          </p>
        </Section>
        <Section title="8. Data retention and account deletion">
          <p>
            We retain active account and trading records while your account remains in use and do not run automatic
            silent message deletion. Automated self-service account deletion is not currently active.
          </p>
          <p>
            To request manual account deletion, send an email from your registered email address (or specify your
            registered handle and email so our team can verify ownership before acting) to{" "}
            <a href="mailto:support@njikotrade.com" className="font-semibold text-primary underline-offset-2 hover:underline">
              support@njikotrade.com
            </a>{" "}
            with the subject line <strong>Account Deletion Request</strong>. Verified deletion requests remove
            personal profile fields, active sessions, push tokens, pending reminders, and unshared scans, while
            retaining anonymized financial/accounting records and any abuse-report evidence required under applicable
            legal, safety, and dispute-resolution rules.
          </p>
        </Section>
        <Section title="9. Security">
          <p>
            Access to your data is protected by database row-level security policies, server-verified sessions, role-based
            checks, and PIN step-up authentication with audit logging for sensitive admin operations. No system is 100%
            secure, so please protect your login credentials.
          </p>
        </Section>
        <Section title="10. Your rights & customer support">
          <p>
            You may access or update your profile settings in-app at any time. For privacy questions, account support,
            or verified manual account deletion requests, contact our official support address at{" "}
            <a href="mailto:support@njikotrade.com" className="font-semibold text-primary underline-offset-2 hover:underline">
              support@njikotrade.com
            </a>
            .
          </p>
        </Section>
        <Section title="11. Changes">
          <p>
            We may update this policy; material changes will be announced in-app. Continued use of the platform after
            changes take effect constitutes acceptance of the updated policy.
          </p>
        </Section>
      </article>
    </AppShell>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-black tracking-tight">{title}</h2>
      <div className="space-y-2 text-[13px] text-muted-foreground">{children}</div>
    </section>
  );
}