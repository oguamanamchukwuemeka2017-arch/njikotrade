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
    <AppShell title="Privacy Policy" subtitle="Last updated: July 29, 2026">
      <article className="mt-2 space-y-5 rounded-2xl border border-border/60 bg-card p-4 text-sm leading-relaxed text-foreground/90">
        <p className="text-[13px] font-semibold text-foreground">
          NjikoTrade ("we", "us", "our") is a proprietary educational platform owned and operated by Joshua
          Oguamanam under Njiko Technologies Limited.
        </p>
        <Section title="1. Overview">
          <p>
            This policy explains what data NjikoTrade collects, why we collect it, and how we handle it. NjikoTrade
            is an educational trade-journaling and analytics platform — we do not execute trades or manage funds.
          </p>
        </Section>
        <Section title="2. Data we collect">
          <ul className="list-inside list-disc space-y-1">
            <li><strong>Account data:</strong> email, display name, avatar, and authentication identifiers.</li>
            <li><strong>Trading profile:</strong> account type, prop-firm stage, starting/current balance, risk %,
              lot-sizing mode, and timezone — used to tailor AI grading and lot-size calculations.</li>
            <li><strong>Trade data:</strong> setups you log or upload (charts, pairs, entries, SL/TP, notes) and the
              AI grading results generated for them.</li>
            <li><strong>Credits &amp; wallet:</strong> credit balance, credit transactions (scans, unlocks, top-ups,
              creator rewards), and eligibility metrics.</li>
            <li><strong>Payment metadata:</strong> transaction reference, amount, currency, and status. Card and
              banking details are handled by Korapay and are never stored by NjikoTrade.</li>
            <li><strong>Usage &amp; device data:</strong> basic logs (IP, browser, timestamps) used for security,
              rate-limiting, and debugging.</li>
          </ul>
        </Section>
        <Section title="3. How we use your data">
          <ul className="list-inside list-disc space-y-1">
            <li>To provide and operate the platform (auth, feed, scanning, leaderboard, wallet).</li>
            <li>To generate AI trade analyses tailored to your trading profile.</li>
            <li>To operate the credit economy: deduct credits for scans and unlocks, credit top-ups, and record
              transactions for your Wallet history.</li>
            <li>To rank traders on public leaderboards using aggregate performance metrics you have generated.</li>
            <li>To secure the service and prevent abuse.</li>
          </ul>
          <p>We do <strong>not</strong> sell your personal data.</p>
        </Section>
        <Section title="4. AI processing">
          <p>
            When you run a scan, the chart image and structured trade context (market, pair, timeframe, trade type,
            and your trading profile fields) are sent to our AI model provider to generate an analysis. Providers
            process this content under their own terms and do not use your data to train foundation models where such
            controls are available to us.
          </p>
        </Section>
        <Section title="5. Payments (Korapay)">
          <p>
            Credit top-ups are processed by <strong>Korapay</strong>. When you pay, you interact with Korapay's
            checkout and are subject to their <a className="text-primary underline" href="https://korapay.com/terms" target="_blank" rel="noreferrer">Terms</a> and
            <a className="text-primary underline" href="https://korapay.com/privacy" target="_blank" rel="noreferrer"> Privacy Policy</a>.
            We receive a transaction reference and status from Korapay in order to credit your account. We do not
            receive or store full card numbers, CVVs, or bank credentials.
          </p>
        </Section>
        <Section title="6. Sharing your data">
          <p>We share data only with:</p>
          <ul className="list-inside list-disc space-y-1">
            <li>Infrastructure providers hosting the app and database.</li>
            <li>AI model providers used to grade uploaded charts.</li>
            <li>Korapay, to process credit purchases.</li>
            <li>Authorities, if required by law or to protect the safety and rights of users.</li>
          </ul>
          <p>
            Trades you explicitly <strong>share to the feed</strong> and your public profile (handle, avatar, win
            rate, ROI, drawdown, follower counts) are visible to other users on the platform.
          </p>
        </Section>
        <Section title="7. Retention and deletion">
          <p>
            We keep account and trading data while your account is active. You can delete your account at any time
            from Settings → Danger zone. On deletion, we remove your personal data and unshared trades. Anonymized
            transaction and aggregate metrics may be retained to meet legal, accounting, and abuse-prevention
            obligations.
          </p>
        </Section>
        <Section title="8. Security">
          <p>
            Access to your data is protected by database row-level security policies, role-based checks, and an
            additional PIN gate for admin operations. No system is 100% secure, so we encourage you to use a strong
            unique password and to protect your login.
          </p>
        </Section>
        <Section title="9. Your rights">
          <p>
            You may access, correct, export, or delete your data at any time. For requests we can't complete in-app,
            contact <a className="text-primary underline" href="mailto:support@njikotrade.app">support@njikotrade.app</a>.
          </p>
        </Section>
        <Section title="10. Changes">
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