import { useEffect, useState, useCallback } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient, useMutation } from "@tanstack/react-query";
import {
  useGetPipelineConfig,
  useUpdatePipelineConfig,
  useListSourceChannels,
  useAddSourceChannel,
  useDeleteSourceChannel,
  getListSourceChannelsQueryKey,
  resetAllData,
} from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/hooks/use-toast";
import { Settings2, Save, Plus, Trash2, Radio, AlertTriangle, GitBranch, ChevronRight, RefreshCw, Play, RotateCcw, Clock, Info, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
const apiUrl = (path: string) => `${BASE}/api${path}`;

const configSchema = z.object({
  generatorBot: z.string().min(1, "Generator bot is required"),
  destinationBot: z.string().min(1, "Destination bot is required"),
  batchSize: z.coerce.number().min(10, "Minimum batch size is 10").max(10000, "Maximum batch size is 10000"),
  lineFilter: z.string().min(1, "Line filter pattern is required"),
  genDelaySec: z.coerce.number().min(1, "Minimum 1 second").max(300, "Maximum 300 seconds"),
  sendBatchToBot: z.boolean().default(true),
  autoQueueChecker: z.boolean().default(true),
  validatorBot: z.string().default(""),
  validatorPrefix: z.string().default(""),
  validatorDelaySec: z.coerce.number().min(1).max(300).default(5),
  recheckBot: z.string().default(""),
  recheckDelaySec: z.coerce.number().min(1).max(300).default(10),
});

const channelSchema = z.object({
  channelId: z.string().min(1, "Channel @username or ID is required"),
  label: z.string().optional(),
});

interface NavConfig {
  clickPath: number[];
  pathLabels: string[];
  filesPerNav: number;
}

interface ScannedButton {
  text: string;
  index: number;
}

// ── Session Queue Config card ──────────────────────────────────────────────────

function SessionQueueConfig() {
  const [couponsPerSecond, setCouponsPerSecond] = useState(1.0);
  const [sessionCooldownSec, setSessionCooldownSec] = useState(120);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [batchSizeHint, setBatchSizeHint] = useState(500);

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/admin/session-status"));
      if (r.ok) {
        const d = await r.json();
        setCouponsPerSecond(d.couponsPerSecond ?? 1.0);
        setSessionCooldownSec(d.sessionCooldownSec ?? 120);
      }
    } catch { /* ignore */ }
    try {
      const r2 = await fetch(apiUrl("/pipeline/config"));
      if (r2.ok) {
        const c = await r2.json();
        setBatchSizeHint(c.batchSize ?? 500);
      }
    } catch { /* ignore */ }
    setLoaded(true);
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const r = await fetch(apiUrl("/admin/session-config"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ couponsPerSecond, sessionCooldownSec }),
      });
      if (!r.ok) throw new Error("Save failed");
      toast({ title: "Session settings saved" });
    } catch (e) {
      toast({ title: "Save failed", description: String(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  // Estimate session duration based on current values
  const checkSec = Math.ceil(batchSizeHint / Math.max(0.01, couponsPerSecond));
  const totalSec = checkSec + sessionCooldownSec;
  const fmtDur = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}h ${m}m ${rem}s`;
    if (m > 0) return `${m}m ${rem}s`;
    return `${rem}s`;
  };

  return (
    <Card className="bg-card/50 border-border/50">
      <CardHeader className="border-b border-border/20 bg-muted/10">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-primary" />
          <CardTitle className="uppercase text-sm tracking-widest">Session Queue Timing</CardTitle>
        </div>
        <CardDescription className="text-xs">
          Controls how long the pipeline waits between sending file batches to the receiver bot.
          After each send, it waits for the coupon check to complete (estimated from batch size ÷ speed),
          then adds a cooldown before sending the next queued batch.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-5 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="text-xs uppercase text-muted-foreground tracking-wider block">
              Coupon Check Speed
            </label>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0.1}
                step={0.1}
                value={couponsPerSecond}
                onChange={(e) => setCouponsPerSecond(parseFloat(e.target.value) || 1)}
                className="w-28 font-mono bg-background/50 rounded-none border-border/50"
                disabled={!loaded}
              />
              <span className="text-xs text-muted-foreground">coupons / second</span>
            </div>
            <p className="text-xs text-muted-foreground">
              How fast the receiver bot processes each coupon line.
              At {couponsPerSecond}/s, {batchSizeHint} lines takes ~{fmtDur(checkSec)}.
            </p>
          </div>

          <div className="space-y-2">
            <label className="text-xs uppercase text-muted-foreground tracking-wider block">
              Cooldown After Session
            </label>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0}
                step={10}
                value={sessionCooldownSec}
                onChange={(e) => setSessionCooldownSec(parseInt(e.target.value) || 0)}
                className="w-28 font-mono bg-background/50 rounded-none border-border/50"
                disabled={!loaded}
              />
              <span className="text-xs text-muted-foreground">seconds</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Extra wait after the estimated check time before the next batch sends.
              Default 120 s (2 min).
            </p>
          </div>
        </div>

        {/* Estimation summary */}
        <div className="bg-muted/10 border border-border/30 px-4 py-3 flex items-start gap-3">
          <Info className="w-4 h-4 text-primary mt-0.5 shrink-0" />
          <div className="space-y-1 text-xs text-muted-foreground">
            <p>
              With current settings and a batch size of{" "}
              <span className="text-foreground font-mono">{batchSizeHint}</span> lines:
            </p>
            <ul className="list-disc list-inside space-y-0.5 pl-1">
              <li>
                Check time:{" "}
                <span className="text-foreground font-mono">{batchSizeHint} ÷ {couponsPerSecond}/s = {fmtDur(checkSec)}</span>
              </li>
              <li>
                Cooldown:{" "}
                <span className="text-foreground font-mono">{fmtDur(sessionCooldownSec)}</span>
              </li>
              <li>
                Total session gap:{" "}
                <span className="text-foreground font-mono font-semibold">{fmtDur(totalSec)}</span>{" "}
                between batches
              </li>
            </ul>
            <p className="pt-1 text-muted-foreground/70">
              The pipeline continues accumulating new coupons while the timer counts down —
              nothing is blocked.
            </p>
          </div>
        </div>

        <div className="flex justify-end pt-1">
          <Button
            size="sm"
            className="uppercase tracking-wider font-bold rounded-none"
            onClick={save}
            disabled={saving || !loaded}
          >
            {saving ? <Spinner className="mr-2" /> : <Save className="w-3 h-3 mr-2" />}
            Save Timing
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Re-capture Keywords config ─────────────────────────────────────────────────

function RecaptureKeywordsConfig() {
  const [keywords, setKeywords] = useState<string[]>([]);
  const [newKw, setNewKw] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<{ scanned: number; captured: number } | null>(null);

  const fetchKeywords = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(apiUrl("/admin/recapture-keywords"));
      if (r.ok) {
        const d = await r.json();
        setKeywords(d.keywords ?? []);
      }
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchKeywords(); }, [fetchKeywords]);

  const save = async (kws: string[]) => {
    setSaving(true);
    try {
      const r = await fetch(apiUrl("/admin/recapture-keywords"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: kws }),
      });
      if (r.ok) toast({ title: "Keywords saved" });
      else toast({ title: "Save failed", variant: "destructive" });
    } catch {
      toast({ title: "Save failed", variant: "destructive" });
    } finally { setSaving(false); }
  };

  const addKeyword = () => {
    const kw = newKw.trim();
    if (!kw || keywords.includes(kw)) { setNewKw(""); return; }
    const updated = [...keywords, kw];
    setKeywords(updated);
    setNewKw("");
    save(updated);
  };

  const removeKeyword = (kw: string) => {
    const updated = keywords.filter((k) => k !== kw);
    setKeywords(updated);
    save(updated);
  };

  const scanOldFiles = async () => {
    if (keywords.length === 0) {
      toast({ title: "No keywords set", description: "Add at least one keyword first.", variant: "destructive" });
      return;
    }
    setScanning(true);
    setScanResult(null);
    try {
      const r = await fetch(apiUrl("/admin/scan-bot-files"), { method: "POST" });
      const d = await r.json();
      if (r.ok) {
        setScanResult({ scanned: d.scanned, captured: d.captured });
        toast({ title: `Scan complete`, description: `${d.scanned} file(s) scanned, ~${d.captured} line(s) recaptured.` });
      } else {
        toast({ title: "Scan failed", description: d.error, variant: "destructive" });
      }
    } catch (e) {
      toast({ title: "Scan failed", description: String(e), variant: "destructive" });
    } finally { setScanning(false); }
  };

  return (
    <Card className="rounded-none border-border/50">
      <CardHeader className="pb-3 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-wider flex items-center gap-2">
          <Search className="w-4 h-4 text-teal-400" />
          File Re-capture Keywords
        </CardTitle>
        <CardDescription className="text-xs text-muted-foreground">
          When @shiroonirobot sends back a file, lines containing these keywords will have their digit+pipe
          data extracted and queued as a new batch. Keyword matching is case-insensitive.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner /> Loading…</div>
        ) : (
          <>
            {/* Current keywords */}
            <div className="space-y-2">
              {keywords.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No keywords configured yet.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {keywords.map((kw) => (
                    <Badge
                      key={kw}
                      variant="secondary"
                      className="font-mono text-xs gap-1.5 pr-1 rounded-sm"
                    >
                      {kw}
                      <button
                        onClick={() => removeKeyword(kw)}
                        className="ml-0.5 hover:text-destructive transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {/* Add new keyword */}
            <div className="flex gap-2">
              <Input
                className="font-mono bg-background/50 rounded-none border-border/50 text-sm h-9 flex-1"
                placeholder='e.g. "rate limit"'
                value={newKw}
                onChange={(e) => setNewKw(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addKeyword()}
              />
              <Button
                size="sm"
                variant="outline"
                className="rounded-none uppercase tracking-wider text-xs h-9"
                onClick={addKeyword}
                disabled={saving || !newKw.trim()}
              >
                {saving ? <Spinner className="mr-1" /> : <Plus className="w-3 h-3 mr-1" />}
                Add
              </Button>
            </div>

            {/* Scan old files */}
            <div className="pt-2 border-t border-border/20 space-y-2">
              <p className="text-xs text-muted-foreground">
                Scan all historical files already received from the destination bot and re-capture matching lines.
              </p>
              <div className="flex items-center gap-3">
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-none uppercase tracking-wider text-xs"
                  onClick={scanOldFiles}
                  disabled={scanning}
                >
                  {scanning ? <Spinner className="mr-2" /> : <Search className="w-3 h-3 mr-2" />}
                  {scanning ? "Scanning old files…" : "Scan Old Bot Files"}
                </Button>
                {scanResult && (
                  <span className="text-xs text-teal-400 font-mono">
                    ✓ {scanResult.scanned} file(s) · ~{scanResult.captured} line(s) recaptured
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ── Bot Menu Navigator card ────────────────────────────────────────────────────

function BotMenuNavigator() {
  const [navConfig, setNavConfig] = useState<NavConfig>({ clickPath: [], pathLabels: [], filesPerNav: 2 });
  const [configuring, setConfiguring] = useState(false);
  const [buildPath, setBuildPath] = useState<number[]>([]);
  const [buildLabels, setBuildLabels] = useState<string[]>([]);
  const [levelButtons, setLevelButtons] = useState<ScannedButton[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [filesPerNav, setFilesPerNav] = useState(2);

  const loadConfig = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/admin/nav-config"));
      if (r.ok) {
        const d: NavConfig = await r.json();
        setNavConfig(d);
        setFilesPerNav(d.filesPerNav);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadConfig(); }, [loadConfig]);

  const scanLevel = useCallback(async (path: number[]) => {
    setScanning(true);
    setLevelButtons(null);
    try {
      const r = await fetch(apiUrl("/admin/nav-scan"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        toast({ title: "Scan failed", description: (err as any).error ?? "Unknown error", variant: "destructive" });
        return;
      }
      const d: { buttons: ScannedButton[]; level: number } = await r.json();
      setLevelButtons(d.buttons);
    } catch (e) {
      toast({ title: "Scan failed", description: String(e), variant: "destructive" });
    } finally {
      setScanning(false);
    }
  }, []);

  const startConfiguring = () => {
    setBuildPath([]);
    setBuildLabels([]);
    setLevelButtons(null);
    setConfiguring(true);
    scanLevel([]);
  };

  const cancelConfiguring = () => {
    setConfiguring(false);
    setLevelButtons(null);
    setBuildPath([]);
    setBuildLabels([]);
  };

  const selectButton = (btn: ScannedButton) => {
    const newPath = [...buildPath, btn.index];
    const newLabels = [...buildLabels, btn.text];
    setBuildPath(newPath);
    setBuildLabels(newLabels);
    setLevelButtons(null);
    scanLevel(newPath);
  };

  const undoLast = () => {
    const newPath = buildPath.slice(0, -1);
    const newLabels = buildLabels.slice(0, -1);
    setBuildPath(newPath);
    setBuildLabels(newLabels);
    setLevelButtons(null);
    scanLevel(newPath);
  };

  const endPathHere = () => {
    setLevelButtons(null);
  };

  const savePath = async () => {
    setSaving(true);
    try {
      const r = await fetch(apiUrl("/admin/nav-config"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clickPath: buildPath, pathLabels: buildLabels, filesPerNav }),
      });
      if (!r.ok) throw new Error("Save failed");
      setNavConfig({ clickPath: buildPath, pathLabels: buildLabels, filesPerNav });
      setConfiguring(false);
      setLevelButtons(null);
      toast({ title: "Path saved", description: `${buildPath.length} steps saved. Triggers every ${filesPerNav} file${filesPerNav !== 1 ? "s" : ""}.` });
    } catch (e) {
      toast({ title: "Save failed", description: String(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const updateFilesPerNav = async (n: number) => {
    setFilesPerNav(n);
    try {
      await fetch(apiUrl("/admin/nav-config"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clickPath: navConfig.clickPath, pathLabels: navConfig.pathLabels, filesPerNav: n }),
      });
    } catch { /* ignore */ }
  };

  const runNow = async () => {
    setRunning(true);
    try {
      const r = await fetch(apiUrl("/admin/nav-menu"), { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as any).error ?? "Unknown error");
      toast({ title: "Navigation complete", description: "Bot menu navigated successfully — coupons validated." });
    } catch (e) {
      toast({ title: "Navigation failed", description: String(e), variant: "destructive" });
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card className="bg-card/50 border-border/50">
      <CardHeader className="border-b border-border/20 bg-muted/10">
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-primary" />
          <CardTitle className="uppercase text-sm tracking-widest">Bot Menu Navigator</CardTitle>
        </div>
        <CardDescription className="text-xs">
          Configure the button sequence navigated automatically after files are sent to the receiver bot.
          Use "Configure Path" to scan the live bot menus and build your click path interactively.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">

        {/* Current saved path display */}
        <div className="space-y-2">
          <p className="text-xs uppercase text-muted-foreground tracking-wider">Current Path</p>
          {navConfig.clickPath.length === 0 ? (
            <p className="text-xs text-muted-foreground border border-dashed border-border/40 px-3 py-2">
              No path configured yet. Click "Configure Path" to set one.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-1 px-3 py-2 bg-background/40 border border-border/40 font-mono text-xs">
              <span className="text-muted-foreground">/start</span>
              {navConfig.pathLabels.length > 0
                ? navConfig.pathLabels.map((label, i) => (
                    <span key={i} className="flex items-center gap-1">
                      <ChevronRight className="w-3 h-3 text-muted-foreground/50" />
                      <span className="text-primary">{label}</span>
                    </span>
                  ))
                : navConfig.clickPath.map((idx, i) => (
                    <span key={i} className="flex items-center gap-1">
                      <ChevronRight className="w-3 h-3 text-muted-foreground/50" />
                      <span className="text-primary">Button {idx}</span>
                    </span>
                  ))}
            </div>
          )}

          <div className="flex items-center gap-3">
            <label className="text-xs text-muted-foreground uppercase tracking-wider whitespace-nowrap">
              Trigger every
            </label>
            <Input
              type="number"
              min={1}
              max={100}
              value={filesPerNav}
              onChange={(e) => updateFilesPerNav(Math.max(1, parseInt(e.target.value) || 1))}
              className="w-20 font-mono bg-background/50 rounded-none border-border/50 h-7 text-xs text-center"
            />
            <span className="text-xs text-muted-foreground">file(s) sent</span>
          </div>
        </div>

        {/* Action buttons (when not configuring) */}
        {!configuring && (
          <div className="flex gap-2 pt-1">
            <Button
              size="sm"
              variant="outline"
              className="uppercase tracking-wider text-xs rounded-none"
              onClick={startConfiguring}
            >
              <GitBranch className="w-3 h-3 mr-1.5" />
              Configure Path
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="uppercase tracking-wider text-xs rounded-none"
              onClick={runNow}
              disabled={running || navConfig.clickPath.length === 0}
            >
              {running ? <Spinner className="mr-1.5" /> : <Play className="w-3 h-3 mr-1.5" />}
              Run Now
            </Button>
          </div>
        )}

        {/* Interactive path builder wizard */}
        {configuring && (
          <div className="border border-border/40 bg-background/30 p-4 space-y-4">

            {/* Path built so far (breadcrumb) */}
            <div className="space-y-1">
              <p className="text-xs uppercase text-muted-foreground tracking-wider">Building path:</p>
              <div className="flex flex-wrap items-center gap-1 font-mono text-xs min-h-[1.75rem]">
                <span className="text-muted-foreground">/start</span>
                {buildLabels.map((label, i) => (
                  <span key={i} className="flex items-center gap-1">
                    <ChevronRight className="w-3 h-3 text-muted-foreground/50" />
                    <span className="text-emerald-400">{label}</span>
                  </span>
                ))}
                {(scanning || levelButtons !== null) && (
                  <span className="flex items-center gap-1">
                    <ChevronRight className="w-3 h-3 text-muted-foreground/50" />
                    <span className="text-muted-foreground animate-pulse">…</span>
                  </span>
                )}
              </div>
            </div>

            {/* Scanning indicator */}
            {scanning && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner />
                <span>Connecting to bot and scanning menu level {buildPath.length + 1}…</span>
              </div>
            )}

            {/* Available buttons at current level */}
            {!scanning && levelButtons !== null && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground uppercase tracking-wider">
                  Level {buildPath.length + 1} — click the button to select:
                </p>
                <div className="flex flex-wrap gap-2">
                  {levelButtons.map((btn) => (
                    <button
                      key={btn.index}
                      onClick={() => selectButton(btn)}
                      className="px-3 py-1.5 text-xs font-mono border border-primary/40 bg-primary/5 hover:bg-primary/20 transition-colors rounded-none text-left"
                    >
                      <span className="text-muted-foreground mr-1.5">[{btn.index}]</span>
                      {btn.text}
                    </button>
                  ))}
                </div>
                {levelButtons.length === 0 && (
                  <p className="text-xs text-muted-foreground">No buttons found at this level.</p>
                )}
              </div>
            )}

            {/* End path here (shown once scanning is done and buttons are visible) */}
            {!scanning && levelButtons !== null && buildPath.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                className="text-xs rounded-none uppercase tracking-wider"
                onClick={endPathHere}
              >
                End Path Here ({buildPath.length} step{buildPath.length !== 1 ? "s" : ""})
              </Button>
            )}

            {/* Save / undo / cancel (shown after path has at least 1 step and scanning is done and no pending level) */}
            {!scanning && levelButtons === null && buildPath.length > 0 && (
              <div className="space-y-3 pt-1 border-t border-border/20">
                <div className="text-xs text-muted-foreground">
                  Path complete: <span className="text-foreground font-mono">{buildPath.length} step{buildPath.length !== 1 ? "s" : ""}</span>. Save it or keep drilling down.
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Button
                    size="sm"
                    className="uppercase tracking-wider text-xs rounded-none"
                    onClick={savePath}
                    disabled={saving}
                  >
                    {saving ? <Spinner className="mr-1.5" /> : <Save className="w-3 h-3 mr-1.5" />}
                    Save Path
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs rounded-none uppercase tracking-wider"
                    onClick={undoLast}
                  >
                    <RotateCcw className="w-3 h-3 mr-1.5" />
                    Undo Last Step
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs rounded-none"
                    onClick={() => scanLevel(buildPath)}
                  >
                    <RefreshCw className="w-3 h-3 mr-1.5" />
                    Continue Scanning
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs rounded-none text-muted-foreground"
                    onClick={cancelConfiguring}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Cancel button when nothing selected yet */}
            {!scanning && levelButtons !== null && buildPath.length === 0 && (
              <Button
                size="sm"
                variant="ghost"
                className="text-xs rounded-none text-muted-foreground"
                onClick={cancelConfiguring}
              >
                Cancel
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Paused Prefixes ────────────────────────────────────────────────────────────

interface PausedPrefixRow { id: number; prefix: string; createdAt: string; }

function PausedPrefixesConfig() {
  const [rows, setRows] = useState<PausedPrefixRow[]>([]);
  const [input, setInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/admin/paused-prefixes"));
      if (r.ok) setRows(await r.json());
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleAdd = async () => {
    const clean = input.trim();
    if (!clean) return;
    setAdding(true);
    try {
      const r = await fetch(apiUrl("/admin/paused-prefixes"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: clean }),
      });
      if (r.ok) {
        setInput("");
        await load();
        toast({ title: `Prefix "${clean}" blocked` });
      } else {
        const e = await r.json().catch(() => ({}));
        toast({ title: "Failed to add", description: (e as any).error ?? "Unknown", variant: "destructive" });
      }
    } finally { setAdding(false); }
  };

  const handleRemove = async (id: number, prefix: string) => {
    setRemovingId(id);
    try {
      await fetch(apiUrl(`/admin/paused-prefixes/${id}`), { method: "DELETE" });
      setRows((r) => r.filter((x) => x.id !== id));
      toast({ title: `Prefix "${prefix}" removed` });
    } finally { setRemovingId(null); }
  };

  return (
    <Card className="rounded-none border border-border/50">
      <CardHeader className="pb-2 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-widest flex items-center gap-2">
          <X className="w-4 h-4 text-primary" /> Paused Prefixes
        </CardTitle>
        <CardDescription className="text-xs text-muted-foreground">
          Any extracted string whose first digits match a blocked prefix is silently dropped — it never reaches the validator or gen bot.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        <div className="flex gap-2">
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder="e.g. 123456"
            className="font-mono rounded-none border-border/50 bg-background/50 w-48"
            maxLength={20}
          />
          <Button
            size="sm"
            className="uppercase text-xs tracking-wider rounded-none"
            onClick={handleAdd}
            disabled={adding || !input.trim()}
          >
            {adding ? <Spinner className="w-3 h-3 mr-1.5" /> : <Plus className="w-3 h-3 mr-1.5" />}
            Block Prefix
          </Button>
        </div>

        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">No prefixes blocked — all strings pass through.</p>
        ) : (
          <div className="space-y-1">
            {rows.map((row) => (
              <div key={row.id} className="flex items-center justify-between px-3 py-2 border border-border/40 bg-background/40">
                <span className="font-mono text-sm tracking-widest">{row.prefix}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  onClick={() => handleRemove(row.id, row.prefix)}
                  disabled={removingId === row.id}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Main Settings page ─────────────────────────────────────────────────────────

export default function Settings() {
  const queryClient = useQueryClient();
  const { data: config, isLoading } = useGetPipelineConfig();
  const updateConfig = useUpdatePipelineConfig();

  const { data: channels = [], isLoading: channelsLoading } = useListSourceChannels();
  const addChannel = useAddSourceChannel();
  const deleteChannel = useDeleteSourceChannel();

  const [addingChannel, setAddingChannel] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);

  const resetAll = useMutation({
    mutationFn: () => resetAllData(),
    onSuccess: () => {
      setResetConfirm(false);
      queryClient.invalidateQueries();
      toast({ title: "DB reset", description: "All batches, prefixes, activity and history cleared." });
    },
    onError: () => {
      toast({ title: "Reset failed", variant: "destructive" });
    },
  });

  const form = useForm<z.infer<typeof configSchema>>({
    resolver: zodResolver(configSchema),
    defaultValues: {
      generatorBot: "@Zenithv1Bot",
      destinationBot: "",
      batchSize: 500,
      lineFilter: "\\d{9,}",
      genDelaySec: 25,
      sendBatchToBot: true,
      autoQueueChecker: true,
      validatorBot: "",
      validatorPrefix: "",
      validatorDelaySec: 5,
      recheckBot: "",
      recheckDelaySec: 10,
    },
  });

  const channelForm = useForm<z.infer<typeof channelSchema>>({
    resolver: zodResolver(channelSchema),
    defaultValues: { channelId: "", label: "" },
  });

  useEffect(() => {
    if (config) {
      form.reset({
        generatorBot: config.generatorBot,
        destinationBot: config.destinationBot,
        batchSize: config.batchSize,
        lineFilter: config.lineFilter,
        genDelaySec: (config as any).genDelaySec ?? 25,
        sendBatchToBot: (config as any).sendBatchToBot ?? true,
        autoQueueChecker: (config as any).autoQueueChecker ?? true,
        validatorBot: (config as any).validatorBot ?? "",
        validatorPrefix: (config as any).validatorPrefix ?? "",
        validatorDelaySec: (config as any).validatorDelaySec ?? 5,
        recheckBot: (config as any).recheckBot ?? "",
        recheckDelaySec: (config as any).recheckDelaySec ?? 10,
      });
    }
  }, [config, form]);

  const onSubmit = (values: z.infer<typeof configSchema>) => {
    updateConfig.mutate(
      { data: values },
      {
        onSuccess: () => {
          toast({
            title: "Configuration Updated",
            description: "Pipeline parameters saved. Generator/destination bot changes take effect immediately.",
          });
        },
        onError: (err: any) => {
          toast({ title: "Update Failed", description: err.message, variant: "destructive" });
        },
      },
    );
  };

  const onAddChannel = (values: z.infer<typeof channelSchema>) => {
    addChannel.mutate(
      { data: { channelId: values.channelId, label: values.label || undefined } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListSourceChannelsQueryKey() });
          channelForm.reset({ channelId: "", label: "" });
          setAddingChannel(false);
          toast({
            title: "Channel Added",
            description: `${values.channelId} is now in the monitor list. Restart the pipeline to apply.`,
          });
        },
        onError: (err: any) => {
          toast({ title: "Failed to add channel", description: err.message, variant: "destructive" });
        },
      },
    );
  };

  const onDeleteChannel = (id: number, channelId: string) => {
    deleteChannel.mutate(
      { id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListSourceChannelsQueryKey() });
          toast({ title: "Channel Removed", description: `${channelId} removed. Restart pipeline to apply.` });
        },
        onError: (err: any) => {
          toast({ title: "Failed to remove channel", description: err.message, variant: "destructive" });
        },
      },
    );
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6 font-mono">
      <div className="flex items-center gap-3 mb-8">
        <Settings2 className="w-6 h-6 text-primary" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase">System Configuration</h1>
          <p className="text-sm text-muted-foreground">Adjust pipeline parameters and routing</p>
        </div>
      </div>

      {/* Source Channels */}
      <Card className="bg-card/50 border-border/50">
        <CardHeader className="border-b border-border/20 bg-muted/10">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-primary" />
            <CardTitle className="uppercase text-sm tracking-widest">Source Channels</CardTitle>
          </div>
          <CardDescription className="text-xs">
            Telegram channels or chats to monitor for 16-digit numbers. Restart the pipeline after making changes.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-3">
          {channelsLoading ? (
            <div className="flex items-center justify-center h-16">
              <Spinner />
            </div>
          ) : (
            <>
              {channels.length === 0 && !addingChannel && (
                <p className="text-xs text-muted-foreground py-3 text-center border border-dashed border-border/40 rounded-none">
                  No channels configured. Add at least one to start the pipeline.
                </p>
              )}

              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between px-3 py-2 border border-border/40 bg-background/40"
                >
                  <div className="flex flex-col">
                    <span className="text-sm font-mono">{ch.channelId}</span>
                    {ch.label && (
                      <span className="text-xs text-muted-foreground">{ch.label}</span>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => onDeleteChannel(ch.id, ch.channelId)}
                    disabled={deleteChannel.isPending}
                    data-testid={`button-delete-channel-${ch.id}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ))}

              {addingChannel ? (
                <form
                  onSubmit={channelForm.handleSubmit(onAddChannel)}
                  className="flex flex-col gap-2 pt-1"
                >
                  <div className="flex gap-2">
                    <Input
                      placeholder="@channel or chat ID"
                      className="font-mono bg-background/50 rounded-none border-border/50 flex-1"
                      data-testid="input-channel-id"
                      {...channelForm.register("channelId")}
                    />
                    <Input
                      placeholder="Label (optional)"
                      className="font-mono bg-background/50 rounded-none border-border/50 w-40"
                      data-testid="input-channel-label"
                      {...channelForm.register("label")}
                    />
                  </div>
                  {channelForm.formState.errors.channelId && (
                    <p className="text-xs text-destructive">
                      {channelForm.formState.errors.channelId.message}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button
                      type="submit"
                      size="sm"
                      className="uppercase tracking-wider text-xs rounded-none"
                      disabled={addChannel.isPending}
                      data-testid="button-confirm-add-channel"
                    >
                      {addChannel.isPending ? <Spinner className="mr-1" /> : <Plus className="w-3 h-3 mr-1" />}
                      Add
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-xs rounded-none"
                      onClick={() => {
                        setAddingChannel(false);
                        channelForm.reset();
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="uppercase tracking-wider text-xs rounded-none w-full border-dashed"
                  onClick={() => setAddingChannel(true)}
                  data-testid="button-add-channel"
                >
                  <Plus className="w-3 h-3 mr-2" />
                  Add Channel
                </Button>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Routing Config */}
      <Card className="bg-card/50 border-border/50">
        <CardHeader className="border-b border-border/20 bg-muted/10">
          <CardTitle className="uppercase text-sm tracking-widest">Routing Settings</CardTitle>
          <CardDescription className="text-xs">
            Configure bots and filters. Generator bot and line filter changes take effect immediately (no restart needed).
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="h-64 flex items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <FormField
                    control={form.control}
                    name="generatorBot"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Generator Bot</FormLabel>
                        <FormControl>
                          <Input
                            className="font-mono bg-background/50 rounded-none border-border/50"
                            placeholder="@Zenithv1Bot"
                            data-testid="input-generator-bot"
                            {...field}
                          />
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          The bot that receives /gen commands. Default: @Zenithv1Bot
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="destinationBot"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">File Receiver Bot</FormLabel>
                        <FormControl>
                          <Input
                            className="font-mono bg-background/50 rounded-none border-border/50"
                            placeholder="@receiver_bot"
                            data-testid="input-destination-bot"
                            {...field}
                          />
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          Batch .txt files are sent here when the batch is full
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="batchSize"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Target Batch Size</FormLabel>
                        <FormControl>
                          <Input
                            type="number"
                            className="font-mono bg-background/50 rounded-none border-border/50"
                            data-testid="input-batch-size"
                            {...field}
                          />
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          Lines to accumulate before sending a batch (default 500)
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="lineFilter"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Line Filter Pattern</FormLabel>
                        <FormControl>
                          <Input
                            className="font-mono bg-background/50 rounded-none border-border/50"
                            placeholder="\d{9,}"
                            data-testid="input-line-filter"
                            {...field}
                          />
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          {"Regex — generator bot response lines matching this are captured. Default: \\d{9,} (9+ digit numbers)"}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="genDelaySec"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">/gen Command Delay</FormLabel>
                        <FormControl>
                          <div className="flex items-center gap-2">
                            <Input
                              type="number"
                              min={1}
                              max={300}
                              step={1}
                              className="w-28 font-mono bg-background/50 rounded-none border-border/50"
                              data-testid="input-gen-delay"
                              {...field}
                            />
                            <span className="text-xs text-muted-foreground">seconds between each /gen</span>
                          </div>
                        </FormControl>
                        <FormDescription className="text-xs text-muted-foreground">
                          Wait time before each <code className="bg-muted/30 px-1">/gen</code> send. Lower = faster, but risks rate-limits. Default: 25 s.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Validator Bot */}
                <div className="border border-border/30 bg-muted/5 p-4 space-y-4">
                  <div>
                    <p className="text-xs uppercase text-muted-foreground tracking-wider font-semibold">Validator Bot</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Optional layer between extraction and /gen. Each extracted string is sent here first — ✅ passes it through to /gen, ❌ blacklists it permanently. Leave bot or prefix empty to disable.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="validatorBot"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs uppercase tracking-wider">Validator Bot Username</FormLabel>
                          <FormControl>
                            <Input placeholder="@ValidatorBot" {...field} />
                          </FormControl>
                          <FormDescription className="text-xs">The bot that checks each extracted string.</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="validatorPrefix"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs uppercase tracking-wider">Command Prefix</FormLabel>
                          <FormControl>
                            <Input placeholder="/check" {...field} />
                          </FormControl>
                          <FormDescription className="text-xs">Prefix sent before the string, e.g. /check → "/check 1234567890".</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <FormField
                    control={form.control}
                    name="validatorDelaySec"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase tracking-wider">Send Interval (seconds)</FormLabel>
                        <FormControl>
                          <div className="flex items-center gap-2">
                            <Input type="number" min={1} max={300} className="w-32" {...field} />
                            <span className="text-sm text-muted-foreground">seconds between each validator send</span>
                          </div>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Recheck Bot */}
                <div className="border border-border/30 bg-muted/5 p-4 space-y-4">
                  <div>
                    <p className="text-xs uppercase text-muted-foreground tracking-wider font-semibold">Recheck Bot</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Separate system that re-examines banned bins. Sends the first 6 digits of each blacklisted bin (no prefix) to this bot, one at a time.
                      ✅ → dispatches directly to /gen (2 chances). ❌ → stays banned. Leave empty to disable.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="recheckBot"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs uppercase tracking-wider">Recheck Bot Username</FormLabel>
                          <FormControl>
                            <Input placeholder="@RecheckBot" {...field} />
                          </FormControl>
                          <FormDescription className="text-xs">Bot that receives just the 6-digit bin prefix, responds with ✅ or ❌.</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="recheckDelaySec"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs uppercase tracking-wider">Send Interval (seconds)</FormLabel>
                          <FormControl>
                            <div className="flex items-center gap-2">
                              <Input type="number" min={1} max={300} className="w-32" {...field} />
                              <span className="text-sm text-muted-foreground">seconds between each recheck send</span>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </div>

                {/* Batch dispatch toggles */}
                <div className="border border-border/30 bg-muted/5 p-4 space-y-4">
                  <p className="text-xs uppercase text-muted-foreground tracking-wider font-semibold">Batch Dispatch Options</p>
                  <FormField
                    control={form.control}
                    name="sendBatchToBot"
                    render={({ field }) => (
                      <FormItem className="flex items-center justify-between gap-4">
                        <div className="space-y-0.5">
                          <FormLabel className="text-sm">Send batch file to bot</FormLabel>
                          <FormDescription className="text-xs text-muted-foreground">
                            When ON, completed batches are sent as .txt to the destination bot via Telegram. Turn OFF to skip the bot send.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="autoQueueChecker"
                    render={({ field }) => (
                      <FormItem className="flex items-center justify-between gap-4">
                        <div className="space-y-0.5">
                          <FormLabel className="text-sm">Auto-queue batches to checker</FormLabel>
                          <FormDescription className="text-xs text-muted-foreground">
                            When ON, completed batches are automatically queued into the web checker for live/dead checking.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>

                <div className="flex justify-end pt-4 border-t border-border/20">
                  <Button
                    type="submit"
                    className="uppercase tracking-wider font-bold rounded-none"
                    disabled={updateConfig.isPending}
                    data-testid="button-save-config"
                  >
                    {updateConfig.isPending ? <Spinner className="mr-2" /> : <Save className="w-4 h-4 mr-2" />}
                    Save Configuration
                  </Button>
                </div>
              </form>
            </Form>
          )}
        </CardContent>
      </Card>

      {/* Session Queue Timing */}
      <SessionQueueConfig />

      {/* Re-capture Keywords */}
      <RecaptureKeywordsConfig />

      {/* Bot Menu Navigator */}
      <BotMenuNavigator />

      {/* Paused Prefixes */}
      <PausedPrefixesConfig />

      {/* ── Danger Zone ── */}
      <Card className="rounded-none border border-destructive/40 bg-destructive/5">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm uppercase tracking-wider flex items-center gap-2 text-destructive">
            <AlertTriangle className="w-4 h-4" />
            Danger Zone
          </CardTitle>
          <CardDescription className="text-xs text-muted-foreground">
            Permanently wipes all batches, lines, used prefixes, processed message history, and activity log.
            Pipeline config and source channels are kept.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!resetConfirm ? (
            <Button
              variant="destructive"
              className="uppercase tracking-wider font-bold rounded-none"
              onClick={() => setResetConfirm(true)}
            >
              <AlertTriangle className="w-4 h-4 mr-2" />
              Reset All DB Data
            </Button>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-sm text-destructive font-semibold">Are you sure? This cannot be undone.</span>
              <Button
                variant="destructive"
                className="uppercase tracking-wider font-bold rounded-none"
                disabled={resetAll.isPending}
                onClick={() => resetAll.mutate()}
              >
                {resetAll.isPending ? <Spinner className="mr-2" /> : null}
                Yes, Reset Everything
              </Button>
              <Button
                variant="outline"
                className="uppercase tracking-wider rounded-none"
                onClick={() => setResetConfirm(false)}
              >
                Cancel
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
