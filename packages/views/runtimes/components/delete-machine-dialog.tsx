"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Info } from "@multica/ui/icons";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import type { Agent } from "@multica/core/types";
import {
  runtimeDisplayLabel,
  runtimeProfileListOptions,
} from "@multica/core/runtimes";
import { useDeleteMachine } from "@multica/core/runtimes/mutations";
import { agentListOptions } from "@multica/core/workspace/queries";
import {
  AlertDialog,
  AlertDialogContent,
} from "@multica/ui/components/ui/alert-dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../../i18n";
import { parseActiveAgentsConflict } from "./delete-runtime-dialog";
import { isPendingCustomRuntime } from "./pending-runtime";
import { ProviderLogo } from "./provider-logo";
import type { RuntimeMachine } from "./runtime-machines";

// A machine is a UI grouping of every runtime one daemon registered, so
// "delete machine" is the batch form of runtime deletion: one confirmation
// unbinds the same way a single runtime delete does, but for every runtime on
// the machine, and in one server transaction. Retiring a computer that will
// never reconnect otherwise needs one confirmation per runtime and leaves the
// machine in the list between them.
export function DeleteMachineDialog({
  open,
  onOpenChange,
  machine,
  wsId,
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  machine: RuntimeMachine;
  wsId: string;
  onDeleted: () => void;
}) {
  const { t } = useT("runtimes");
  const { data: agents = [] } = useQuery(agentListOptions(wsId));
  const { data: profiles = [] } = useQuery(runtimeProfileListOptions(wsId));

  // Pending custom-runtime placeholders are client-side rows the server has
  // never seen; they must not be part of the delete plan.
  const runtimes = useMemo(
    () => machine.runtimes.filter((runtime) => !isPendingCustomRuntime(runtime)),
    [machine.runtimes],
  );
  const runtimeIds = useMemo(
    () => new Set(runtimes.map((runtime) => runtime.id)),
    [runtimes],
  );
  const cachedActiveAgents = useMemo(
    () =>
      agents.filter(
        (agent) =>
          !agent.archived_at &&
          !!agent.runtime_id &&
          runtimeIds.has(agent.runtime_id),
      ),
    [agents, runtimeIds],
  );

  const [planAgents, setPlanAgents] = useState<Agent[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [planChangedNotice, setPlanChangedNotice] = useState<string | null>(
    null,
  );
  const [customRuntimeBlocked, setCustomRuntimeBlocked] = useState(false);

  const hasLiveCustomRuntime = useMemo(
    () =>
      runtimes.some(
        (runtime) =>
          !!runtime.profile_id &&
          profiles.some((profile) => profile.id === runtime.profile_id),
      ),
    [profiles, runtimes],
  );

  // Seed the plan when the dialog opens, not whenever the cached list changes:
  // a 409 refreshes agents through query invalidation, and re-seeding then
  // would erase the server's fresher plan and its notice.
  const cachedActiveAgentsRef = useRef(cachedActiveAgents);
  cachedActiveAgentsRef.current = cachedActiveAgents;
  useEffect(() => {
    if (!open) return;
    setPlanAgents(cachedActiveAgentsRef.current);
    setConfirmed(false);
    setSubmitting(false);
    setPlanChangedNotice(null);
    setCustomRuntimeBlocked(false);
  }, [open]);

  const mutation = useDeleteMachine(wsId);
  const cascade = planAgents.length > 0;
  const blocked = customRuntimeBlocked || hasLiveCustomRuntime;

  const handleConfirm = async () => {
    if (!machine.daemonId || blocked) return;
    setSubmitting(true);
    setPlanChangedNotice(null);
    try {
      await mutation.mutateAsync({
        daemonId: machine.daemonId,
        runtimeMode: machine.mode,
        expectedActiveAgentIds: planAgents.map((agent) => agent.id),
      });
      onDeleted();
    } catch (err) {
      const conflict = parseActiveAgentsConflict(err);
      if (conflict?.code === "runtime_delete_plan_changed") {
        setPlanAgents(conflict.activeAgents);
        setConfirmed(false);
        setPlanChangedNotice(
          t(($) => $.machine.delete_dialog.plan_changed),
        );
        return;
      }
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.body &&
        typeof err.body === "object" &&
        (err.body as Record<string, unknown>).code ===
          "machine_has_custom_runtimes"
      ) {
        setCustomRuntimeBlocked(true);
        return;
      }
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : t(($) => $.machine.delete_dialog.toast_failed),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (submitting) return;
    onOpenChange(next);
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        className="w-[calc(100%-2rem)] !max-w-[520px] gap-0 overflow-hidden p-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pb-4 pt-5">
          <h2 className="text-title-sm font-semibold">
            {t(($) => $.machine.delete_dialog.title)}
          </h2>
          <p className="mt-1 text-body leading-5 text-muted-foreground">
            {t(($) => $.machine.delete_dialog.description)}
          </p>

          {runtimes.length > 0 && (
            <div className="mt-3 overflow-hidden rounded-md border">
              {runtimes.map((runtime, index) => (
                <div
                  key={runtime.id}
                  className={
                    index === 0
                      ? "flex items-center gap-2 px-3 py-2 text-caption"
                      : "flex items-center gap-2 border-t px-3 py-2 text-caption"
                  }
                >
                  <ProviderLogo
                    provider={runtime.provider}
                    className="size-3.5 shrink-0"
                  />
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {runtimeDisplayLabel(runtime)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {(machine.health === "online" ||
            machine.health === "recently_lost" ||
            machine.isCurrent) && (
            <div
              role="status"
              className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-caption"
            >
              <Info className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>{t(($) => $.machine.delete_dialog.online_warning)}</span>
            </div>
          )}

          {cascade && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-caption text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <div>
                <p>{t(($) => $.machine.delete_dialog.agents_warning)}</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {planAgents.map((agent) => (
                    <li key={agent.id} className="truncate">
                      {agent.name}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {blocked && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-caption text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t(($) => $.machine.delete_dialog.custom_runtime_warning)}
              </span>
            </div>
          )}

          {planChangedNotice && (
            <div
              role="status"
              className="mt-2 rounded-md border bg-muted/40 px-3 py-2 text-caption text-foreground"
            >
              {planChangedNotice}
            </div>
          )}
        </div>

        <div className="border-t bg-muted/25 px-5 py-4">
          {cascade && (
            <label className="flex cursor-pointer items-start gap-2 text-body text-foreground">
              <Checkbox
                className="mt-0.5"
                checked={confirmed}
                onCheckedChange={(next) => setConfirmed(next === true)}
                disabled={submitting || blocked}
              />
              <span className="leading-5">
                {t(($) => $.machine.delete_dialog.agent_checkbox)}
              </span>
            </label>
          )}
          <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              {t(($) => $.machine.delete_dialog.cancel)}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="w-full sm:w-auto"
              onClick={handleConfirm}
              disabled={
                !machine.daemonId ||
                blocked ||
                runtimes.length === 0 ||
                (cascade && !confirmed) ||
                submitting
              }
            >
              {submitting
                ? t(($) => $.machine.delete_dialog.submitting)
                : t(($) => $.machine.delete_dialog.confirm)}
            </Button>
          </div>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
