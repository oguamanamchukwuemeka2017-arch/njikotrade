import { useRef, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, PenLine, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createManualSignal } from "@/lib/manual-signal.functions";
import { prepareChartImage } from "@/lib/image-prep";
import { uploadChartImage } from "@/lib/chart-storage";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import {
  ENTRY_WINDOW_CHOICES,
  MANUAL_SIGNAL_MIN_COST,
  manualSignalTier,
  riskReward,
  type CreatorStats,
  type EntryWindowChoice,
} from "@/lib/creator-tier";

const MARKETS = ["Forex", "Crypto", "Stocks", "Indices"] as const;
const TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1"] as const;
const TRADE_TYPES = ["Scalp", "Single", "Swing", "Position"] as const;

/** Creator-only composer for a manual (non-AI) trade call. */
export function ManualSignalSheet({
  stats,
  open,
  onOpenChange,
}: {
  stats: CreatorStats;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const session = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const tier = manualSignalTier(stats);

  const [market, setMarket] = useState<string>("Forex");
  const [pair, setPair] = useState("");
  const [timeframe, setTimeframe] = useState<string>("M15");
  const [tradeType, setTradeType] = useState<string>("Single");
  const [direction, setDirection] = useState<"BUY" | "SELL">("BUY");
  const [entry, setEntry] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [lot, setLot] = useState("");
  const [cost, setCost] = useState(String(Math.min(30, tier.maxUnlockCost)));
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [entryWindow, setEntryWindow] = useState<EntryWindowChoice>(5);


  const nEntry = Number(entry), nSl = Number(sl), nTp = Number(tp);
  const rr = [nEntry, nSl, nTp].every((n) => Number.isFinite(n) && n > 0) ? riskReward(nEntry, nSl, nTp) : null;

  const mut = useMutation({
    mutationFn: async () => {
      let image_base64: string | undefined;
      let image_mime: string | undefined;
      let image_path: string | undefined;
      if (file) {
        const prepared = await prepareChartImage(file);
        image_base64 = prepared.base64;
        image_mime = prepared.mime;
        if (session?.user.id)
          image_path = (await uploadChartImage(session.user.id, prepared.base64, prepared.mime)) ?? undefined;
      }
      const res = await createManualSignal({
        data: {
          market,
          pair: pair.trim(),
          timeframe,
          trade_type: tradeType as "Single",
          direction,
          entry: nEntry,
          sl: nSl,
          tp: nTp,
          lot_size: Number(lot) > 0 ? Number(lot) : null,
          unlock_cost: Number(cost) || MANUAL_SIGNAL_MIN_COST,
          entry_window_minutes: entryWindow,
          note: note.trim() || undefined,
          image_base64,
          image_mime,
          image_path: image_path ?? null,
        },
      });
      if (!res.ok) throw new Error(res.reason);
      return res;
    },
    onSuccess: async (res) => {
      toast.success(
        `Manual signal posted · ${res.unlock_cost} CR · NjikoAI grade ${res.gates_passed ?? 0}/5 gates`,
      );
      onOpenChange(false);
      setPair(""); setEntry(""); setSl(""); setTp(""); setLot(""); setNote(""); setFile(null);
      await Promise.all(
        [["feed"], ["profile", "myTrades"]].map((key) =>
          qc.invalidateQueries({ queryKey: key, refetchType: "all" }),
        ),
      );
    },
    onError: (e: unknown) =>
      toast.error(
        e instanceof Error && e.message
          ? e.message
          : typeof (e as { message?: unknown })?.message === "string"
            ? (e as { message: string }).message
            : "Could not post signal — please try again.",
      ),
  });

  const valid =
    pair.trim().length > 0 &&
    [nEntry, nSl, nTp].every((n) => Number.isFinite(n) && n > 0) &&
    Number(cost) >= MANUAL_SIGNAL_MIN_COST &&
    Number(cost) <= tier.maxUnlockCost;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PenLine className="h-4 w-4 text-primary" /> Post a manual signal
          </DialogTitle>
          <DialogDescription>
            Your own call — NjikoAI grades it independently and publishes that grade next to it. A low
            grade never blocks the post.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <Chips label="Market" options={[...MARKETS]} value={market} onChange={setMarket} />
          <Input placeholder="Pair (e.g. EURUSD)" value={pair} onChange={(e) => setPair(e.target.value.toUpperCase())} />
          <Chips label="Timeframe" options={[...TIMEFRAMES]} value={timeframe} onChange={setTimeframe} />
          <Chips label="Type" options={[...TRADE_TYPES]} value={tradeType} onChange={setTradeType} />
          <Chips label="Direction" options={["BUY", "SELL"]} value={direction} onChange={(v) => setDirection(v as "BUY")} />

          <div className="grid grid-cols-3 gap-2">
            <Input placeholder="Entry" inputMode="decimal" value={entry} onChange={(e) => setEntry(e.target.value)} />
            <Input placeholder="SL" inputMode="decimal" value={sl} onChange={(e) => setSl(e.target.value)} />
            <Input placeholder="TP" inputMode="decimal" value={tp} onChange={(e) => setTp(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input placeholder="Lot size (optional)" inputMode="decimal" value={lot} onChange={(e) => setLot(e.target.value)} />
            <Input placeholder="Unlock price (CR)" inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{tier.label} · cap {tier.maxUnlockCost} CR (min {MANUAL_SIGNAL_MIN_COST})</span>
            <span className="tabular-nums">{rr ? `R:R 1:${rr}` : "R:R —"}</span>
          </div>

          <Chips
            label="Entry window"
            options={ENTRY_WINDOW_CHOICES.map((m) => `${m} min`)}
            value={`${entryWindow} min`}
            onChange={(v) => setEntryWindow(Number(v.replace(/\D/g, "")) as EntryWindowChoice)}
          />
          <p className="text-[11px] text-muted-foreground">
            After this window the card shows “Entry window closed — do not enter”. Mark the result
            (Win / Loss / BE) before the review deadline, or it is flagged Unresolved on your track record.
          </p>


          <Input placeholder="Note to viewers (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} />

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <Button variant="outline" className="w-full" onClick={() => fileRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" /> {file ? file.name : "Attach chart screenshot (optional)"}
          </Button>
          <p className="text-[11px] text-muted-foreground">
            Without a chart, NjikoAI can't verify structure — the gates publish as unverified.
          </p>

          <Button variant="hero" className="w-full" disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />}
            Grade & post signal
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Chips({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            onClick={() => onChange(o)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[11px] font-bold transition",
              value === o
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border/60 bg-card text-muted-foreground",
            )}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}