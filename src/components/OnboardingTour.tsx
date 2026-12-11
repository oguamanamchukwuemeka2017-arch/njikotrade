import { useEffect, useState } from "react";
import { Home, LineChart, Trophy, Wallet, PlayCircle, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSession } from "@/lib/session";

const STORAGE_KEY = "njiko_tour_done";

const steps = [
  { icon: Home, title: "Feed", text: "See setups other traders have shared and graded." },
  { icon: LineChart, title: "Scan", text: "Upload your chart and get it graded by the AI in seconds." },
  { icon: Trophy, title: "Ranks", text: "Follow the top-performing traders ranked by results." },
  { icon: Wallet, title: "Wallet", text: "Your credits live here — top up and track every spend." },
  { icon: PlayCircle, title: "Videos", text: "Watch quick YouTube tutorials on scanning, gates and setup." },
  { icon: User, title: "Profile", text: "Your journal, stats and settings all in one place." },
];

export function OnboardingTour() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!session) return;
    try {
      if (window.localStorage.getItem(STORAGE_KEY) !== "1") setOpen(true);
    } catch {
      /* ignore */
    }
  }, [session]);

  const finish = () => {
    setOpen(false);
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      /* ignore */
    }
  };

  if (!open) return null;
  const s = steps[step];
  const Icon = s.icon;

  return (
    <div className="fixed inset-0 z-[60] grid place-items-end bg-background/80 p-4 backdrop-blur-sm sm:place-items-center">
      <div className="w-full max-w-md rounded-3xl border border-border/60 bg-card p-5 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-primary/15 text-primary">
            <Icon className="h-5 w-5" />
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Step {step + 1} of {steps.length}
            </div>
            <div className="text-lg font-black tracking-tight">{s.title}</div>
          </div>
          <button
            onClick={finish}
            className="ml-auto text-[11px] font-semibold text-muted-foreground hover:text-foreground"
          >
            Skip tour
          </button>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{s.text}</p>
        <div className="mt-4 flex items-center gap-1.5">
          {steps.map((_, i) => (
            <span
              key={i}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i <= step ? "bg-primary" : "bg-border",
              )}
            />
          ))}
        </div>
        <Button
          variant="hero"
          size="lg"
          className="mt-4 w-full"
          onClick={() => (step === steps.length - 1 ? finish() : setStep((v) => v + 1))}
        >
          {step === steps.length - 1 ? "Start trading" : "Next"}
        </Button>
      </div>
    </div>
  );
}