"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bot, Plus, Trash2, X } from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { isRuntimeUsableForUser, runtimeDisplayName } from "@multica/core/runtimes";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import { agentListOptions } from "@multica/core/workspace/queries";
import type {
  Agent,
  AgentRuntime,
  Issue,
  IssueAgentExecutionOverride,
} from "@multica/core/types";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { ModelPicker } from "../../agents/components/inspector/model-picker";
import { ProviderLogo } from "../../runtimes/components/provider-logo";
import { IssueSidebarCollapsible, IssueSidebarSectionHeader } from "./issue-sidebar-section";
import { PickerEmpty, PickerItem, PropertyPicker } from "./pickers";

const MAX_OVERRIDES = 10;

const ROW_CLASS =
  "flex flex-col gap-1.5 rounded-lg border border-input px-2.5 py-2 dark:bg-input/30";

/**
 * Per-agent runtime + model pins for this issue. A matching agent's runs use
 * the pinned runtime and model instead of its own binding. The setting is
 * durable: it applies to every future run on the issue until the row is
 * removed or changed, and work already queued keeps the snapshot it was
 * enqueued with.
 */
export function IssueExecutionSettingsSection({
  issue,
  canEdit,
}: {
  issue: Issue;
  canEdit: boolean;
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const updateIssue = useUpdateIssue();
  const { data: runtimes = [] } = useQuery(runtimeListOptions(wsId));
  const { data: agents = [] } = useQuery(agentListOptions(wsId));
  const overrides = useMemo(() => issue.agent_execution_overrides ?? [], [issue.agent_execution_overrides]);
  const [open, setOpen] = useState(overrides.length > 0);
  const [draftAgentId, setDraftAgentId] = useState<string | null>(null);

  const activeAgents = useMemo(() => agents.filter((agent) => !agent.archived_at), [agents]);
  const agentById = useMemo(() => new Map(activeAgents.map((agent) => [agent.id, agent])), [activeAgents]);
  const overriddenAgents = useMemo(() => new Set(overrides.map((entry) => entry.agent_id)), [overrides]);
  const addableAgents = activeAgents.filter((agent) => !overriddenAgents.has(agent.id));
  const runtimeById = useMemo(() => new Map(runtimes.map((runtime) => [runtime.id, runtime])), [runtimes]);

  const commit = (next: IssueAgentExecutionOverride[]) => {
    void updateIssue
      .mutateAsync({ id: issue.id, agent_execution_overrides: next })
      .catch((error: unknown) => {
        toast.error(t(($) => $.execution_settings.update_failed), {
          description: error instanceof Error ? error.message : undefined,
        });
      });
  };

  const replace = (agentId: string, patch: Partial<IssueAgentExecutionOverride>) => {
    commit(
      overrides.map((entry) =>
        entry.agent_id === agentId ? { ...entry, ...patch } : entry,
      ),
    );
  };

  const remove = (agentId: string) => {
    commit(overrides.filter((entry) => entry.agent_id !== agentId));
  };

  const add = (agentId: string, runtimeId: string) => {
    setDraftAgentId(null);
    commit([...overrides, { agent_id: agentId, runtime_id: runtimeId }]);
  };

  const runtimesForAgent = (agent: Agent | undefined): AgentRuntime[] => {
    if (!agent) return [];
    return runtimes.filter((runtime) => isRuntimeUsableForUser(runtime, agent.owner_id));
  };

  const canAdd = canEdit && overrides.length < MAX_OVERRIDES && addableAgents.length > 0;

  return (
    <div>
      <IssueSidebarSectionHeader
        title={t(($) => $.execution_settings.section_title)}
        open={open}
        onOpenChange={setOpen}
        count={overrides.length}
        actions={
          canAdd ? (
            <IconButton
              variant="ghost"
              size="icon-xs"
              label={t(($) => $.execution_settings.add)}
              onClick={() => setDraftAgentId("")}
            >
              <Plus />
            </IconButton>
          ) : undefined
        }
      />
      <IssueSidebarCollapsible open={open}>
        <div className="flex flex-col gap-1.5 px-2">
          {overrides.length === 0 && draftAgentId === null && (
            <p className="px-1 py-1 text-caption text-muted-foreground">
              {t(($) => $.execution_settings.empty)}
            </p>
          )}
          {overrides.map((entry) => {
            const agent = agentById.get(entry.agent_id);
            const usable = runtimesForAgent(agent);
            return (
              <div key={entry.agent_id} className={ROW_CLASS}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-label font-medium">
                    {agent?.name ?? entry.agent_id}
                  </span>
                  {canEdit && (
                    <IconButton
                      variant="ghost"
                      size="icon-xs"
                      label={t(($) => $.execution_settings.remove)}
                      onClick={() => remove(entry.agent_id)}
                    >
                      <Trash2 />
                    </IconButton>
                  )}
                </div>
                <RuntimeSelect
                  value={entry.runtime_id}
                  runtimes={usable}
                  runtimesById={runtimeById}
                  disabled={!canEdit}
                  onChange={(runtimeId) => replace(entry.agent_id, { runtime_id: runtimeId, model: undefined })}
                />
                <ModelPicker
                  runtimeId={entry.runtime_id}
                  runtimeOnline={runtimeById.get(entry.runtime_id)?.status === "online"}
                  value={entry.model ?? ""}
                  canEdit={canEdit}
                  variant="field"
                  onChange={(model) => replace(entry.agent_id, { model: model || undefined })}
                />
              </div>
            );
          })}
          {draftAgentId !== null && (
            <div className={ROW_CLASS}>
              <div className="flex min-w-0 items-center gap-1.5">
                <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                <AgentSelect
                  value={draftAgentId}
                  agents={addableAgents}
                  onChange={setDraftAgentId}
                />
                <IconButton
                  variant="ghost"
                  size="icon-xs"
                  label={t(($) => $.execution_settings.cancel)}
                  onClick={() => setDraftAgentId(null)}
                >
                  <X />
                </IconButton>
              </div>
              {draftAgentId !== "" && (
                <RuntimeSelect
                  value=""
                  runtimes={runtimesForAgent(agentById.get(draftAgentId))}
                  runtimesById={runtimeById}
                  onChange={(runtimeId) => add(draftAgentId, runtimeId)}
                />
              )}
            </div>
          )}
          {overrides.length > 0 && (
            <p className="px-1 text-caption text-muted-foreground">
              {t(($) => $.execution_settings.persist_hint)}
            </p>
          )}
        </div>
      </IssueSidebarCollapsible>
    </div>
  );
}

function AgentSelect({
  value,
  agents,
  onChange,
}: {
  value: string;
  agents: Agent[];
  onChange: (agentId: string) => void;
}) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  const selected = agents.find((agent) => agent.id === value) ?? null;
  return (
    <PropertyPicker
      open={open}
      onOpenChange={setOpen}
      width="w-56"
      align="start"
      trigger={
        <span className="min-w-0 flex-1 truncate text-label">
          {selected?.name ?? t(($) => $.execution_settings.select_agent)}
        </span>
      }
    >
      {agents.length === 0 ? (
        <PickerEmpty />
      ) : (
        agents.map((agent) => (
          <PickerItem
            key={agent.id}
            selected={agent.id === value}
            onClick={() => {
              setOpen(false);
              onChange(agent.id);
            }}
          >
            <Bot className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{agent.name}</span>
          </PickerItem>
        ))
      )}
    </PropertyPicker>
  );
}

