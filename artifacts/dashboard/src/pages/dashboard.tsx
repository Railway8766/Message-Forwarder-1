import { useMemo, useState, useEffect, useCallback } from "react";
import { useGetPipelineStatus, getGetPipelineStatusQueryKey, useStartPipeline, useStopPipeline, useClearBuffer, useListActivity, getListActivityQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Play, Square, Trash2, Activity, Database, Zap, Terminal, Clock, ListOrdered, SkipForward, XCircle, AlertCircle, Copy, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { Spinner } from "@/components/ui/spinner";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
const apiUrl = (p: string) => `${BASE}/api${p}`;

interface SessionStatus {
  queueLength: number;
  queuedBatchIds: number[];
  sessionStartedAt: number | null;
  sessionDurationSec: number | null;
  sessionEndsAt: number | null;
  remainingSec: number | null;
  couponsPerSecond: number;
  sessionCooldownSec: number;
  filesPerSession: number;
}

function formatDuration(sec: number): string {
  if (sec <= 0) return "0s";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function SessionQueueWidget() {
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [clearing, setClearing] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/admin/session-status"));
      if (r.ok) {
        const d: SessionStatus = await r.json();
        setStatus(d);
        setCountdown(d.remainingSec);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { fetchStatus(); }, [fetchStatus]);

  // Poll every 15s for status refresh
  useEffect(() => {
    const interval = setInterval(fetchStatus, 15_000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  // Client-side countdown tick
  useEffect(() => {
    if (countdown === null || countdown <= 0) return;
    const t = setInterval(() => {
      setCountdown((c) => {
        if (c === null || c <= 1) {
          clearInterval(t);
          fetchStatus(); // refresh when timer hits 0
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [countdown, fetchStatus]);

  const skip = async () => {
    setSkipping(true);
    try {
      await fetch(apiUrl("/admin/session-skip"), { method: "POST" });
      await fetchStatus();
      toast({ title: "Timer skipped", description: "Sending next queued batch now." });
    } catch { toast({ title: "Skip failed", variant: "destructive" }); }
    finally { setSkipping(false); }
  };

  const clearQ = async () => {
    setClearing(true);
    try {
      await fetch(apiUrl("/admin/session-clear-queue"), { method: "POST" });
      await fetchStatus();
      toast({ title: "Queue cleared" });
    } catch { toast({ title: "Clear failed", variant: "destructive" }); }
    finally { setClearing(false); }
  };

  const sessionActive = countdown !== null && countdown > 0;
  const queueLen = status?.queueLength ?? 0;

  return (
    <Card className="bg-card/50 border-border/50">
      <CardHeader className="pb-3 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-widest flex items-center gap-2">
          <Clock className="w-4 h-4 text-primary" /> Send Queue
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Session countdown */}
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground uppercase tracking-widest">Next Send In</p>
            {sessionActive ? (
              <div className="space-y-2">
                <p className="text-3xl font-bold font-mono text-primary">
                  {formatDuration(countdown!)}
                </p>
                <div className="w-full bg-muted/30 h-1">
                  <div
                    className="bg-primary h-1 transition-all duration-1000"
                    style={{
                      width: status?.sessionDurationSec
                        ? `${Math.max(0, Math.min(100, ((status.sessionDurationSec - (countdown ?? 0)) / status.sessionDurationSec) * 100))}%`
                        : "0%"
                    }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  Est. total: {status?.sessionDurationSec ? formatDuration(status.sessionDurationSec) : "—"}
                </p>
              </div>
            ) : (
              <p className="text-2xl font-bold font-mono text-muted-foreground">
                {queueLen > 0 ? "Sending…" : "Idle"}
              </p>
            )}
          </div>

          {/* Queue depth */}
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground uppercase tracking-widest">Queued Batches</p>
            <div className="flex items-end gap-2">
              <span className="text-3xl font-bold font-mono">{queueLen}</span>
              <ListOrdered className="w-5 h-5 text-primary/30 mb-1" />
            </div>
            {status && (
              <p className="text-xs text-muted-foreground">
                {status.filesPerSession} file(s) per session ·{" "}
                {status.couponsPerSecond}/s · {status.sessionCooldownSec}s cooldown
              </p>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-col gap-2 justify-center">
            <Button
              size="sm"
              variant="outline"
              className="text-xs rounded-none uppercase tracking-wider"
              onClick={skip}
              disabled={skipping || (!sessionActive && queueLen === 0)}
            >
              {skipping ? <Spinner className="mr-1.5" /> : <SkipForward className="w-3 h-3 mr-1.5" />}
              Send Next Now
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs rounded-none text-muted-foreground hover:text-destructive"
              onClick={clearQ}
              disabled={clearing || queueLen === 0}
            >
              {clearing ? <Spinner className="mr-1.5" /> : <XCircle className="w-3 h-3 mr-1.5" />}
              Clear Queue ({queueLen})
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Hits Panel ────────────────────────────────────────────────────────────────

interface Hit {
  id: number;
  rawMessage: string;
  extractedLines: string; // JSON
  sourceMessageId: number | null;
  dismissed: string;
  createdAt: string;
}

function HitsPanel() {
  const [hits, setHits] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const fetchHits = useCallback(async () => {
    try {
      setLoading(true);
      const r = await fetch(apiUrl("/hits"));
      if (r.ok) setHits(await r.json());
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchHits(); }, [fetchHits]);
  useEffect(() => {
    const t = setInterval(fetchHits, 10_000);
    return () => clearInterval(t);
  }, [fetchHits]);

  const dismiss = async (id: number) => {
    await fetch(apiUrl(`/hits/${id}/dismiss`), { method: "POST" });
    setHits((prev) => prev.map((h) => h.id === id ? { ...h, dismissed: "yes" } : h));
  };

  const del = async (id: number) => {
    await fetch(apiUrl(`/hits/${id}`), { method: "DELETE" });
    setHits((prev) => prev.filter((h) => h.id !== id));
  };

  const copyText = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => toast({ title: "Copied to clipboard" }),
      () => toast({ title: "Copy failed", variant: "destructive" })
    );
  };

  const active = hits.filter((h) => h.dismissed !== "yes");
  const dismissed = hits.filter((h) => h.dismissed === "yes");

  return (
    <Card className={`border ${active.length > 0 ? "border-orange-500/60 bg-orange-950/10" : "border-border/50 bg-card/50"}`}>
      <CardHeader className="pb-3 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-widest flex items-center gap-2">
          <AlertCircle className={`w-4 h-4 ${active.length > 0 ? "text-orange-400 animate-pulse" : "text-muted-foreground"}`} />
          Hit Detector — CHARGED
          {active.length > 0 && (
            <Badge className="ml-1 bg-orange-500 text-white text-xs font-bold px-2">
              {active.length} NEW
            </Badge>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-xs text-muted-foreground"
            onClick={fetchHits}
            disabled={loading}
          >
            {loading ? <Spinner /> : <RefreshCw className="w-3 h-3" />}
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-4 space-y-3">
        {active.length === 0 && dismissed.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-4">
            No CHARGED hits detected yet. Pipeline will alert here automatically.
          </p>
        )}

        {/* Active hits */}
        {active.map((hit) => {
          const lines: string[] = (() => { try { return JSON.parse(hit.extractedLines); } catch { return []; } })();
          const isOpen = expanded[hit.id] ?? true;
          return (
            <div key={hit.id} className="border border-orange-500/40 bg-orange-950/20 rounded-sm p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                  <span className="text-xs font-bold text-orange-300 uppercase tracking-wider">
                    Hit #{hit.id}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {format(new Date(hit.createdAt), "MMM d HH:mm:ss")}
                  </span>
                  {hit.sourceMessageId && (
                    <span className="text-xs text-muted-foreground">msg#{hit.sourceMessageId}</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() => setExpanded((p) => ({ ...p, [hit.id]: !isOpen }))}
                  >
                    {isOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs"
                    onClick={() => copyText(hit.rawMessage)}
                  >
                    <Copy className="w-3 h-3 mr-1" /> Copy
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() => dismiss(hit.id)}
                  >
                    Dismiss
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-xs text-red-400 hover:text-red-300"
                    onClick={() => del(hit.id)}
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              </div>

              {isOpen && (
                <>
                  {/* Full raw message */}
                  <div className="bg-black/40 rounded-sm p-2">
                    <pre className="text-xs text-green-300 whitespace-pre-wrap break-all leading-relaxed max-h-40 overflow-y-auto">
                      {hit.rawMessage}
                    </pre>
                  </div>

                  {/* Extracted digit lines */}
                  {lines.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground uppercase tracking-wider">
                        Extracted Data Lines ({lines.length})
                      </p>
                      {lines.map((l, i) => (
                        <div key={i} className="flex items-center gap-2 group">
                          <code className="text-xs text-yellow-300 bg-black/30 px-2 py-0.5 rounded-sm flex-1 break-all font-mono">
                            {l}
                          </code>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-5 px-1.5 opacity-0 group-hover:opacity-100 transition-opacity"
                            onClick={() => copyText(l)}
                          >
                            <Copy className="w-2.5 h-2.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}

        {/* Dismissed count */}
        {dismissed.length > 0 && (
          <p className="text-xs text-muted-foreground text-center pt-1">
            {dismissed.length} dismissed hit(s) hidden
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function Dashboard() {
  const { data: status } = useGetPipelineStatus({ query: { refetchInterval: 3000, queryKey: getGetPipelineStatusQueryKey() } });
  const { data: activities } = useListActivity({ limit: 50 }, { query: { refetchInterval: 3000, queryKey: getListActivityQueryKey({ limit: 50 }) } });
  
  const startPipeline = useStartPipeline();
  const stopPipeline = useStopPipeline();
  const clearBuffer = useClearBuffer();

  const handleStart = () => {
    startPipeline.mutate(undefined, {
      onSuccess: () => toast({ title: "Pipeline initialized", description: "Engine is starting." }),
      onError: (err: any) => toast({ title: "Startup failed", description: err.message, variant: "destructive" })
    });
  };

  const handleStop = () => {
    stopPipeline.mutate(undefined, {
      onSuccess: () => toast({ title: "Pipeline halted", description: "Engine stopped gracefully." }),
      onError: (err: any) => toast({ title: "Stop failed", description: err.message, variant: "destructive" })
    });
  };

  const handleClear = () => {
    clearBuffer.mutate(undefined, {
      onSuccess: () => toast({ title: "Buffer purged", description: "Current batch buffer cleared." }),
      onError: (err: any) => toast({ title: "Clear failed", description: err.message, variant: "destructive" })
    });
  };

  const progressPercent = status ? Math.min(100, Math.round((status.lineCount / (status.batchTarget || 1)) * 100)) : 0;

  const getActivityColor = (type: string) => {
    switch (type) {
      case "extract": return "text-blue-400";
      case "generate": return "text-green-400";
      case "batch_complete": return "text-yellow-400";
      case "session": return "text-purple-400";
      case "queue": return "text-cyan-400";
      case "hit": return "text-orange-400 font-bold";
      case "recapture": return "text-teal-400";
      case "error": return "text-red-400";
      default: return "text-muted-foreground";
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 font-mono">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase flex items-center gap-2">
            <Terminal className="w-6 h-6 text-primary" />
            Control Room
          </h1>
          <p className="text-sm text-muted-foreground">Real-time telemetry and pipeline execution</p>
        </div>

        <div className="flex gap-2">
          {status?.running ? (
            <Button 
              variant="destructive" 
              onClick={handleStop}
              disabled={stopPipeline.isPending}
              className="uppercase tracking-wider font-bold"
              data-testid="button-stop-pipeline"
            >
              <Square className="w-4 h-4 mr-2" fill="currentColor" /> Stop
            </Button>
          ) : (
            <Button 
              onClick={handleStart}
              disabled={startPipeline.isPending}
              className="bg-primary hover:bg-primary/90 text-primary-foreground uppercase tracking-wider font-bold"
              data-testid="button-start-pipeline"
            >
              <Play className="w-4 h-4 mr-2" fill="currentColor" /> Start
            </Button>
          )}
          <Button 
            variant="outline" 
            onClick={handleClear}
            disabled={clearBuffer.isPending}
            className="uppercase tracking-wider border-border/50 hover:bg-destructive/10 hover:text-destructive"
            data-testid="button-clear-buffer"
          >
            <Trash2 className="w-4 h-4 mr-2" /> Purge Buffer
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Engine Status</p>
                <div className="flex items-center gap-2">
                  <div className={`w-2 h-2 rounded-full ${status?.running ? "bg-green-500 animate-pulse" : "bg-muted"}`} />
                  <span className="text-2xl font-bold uppercase">{status?.running ? "Online" : "Offline"}</span>
                </div>
              </div>
              <Activity className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Active Batch</p>
                <div className="flex items-end gap-2">
                  <span className="text-2xl font-bold">{status?.lineCount || 0}</span>
                  <span className="text-sm text-muted-foreground mb-1">/ {status?.batchTarget || 400}</span>
                </div>
              </div>
              <Database className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Pending Strings</p>
                <div className="flex items-center gap-2">
                  <span className="text-2xl font-bold">{status?.pendingStrings || 0}</span>
                </div>
              </div>
              <Zap className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="bg-card/50 border-border/50">
        <CardHeader className="pb-3 border-b border-border/20">
          <CardTitle className="text-sm uppercase tracking-widest text-muted-foreground flex justify-between">
            <span>Batch Progress</span>
            <span>{progressPercent}%</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <Progress value={progressPercent} className="h-2 rounded-none bg-muted/30" data-testid="progress-batch" />
        </CardContent>
      </Card>

      {/* Session queue widget */}
      <SessionQueueWidget />

      {/* CHARGED hit detector */}
      <HitsPanel />

      <Card className="bg-[#05090c] border-border/30 overflow-hidden">
        <CardHeader className="border-b border-border/20 bg-card/30">
          <CardTitle className="text-sm uppercase tracking-widest flex items-center gap-2">
            <Terminal className="w-4 h-4" /> Live Telemetry
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <ScrollArea className="h-[400px]">
            <div className="p-4 space-y-1">
              {!activities?.length && (
                <div className="text-muted-foreground text-sm p-4 text-center">No telemetry data available.</div>
              )}
              {activities?.map((entry) => (
                <div key={entry.id} className="text-xs flex items-start gap-4 py-1.5 hover:bg-white/5 px-2 rounded-sm transition-colors group" data-testid={`activity-${entry.id}`}>
                  <span className="text-muted-foreground/50 shrink-0 w-24">
                    {format(new Date(entry.createdAt), "HH:mm:ss.SSS")}
                  </span>
                  <span className={`shrink-0 w-28 uppercase ${getActivityColor(entry.type)}`}>
                    [{entry.type}]
                  </span>
                  <span className="text-foreground/90 group-hover:text-foreground">
                    {entry.message}
                  </span>
                </div>
              ))}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>
    </div>
  );
}
