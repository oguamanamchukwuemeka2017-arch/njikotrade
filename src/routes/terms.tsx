import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of Service · NjikoTrade" },
      { name: "description", content: "The terms that govern your use of NjikoTrade — an educational trade-journaling and analytics platform." },
      { property: "og:title", content: "Terms of Service · NjikoTrade" },
      { property: "og:description", content: "The terms that govern your use of NjikoTrade — an educational trade-journaling and analytics platform." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <AppShell title="Terms of Service" subtitle="Last updated: July 29, 2026">
      <article className="mt-2 space-y-5 rounded-2xl border border-border/60 bg-card p-4 text-sm leading-relaxed text-foreground/90">
        <p className="text-[13px] font-semibold text-foreground">
          NjikoTrade ("we", "us", "our") is a proprietary educational platform owned and operated by Joshua
          Oguamanam under Njiko Technologies Limited.
        </p>
        <Section title="1. What NjikoTrade is">
          <p>
            NjikoTrade ("we", "us") is an <strong>educational trade-journaling and analytics platform</strong>. We help
            you log trade setups, receive AI-generated grading and feedback, share picks with a community, and follow
            other traders. NjikoTrade is <strong>not</strong> a broker, exchange, investment adviser, portfolio manager,
            or signal service.
          </p>
        </Section>
        <Section title="2. No financial advice">
          <p>
            Nothing on NjikoTrade — including AI scores, gate breakdowns, rationale, suggested lot sizes, leaderboards,
            or content posted by other users — constitutes financial, investment, legal, or tax advice. All content is
            provided for <strong>educational and informational purposes only</strong>. You are solely responsible for
            your own trading decisions and outcomes. Trading forex, crypto, stocks, and derivatives carries
            substantial risk of loss.
          </p>
        </Section>
        <Section title="3. We do not execute trades or manage funds">
          <p>
            NjikoTrade does not place, route, or execute orders on any market. We do not custody, hold, transfer, or
            manage any funds, wallets, or brokerage accounts on your behalf. We do not guarantee any returns, win
            rates, or trading outcomes, whether stated by us, by the AI, or by other users on the platform.
          </p>
        </Section>
        <Section title="4. Your account">
          <p>
            You must be at least 18 years old and legally allowed to use analytics services in your jurisdiction. You
            are responsible for keeping your login credentials secure and for all activity on your account. You agree
            to provide accurate information and to not impersonate any person or misrepresent trading performance.
          </p>
        </Section>
        <Section title="5. Credits and payments">
          <p>
            NjikoTrade uses an in-app <strong>credit</strong> system. Credits are consumed to run AI trade analyses and
            to unlock premium picks shared by other users. Credits are a limited license to use platform features and
            <strong> have no monetary value</strong> outside the platform.
          </p>
          <p>
            You may top up credits by purchasing credit packages. Payments are processed by our third-party payment
            processor, <strong>Korapay</strong>. When you pay, Korapay (not NjikoTrade or Njiko Technologies Limited)
            handles your card and banking information under its own terms and privacy policy. NjikoTrade never receives
            or stores full card numbers.
          </p>
          <p>
            Except where required by law, credit purchases are <strong>non-refundable</strong> once credits have been
            credited to your account, and unused credits are not redeemable for cash. Creator payouts, when available,
            follow the eligibility rules displayed in the Wallet.
          </p>
        </Section>
        <Section title="6. Shared trades and community content">
          <p>
            When you share a trade to the community feed, you grant other users a limited license to view, unlock, and
            reference that content within NjikoTrade. You retain ownership of your original setups and commentary. You
            are responsible for the content you post and must not share content that is unlawful, misleading, abusive,
            or infringes anyone's rights. We may remove content or suspend accounts that violate these terms.
          </p>
        </Section>
        <Section title="7. AI grading">
          <p>
            AI outputs are generated by third-party models and may be inaccurate, incomplete, or inconsistent. AI
            grades do not predict future market behavior. If an analysis fails or returns an invalid response, we will
            refund the credits deducted for that scan.
          </p>
        </Section>
        <Section title="8. Acceptable use">
          <p>
            You agree not to (a) reverse engineer or scrape the platform, (b) misuse the AI to generate abusive or
            unlawful content, (c) attempt to bypass credit charges, unlock gates, or admin controls, or (d) use
            NjikoTrade to offer regulated financial services, managed accounts, or copy-trading services to others.
          </p>
        </Section>
        <Section title="9. Disclaimers and limitation of liability">
          <p>
            The service is provided <strong>"as is"</strong> without warranties of any kind. To the maximum extent
            permitted by law, NjikoTrade will not be liable for any trading losses, lost profits, or indirect,
            incidental, special, or consequential damages arising from your use of the platform, AI outputs, or
            content posted by other users.
          </p>
        </Section>
        <Section title="10. Termination">
          <p>
            You may delete your account at any time from Settings. We may suspend or terminate access if you breach
            these terms or if required by law. On deletion, we remove your personal data as described in the Privacy
            Policy.
          </p>
        </Section>
        <Section title="11. Changes and contact">
          <p>
            We may update these terms; material changes will be announced in-app. Questions? Contact
            <a className="text-primary underline" href="mailto:support@njikotrade.app"> support@njikotrade.app</a>.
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