import { useListBatches, useSendBatch, useResetBatchPrefixes, useDeleteBatch } from "@workspace/api-client-react";
import { format } from "date-fns";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Download, Database, Clock, Send, RotateCcw, Trash2 } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/hooks/use-toast";

export default function Batches() {
  const { data: batches, isLoading, refetch } = useListBatches();
  const sendBatch = useSendBatch();
  const resetPrefixes = useResetBatchPrefixes();
  const deleteBatch = useDeleteBatch();

  const handleSend = (batchId: number) => {
    sendBatch.mutate({ id: batchId }, {
      onSuccess: () => {
        toast({ title: "Batch dispatched", description: `Batch #${batchId} sent to destination bot.` });
        refetch();
      },
      onError: (err: any) => {
        toast({ title: "Send failed", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleResetPrefixes = (batchId: number) => {
    resetPrefixes.mutate({ id: batchId }, {
      onSuccess: (data) => {
        toast({
          title: "Prefixes reset",
          description: `Removed ${data.deleted} 8-digit prefix${data.deleted !== 1 ? "es" : ""} from DB — they can be re-generated.`,
        });
      },
      onError: (err: any) => {
        toast({ title: "Reset failed", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleDelete = (batchId: number) => {
    deleteBatch.mutate({ id: batchId }, {
      onSuccess: (data) => {
        toast({
          title: "Batch cleared",
          description: `Batch #${batchId} deleted. ${data.deletedLines} line(s) removed, ${data.freedPrefixes} prefix(es) freed — they can be re-processed.`,
        });
        refetch();
      },
      onError: (err: any) => {
        toast({ title: "Delete failed", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleDownload = async (batchId: number) => {
    try {
      toast({ title: "Downloading batch", description: `Fetching batch ${batchId}...` });
      const response = await fetch(`/api/batches/${batchId}/download`, { method: "GET" });
      if (!response.ok) throw new Error("Failed to download");
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `batch-${batchId}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({ title: "Download Error", description: err.message, variant: "destructive" });
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 font-mono">
      <div className="flex items-center gap-3 mb-8">
        <Database className="w-6 h-6 text-primary" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase">Batch Archive</h1>
          <p className="text-sm text-muted-foreground">Historical records of completed data pipelines</p>
        </div>
      </div>

      <Card className="bg-card/50 border-border/50 overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader className="bg-muted/20">
              <TableRow className="border-border/30 hover:bg-transparent">
                <TableHead className="w-24 uppercase tracking-widest text-xs">ID</TableHead>
                <TableHead className="uppercase tracking-widest text-xs">Status</TableHead>
                <TableHead className="uppercase tracking-widest text-xs">Size</TableHead>
                <TableHead className="uppercase tracking-widest text-xs">Created</TableHead>
                <TableHead className="uppercase tracking-widest text-xs">Dispatched</TableHead>
                <TableHead className="text-right uppercase tracking-widest text-xs">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableRow>
                  <TableCell colSpan={6} className="h-32 text-center">
                    <Spinner className="mx-auto" />
                  </TableCell>
                </TableRow>
              )}

              {!isLoading && batches?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="h-32 text-center text-muted-foreground uppercase text-sm">
                    No records found
                  </TableCell>
                </TableRow>
              )}

              {batches?.map((batch) => (
                <TableRow key={batch.id} className="border-border/20 group hover:bg-muted/10 transition-colors" data-testid={`batch-row-${batch.id}`}>
                  <TableCell className="font-bold">#{batch.id.toString().padStart(4, "0")}</TableCell>
                  <TableCell>
                    <Badge variant={batch.status === "completed" ? "default" : "secondary"} className="uppercase rounded-none">
                      {batch.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{batch.lineCount} rows</TableCell>
                  <TableCell className="text-muted-foreground">
                    <div className="flex items-center gap-2">
                      <Clock className="w-3 h-3" />
                      {format(new Date(batch.createdAt), "yyyy-MM-dd HH:mm")}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {batch.sentAt ? format(new Date(batch.sentAt), "yyyy-MM-dd HH:mm") : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {batch.status !== "sent" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleSend(batch.id)}
                          disabled={sendBatch.isPending}
                          className="uppercase text-xs text-green-400 hover:text-green-300"
                          data-testid={`button-send-${batch.id}`}
                        >
                          <Send className="w-4 h-4 mr-2" /> Send
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleResetPrefixes(batch.id)}
                        disabled={resetPrefixes.isPending}
                        className="uppercase text-xs text-yellow-400 hover:text-yellow-300"
                        title="Remove 8-digit prefixes for this batch from DB so they can be re-generated"
                        data-testid={`button-reset-prefixes-${batch.id}`}
                      >
                        <RotateCcw className="w-4 h-4 mr-2" /> Reset DB
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDownload(batch.id)}
                        className="uppercase text-xs"
                        data-testid={`button-download-${batch.id}`}
                      >
                        <Download className="w-4 h-4 mr-2" /> Download
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="uppercase text-xs text-red-400 hover:text-red-300"
                            disabled={deleteBatch.isPending}
                            data-testid={`button-clear-${batch.id}`}
                          >
                            <Trash2 className="w-4 h-4 mr-2" /> Clear
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent className="font-mono">
                          <AlertDialogHeader>
                            <AlertDialogTitle className="uppercase tracking-wider">Clear Batch #{batch.id}?</AlertDialogTitle>
                            <AlertDialogDescription className="space-y-2">
                              <span className="block">This will permanently delete the batch and all its lines.</span>
                              <span className="block text-yellow-400">All strings from this batch will also be removed from the used-prefixes DB — they can be extracted and re-processed again.</span>
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel className="uppercase text-xs">Cancel</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={() => handleDelete(batch.id)}
                              className="uppercase text-xs bg-red-600 hover:bg-red-700"
                            >
                              Clear Batch
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
