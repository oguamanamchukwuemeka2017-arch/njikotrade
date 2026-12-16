import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ImageOff, Loader2, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getTradeEvidenceUrl } from "@/lib/settlement.functions";
import { OUTCOME_PLATFORM_LABELS, type OutcomePlatform } from "@/lib/trade-outcomes";

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.5;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))));
}

function touchDistance(t1: React.Touch, t2: React.Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

/**
 * Full-screen mobile/desktop viewer for private trade-outcome evidence screenshots.
 * Loads short-lived signed URLs via `getTradeEvidenceUrl` (never accepts raw paths),
 * supports pinch-to-zoom, zoom controls, drag panning, and clean close back to post.
 */
export function TradeEvidenceViewer({
  tradeId,
  pair,
  timeframe,
  badgeLabel,
  platform,
  isVerified,
  didNotTake = false,
  fetchEvidenceUrl,
  open,
  onOpenChange,
}: {
  tradeId: string;
  pair: string;
  timeframe: string;
  badgeLabel: string;
  platform: OutcomePlatform | null;
  isVerified: boolean;
  didNotTake?: boolean;
  fetchEvidenceUrl?: (
    tradeId: string,
  ) => Promise<
    | { ok: true; url: string; expiresIn: number }
    | { ok: false; reason: string }
  >;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [errorReason, setErrorReason] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const pinchRef = useRef<{ startDist: number; startScale: number } | null>(null);

  const resetTransform = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const loadEvidence = useCallback(async () => {
    setStatus("loading");
    setErrorReason(null);
    try {
      const res = fetchEvidenceUrl
        ? await fetchEvidenceUrl(tradeId)
        : await getTradeEvidenceUrl({ data: { tradeId } });
      if (!res.ok) {
        setSignedUrl(null);
        setErrorReason(res.reason || "Trade evidence is currently unavailable.");
        setStatus("error");
        return;
      }
      setSignedUrl(res.url);
      setStatus("ready");
    } catch (err) {
      setSignedUrl(null);
      setErrorReason(err instanceof Error ? err.message : "Could not load trade evidence.");
      setStatus("error");
    }
  }, [fetchEvidenceUrl, tradeId]);

  useEffect(() => {
    if (!open) {
      resetTransform();
      setSignedUrl(null);
      setStatus("idle");
      setErrorReason(null);
      return;
    }
    void loadEvidence();
  }, [open, loadEvidence, resetTransform]);

  const handleZoomIn = () => setScale((s) => clampScale(s + ZOOM_STEP));
  const handleZoomOut = () => {
    setScale((s) => {
      const next = clampScale(s - ZOOM_STEP);
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scale <= 1) return;
    if (e.pointerType === "touch") return; // Touch pinch + pan handled via touch events.
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, origX: offset.x, origY: offset.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || scale <= 1) return;
    setOffset({
      x: dragStartRef.current.origX + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.origY + (e.clientY - dragStartRef.current.y),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      pinchRef.current = {
        startDist: touchDistance(e.touches[0], e.touches[1]),
        startScale: scale,
      };
      dragStartRef.current = null;
      return;
    }
    if (e.touches.length === 1 && scale > 1) {
      dragStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        origX: offset.x,
        origY: offset.y,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchRef.current && pinchRef.current.startDist > 0) {
      const dist = touchDistance(e.touches[0], e.touches[1]);
      const nextScale = clampScale(pinchRef.current.startScale * (dist / pinchRef.current.startDist));
      setScale(nextScale);
      if (nextScale <= 1) setOffset({ x: 0, y: 0 });
      return;
    }
    if (e.touches.length === 1 && dragStartRef.current && scale > 1) {
      setOffset({
        x: dragStartRef.current.origX + (e.touches[0].clientX - dragStartRef.current.x),
        y: dragStartRef.current.origY + (e.touches[0].clientY - dragStartRef.current.y),
      });
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current = null;
    dragStartRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setScale((s) => {
      const next = clampScale(s + delta);
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-label={`Trade evidence for ${pair}`}
        className="flex h-[92dvh] max-h-[92dvh] w-[96vw] max-w-4xl flex-col gap-2 overflow-hidden border-border/70 bg-card p-3 sm:p-4"
      >
        <DialogHeader className="shrink-0 pr-8 text-left">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="text-sm font-black tracking-tight sm:text-base">
              Trade Evidence · {pair} {timeframe}
            </DialogTitle>
            <span className="rounded-full border border-border/70 bg-secondary px-2 py-0.5 text-[10px] font-bold">
              {badgeLabel}
            </span>
            {platform && (
              <span className="rounded-full border border-border/60 bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {OUTCOME_PLATFORM_LABELS[platform]}
              </span>
            )}
          </div>
          <DialogDescription className="text-[11px] text-muted-foreground">
            {isVerified
              ? "Verified outcome screenshot"
              : didNotTake
                ? "Didn't Take Trade evidence · unverified & separate from leaderboard metrics"
                : "User-reported outcome evidence · not automatically verified"}
          </DialogDescription>
        </DialogHeader>

        {/* Zoom & pan toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/70 px-2.5 py-1.5">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="Zoom out"
              disabled={status !== "ready" || scale <= MIN_SCALE}
              onClick={handleZoomOut}
              className="h-8 px-2"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <span className="min-w-12 text-center text-[11px] font-bold tabular-nums text-muted-foreground">
              {Math.round(scale * 100)}%
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="Zoom in"
              disabled={status !== "ready" || scale >= MAX_SCALE}
              onClick={handleZoomIn}
              className="h-8 px-2"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Reset zoom"
              disabled={status !== "ready" || (scale === 1 && offset.x === 0 && offset.y === 0)}
              onClick={resetTransform}
              className="h-8 gap-1 px-2 text-[11px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden items-center gap-1 text-[10px] text-muted-foreground sm:inline-flex">
              <Maximize2 className="h-3 w-3" />
              Pinch, scroll, or drag when zoomed
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label="Close evidence viewer"
              onClick={() => onOpenChange(false)}
              className="h-8 gap-1 px-2.5 text-[11px] font-bold"
            >
              <X className="h-3.5 w-3.5" />
              Close
            </Button>
          </div>
        </div>

        {/* Viewport canvas */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onWheel={handleWheel}
          className={`relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden rounded-xl border border-border/60 bg-background/90 touch-none ${
            scale > 1 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
          }`}
        >
          {status === "loading" && (
            <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span>Loading trade evidence…</span>
            </div>
          )}

          {status === "error" && (
            <div className="flex max-w-xs flex-col items-center gap-2 p-4 text-center">
              <ImageOff className="h-7 w-7 text-muted-foreground" />
              <p className="text-xs font-semibold text-foreground">Evidence unavailable</p>
              <p className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warning" />
                {errorReason ?? "Trade evidence could not be loaded."}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadEvidence()}>
                Try again
              </Button>
            </div>
          )}

          {status === "ready" && signedUrl && (
            <img
              src={signedUrl}
              alt={`${pair} ${timeframe} trade evidence screenshot`}
              draggable={false}
              onError={() => {
                setStatus("error");
                setErrorReason("The evidence screenshot expired or could not be displayed.");
              }}
              style={{
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
                transformOrigin: "center center",
              }}
              className="max-h-full max-w-full object-contain transition-transform duration-75"
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