function RuntimeSelect({
  value,
  runtimes,
  runtimesById,
  disabled = false,
  onChange,
}: {
  value: string;
  runtimes: AgentRuntime[];
  runtimesById: Map<string, AgentRuntime>;
  disabled?: boolean;
  onChange: (runtimeId: string) => void;
}) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  const selected = runtimesById.get(value) ?? null;
  if (disabled) {
    return (
      <span className="px-1 text-label text-muted-foreground">
        {selected ? runtimeDisplayName(selected) : t(($) => $.execution_settings.select_runtime)}
      </span>
    );
  }
  return (
    <PropertyPicker
      open={open}
      onOpenChange={setOpen}
      width="w-64"
      align="start"
      trigger={
        <span className="min-w-0 flex-1 truncate text-label">
          {selected ? runtimeDisplayName(selected) : t(($) => $.execution_settings.select_runtime)}
        </span>
      }
    >
      {runtimes.length === 0 ? (
        <PickerEmpty />
      ) : (
        runtimes.map((runtime) => (
          <PickerItem
            key={runtime.id}
            selected={runtime.id === value}
            onClick={() => {
              setOpen(false);
              onChange(runtime.id);
            }}
          >
            <ProviderLogo provider={runtime.provider} className="size-4 shrink-0" />
            <span className="truncate">{runtimeDisplayName(runtime)}</span>
            <span
              aria-hidden="true"
              className={cn(
                "ml-auto size-1.5 shrink-0 rounded-full",
                runtime.status === "online" ? "bg-success" : "bg-muted-foreground",
              )}
            />
          </PickerItem>
        ))
      )}
    </PropertyPicker>
  );
}
