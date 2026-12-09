import type React from "react";
import { ArrowRight, Headphones, Instagram, MessageCircle, Music2, Send, Youtube } from "lucide-react";
import { cn } from "@/lib/utils";
import { openExternal, useCommunityLinks, type CommunityLinks } from "@/lib/community";

/** WhatsApp channel banner — brand green, opens the admin-configured URL. */
export function WhatsAppChannelCard({ className, size = "sm" }: { className?: string; size?: "sm" | "lg" }) {
  const { data } = useCommunityLinks();
  const url = data?.whatsapp_url?.trim();
  if (!url) return null;

  return (
    <button
      type="button"
      onClick={() => openExternal(url)}
      className={cn(
        "flex w-full items-center gap-3 rounded-2xl border border-whatsapp/50 bg-whatsapp/10 text-left transition hover:bg-whatsapp/20",
        size === "lg" ? "p-4" : "p-3.5",
        className,
      )}
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-whatsapp text-whatsapp-foreground">
        <MessageCircle className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-black text-whatsapp">Join Our WhatsApp Channel</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
          Free signals, market updates and app news
        </span>
      </span>
      <ArrowRight className="h-4 w-4 shrink-0 text-whatsapp" />
    </button>
  );
}

const XIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
    <path d="M18.244 2H21.5l-7.5 8.57L22.5 22h-6.9l-4.6-6.02L5.6 22H2.34l8-9.14L1.5 2h7.06l4.16 5.5L18.244 2Zm-1.21 18h1.87L7.06 3.9H5.06L17.034 20Z" />
  </svg>
);

const SOCIALS: {
  key: keyof CommunityLinks;
  label: string;
  Icon: (p: { className?: string }) => React.ReactElement;
}[] = [
  { key: "youtube_url", label: "YouTube", Icon: (p) => <Youtube {...p} /> },
  { key: "telegram_url", label: "Telegram", Icon: (p) => <Send {...p} /> },
  { key: "tiktok_url", label: "TikTok", Icon: (p) => <Music2 {...p} /> },
  { key: "instagram_url", label: "Instagram", Icon: (p) => <Instagram {...p} /> },
  { key: "x_url", label: "X", Icon: (p) => <XIcon {...p} /> },
];

/** Row of social icons; hides any link an admin hasn't configured. */
export function SocialIconRow({ className }: { className?: string }) {
  const { data } = useCommunityLinks();
  const items = SOCIALS.filter((s) => data?.[s.key]?.trim());
  if (!items.length) return null;

  return (
    <div className={cn("grid grid-cols-5 gap-2", className)}>
      {items.map(({ key, label, Icon }) => (
        <button
          key={key}
          type="button"
          aria-label={`Open NjikoTrade on ${label}`}
          onClick={() => openExternal(data![key]!.trim())}
          className="flex flex-col items-center gap-1 rounded-2xl border border-border/60 bg-card py-3 text-muted-foreground transition hover:border-primary/50 hover:text-primary"
        >
          <Icon className="h-4 w-4" />
          <span className="text-[9px] font-semibold uppercase tracking-widest">{label}</span>
        </button>
      ))}
    </div>
  );
}

/** Full community block used on Settings/Profile. */
export function CommunitySection({ className }: { className?: string }) {
  const { data } = useCommunityLinks();
  const anyLink = data && Object.values(data).some((v) => v?.trim());
  const support = [
    { url: data?.support_whatsapp_url?.trim(), label: "WhatsApp Support" },
    { url: data?.support_telegram_url?.trim(), label: "Telegram Support" },
  ].filter((s) => s.url);
  if (!anyLink) return null;

  return (
    <section className={cn("mt-5", className)}>
      <h2 className="mb-2 px-1 text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Community</h2>
      <WhatsAppChannelCard size="lg" />
      <SocialIconRow className="mt-2" />
      {support.length > 0 && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {support.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => openExternal(s.url!)}
              className="flex items-center justify-center gap-1.5 rounded-2xl border border-border/60 bg-card py-3 text-xs font-bold text-foreground transition hover:border-primary/50 hover:text-primary"
            >
              <Headphones className="h-4 w-4" /> {s.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
