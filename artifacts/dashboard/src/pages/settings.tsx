import { useEffect, useState } from "react";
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
import { Settings2, Save, Plus, Trash2, Radio, AlertTriangle } from "lucide-react";

const configSchema = z.object({
  generatorBot: z.string().min(1, "Generator bot is required"),
  destinationBot: z.string().min(1, "Destination bot is required"),
  batchSize: z.coerce.number().min(10, "Minimum batch size is 10").max(10000, "Maximum batch size is 10000"),
  lineFilter: z.string().min(1, "Line filter pattern is required"),
});

const channelSchema = z.object({
  channelId: z.string().min(1, "Channel @username or ID is required"),
  label: z.string().optional(),
});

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
      batchSize: 400,
      lineFilter: "\\d{9,}",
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
                          Lines to accumulate before sending a batch (default 400)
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
