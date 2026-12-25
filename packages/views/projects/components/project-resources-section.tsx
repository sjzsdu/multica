"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Copy,
  FolderGit,
  FolderOpen,
  GitBranch,
  Laptop,
  Link2,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  TriangleAlert,
} from "@multica/ui/icons";
import { toast } from "sonner";
import {
  projectResourcesOptions,
  useCreateProjectResource,
  useDeleteProjectResource,
  useUpdateProjectResource,
} from "@multica/core/projects";
import { splitGithubUrlRef } from "@multica/core/github";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import type {
  AgentRuntime,
  GithubRepoResourceRef,
  LocalDirectoryExecutionMode,
  LocalDirectoryResourceRef,
  ProjectResource,
} from "@multica/core/types";
import {
  runtimeAdvertisesLocalWorktree,
  runtimeListOptions,
} from "@multica/core/runtimes";
import { useConfigStore } from "@multica/core/config";
import { isImeComposing } from "@multica/core/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Spinner } from "@multica/ui/components/ui/spinner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@multica/ui/components/ui/tooltip";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import {
  isDesktopShell,
  pickDirectory,
  useLocalDaemonStatus,
  validateLocalDirectory,
  type LocalDaemonStatus,
  type ValidateLocalDirectoryResult,
} from "../../platform";
import {
  LocalDirectoryModeOptions,
  type WorktreeUnavailableReason,
} from "./local-directory-mode-options";
import { GithubRefField, githubRefHasError } from "./github-ref-field";
import { localDirectoryLabel } from "./local-directory-label";
import {
  buildRuntimeMachines,
  type RuntimeMachine,
} from "../../runtimes/components/runtime-machines";
import { useT } from "../../i18n";
import { repoShortLabel } from "../../common/github-url";
import { applyGitHubSSHHostAlias } from "./github-ssh-alias";
import {
  ObjectSection,
  ObjectSectionAction,
  ObjectSectionCard,
  ObjectSectionEmpty,
} from "../../layout/object-page";

// Project Resources section of the project page.
//
// One list, one Add menu. Repositories apply to every run on every machine,
// while a local folder only applies to runs on the one machine it is pinned to
// (at most one per machine), so a folder row names its machine. Add a new
// resource_type by:
//   (1) extending the server validator
//   (2) extending ProjectResourceType in @multica/core/types
//   (3) giving it a row and an Add menu entry here; unknown types fall
//       through to a plain row
type GithubResource = ProjectResource & { resource_ref: GithubRepoResourceRef };
type LocalDirectoryResource = ProjectResource & {
  resource_ref: LocalDirectoryResourceRef;
};

function isGithubRef(r: ProjectResource): r is GithubResource {
  return r.resource_type === "github_repo";
}

function isLocalDirectoryRef(r: ProjectResource): r is LocalDirectoryResource {
  return r.resource_type === "local_directory";
}

/**
 * Reads the execution mode off a stored ref. An absent or unrecognised value is
 * reported as in_place, matching the server: the field is optional, and a mode
 * written by a newer client must not render as anything other than the
 * conservative default here.
 */
function executionModeOf(
  ref: LocalDirectoryResourceRef,
): LocalDirectoryExecutionMode {
  return ref.execution_mode === "worktree" ? "worktree" : "in_place";
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function inferSingleOnlineLocalDaemonId(runtimes: readonly AgentRuntime[]): string | null {
  const daemonIds = new Set<string>();
  for (const runtime of runtimes) {
    if (
      runtime.runtime_mode === "local" &&
      runtime.status === "online" &&
      runtime.daemon_id
    ) {
      daemonIds.add(runtime.daemon_id);
    }
  }
  return daemonIds.size === 1 ? [...daemonIds][0] ?? null : null;
}

/**
 * A user-typed clone URL, as opposed to a search for a workspace repository.
 * Accepts the same shapes as the server's isValidGitRepoURL: a URL with a
 * scheme, or the scp-like `[user@]host:path` shorthand — which is also how SSH
 * host aliases (`github-work:team/repo.git`) for multiple accounts are written.
 */
function looksLikeRepoUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.includes("://")) return true;
  if (/\s/.test(trimmed)) return false;
  const colon = trimmed.indexOf(":");
  if (colon <= 0 || colon === trimmed.length - 1) return false;
  // `@` only separates a user when it comes before the colon, and a host
  // must remain between the two.
  const at = trimmed.indexOf("@");
  if (at >= colon) return false;
  return at + 1 < colon;
}

const readOnlyChipClassName =
  "inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-sm bg-muted px-1.5 text-micro text-muted-foreground";
const chipClassName = cn(
  readOnlyChipClassName,
  "transition-colors hover:bg-surface-selected hover:text-foreground data-[popup-open]:bg-surface-selected data-[popup-open]:text-foreground",
);


export function ProjectResourcesSection({
  projectId,
  readOnly = false,
  defaultOpen = true,
}: {
  projectId: string;
  /** Lists the resources without adding, editing or removing (a guest's view). */
  readOnly?: boolean;
  /** Initial expanded state for the collapsible section header. */
  defaultOpen?: boolean;
}) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const workspace = useCurrentWorkspace();
  const { data: resources = [] } = useQuery(
    projectResourcesOptions(wsId, projectId),
  );

  const repos = resources.filter(isGithubRef);
  const folders = resources.filter(isLocalDirectoryRef);
  const others = resources.filter(
    (r) => !isGithubRef(r) && !isLocalDirectoryRef(r),
  );
  // The desktop picker uses its own daemon. Web can still list and edit every
  // folder, and can enter a path manually when exactly one online local daemon
  // owned by the user makes the target unambiguous.
  const desktopMode = isDesktopShell();
  // Web has no Electron preload, so a single online local daemon owned by the
  // signed-in user is the browser's only unambiguous manual-folder target.
  const { data: myRuntimes = [] } = useQuery({
    ...runtimeListOptions(wsId, "me"),
    enabled: !desktopMode && !readOnly,
  });
  const inferredWebDaemonId = desktopMode
    ? null
    : inferSingleOnlineLocalDaemonId(myRuntimes);
  const canAddFolder = (desktopMode || inferredWebDaemonId !== null) && !readOnly;

  const daemonStatus = useLocalDaemonStatus();
  const localDaemonId = daemonStatus.daemonId ?? inferredWebDaemonId;
  // A browser has no local daemon process to report; the inferred daemon is
  // the one that will receive the folder, so treat it as running.
  const effectiveDaemonStatus: LocalDaemonStatus = {
    ...daemonStatus,
    daemonId: localDaemonId,
    running: daemonStatus.running || inferredWebDaemonId !== null,
  };
  // Runtimes only name the machines folders live on, so a project without
  // folders (and a guest who cannot add one) never asks for them.
  const { data: runtimes = [] } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: folders.length > 0 || canAddFolder,
  });
  // Whether this server checks execution_mode on save at all. One declared
  // boolean, no inference — servers that predate it drop execution_mode and
  // answer 201.
  const serverValidatesWorktree = useConfigStore(
    (state) => state.localWorktreeSupported,
  );
  // Machine names and liveness come from the runtimes each daemon registers,
  // titled the same way as the runtimes page.
  const machines = useMemo(
    () =>
      buildRuntimeMachines(runtimes, {
        now: Date.now(),
        localDaemonId,
        localMachineName: daemonStatus.deviceName,
      }),
    [runtimes, localDaemonId, daemonStatus.deviceName],
  );
  const currentMachineTitle =
    (localDaemonId ? machines.find((m) => m.daemonId === localDaemonId)?.title : undefined) ??
    daemonStatus.deviceName ??
    undefined;

  const isCurrent = (folder: LocalDirectoryResource) =>
    desktopMode && localDaemonId !== null && folder.resource_ref.daemon_id === localDaemonId;
  // This computer's folder first: it is the one that applies to runs here.
  const orderedFolders = [...folders.filter(isCurrent), ...folders.filter((f) => !isCurrent(f))];
  const hasCurrentFolder = orderedFolders.some(isCurrent);

  return (
    <ObjectSection
      collapsible
      defaultOpen={defaultOpen}
      title={t(($) => $.resources.section_header)}
      count={resources.length > 0 ? resources.length : undefined}
      action={
        readOnly ? undefined : (
          <AddResourceMenu
            wsId={wsId}
            projectId={projectId}
            attachedUrls={new Set(repos.map((r) => r.resource_ref.url))}
            workspaceRepos={workspace?.repos ?? []}
            canAddFolder={canAddFolder}
            hasCurrentFolder={hasCurrentFolder}
            daemonStatus={effectiveDaemonStatus}
            desktopMode={desktopMode}
            runtimes={runtimes}
            serverValidatesWorktree={serverValidatesWorktree}
          />
        )
      }
    >
      {resources.length === 0 ? (
        <ObjectSectionEmpty
          icon={FolderGit}
          description={
            readOnly
              ? t(($) => $.resources.empty_read_only)
              : t(($) => $.resources.empty)
          }
        />
      ) : (
        <ObjectSectionCard>
          {repos.map((resource) => (
            <GithubRepoRow
              key={resource.id}
              resource={resource}
              description={
                workspace?.repos?.find((repo) => repo.url === resource.resource_ref.url)
                  ?.description
              }
              readOnly={readOnly}
            />
          ))}
          {orderedFolders.map((folder) => (
            <LocalFolderRow
              key={folder.id}
              resource={folder}
              current={isCurrent(folder)}
              currentMachineTitle={currentMachineTitle}
              machine={machines.find((m) => m.daemonId === folder.resource_ref.daemon_id)}
              serverValidatesWorktree={serverValidatesWorktree}
              readOnly={readOnly}
            />
          ))}
          {others.map((resource) => (
            <UnknownResourceRow key={resource.id} resource={resource} readOnly={readOnly} />
          ))}
        </ObjectSectionCard>
      )}
    </ObjectSection>
  );
}

// ---------------------------------------------------------------------------
// Adding

type PendingFolder = {
  path: string;
  label: string;
  mode: LocalDirectoryExecutionMode;
  sparsePaths: string;
  /** undefined = unknown (older desktop build); treated as "cannot verify". */
  isGitRepo: boolean | undefined;
};

/**
 * The section's one Add entry. A repository is searched or pasted in a
 * popover anchored to the same button; a folder goes through the system
 * picker and then a dialog that asks for the execution mode before anything
 * is created — it is part of what the user is choosing (whether tasks edit
 * this folder or hand back a branch), not a setting to discover afterwards.
 */
function AddResourceMenu({
  wsId,
  projectId,
  attachedUrls,
  workspaceRepos,
  canAddFolder,
  hasCurrentFolder,
  daemonStatus,
  desktopMode,
  runtimes,
  serverValidatesWorktree,
}: {
  wsId: string;
  projectId: string;
  attachedUrls: Set<string>;
  workspaceRepos: { url: string; description?: string | null }[];
  canAddFolder: boolean;
  hasCurrentFolder: boolean;
  daemonStatus: LocalDaemonStatus;
  desktopMode: boolean;
  runtimes: AgentRuntime[];
  serverValidatesWorktree: boolean;
}) {
  const { t } = useT("projects");
  const createResource = useCreateProjectResource(wsId, projectId);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  // The menu hands focus back to its trigger as it closes, which would pull
  // focus out of the repository popover opening in its place.
  const openingRepo = useRef(false);
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState<PendingFolder | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const daemonId = daemonStatus.daemonId;
  const daemonReady = daemonStatus.running && daemonId !== null;
  // Manual entry opens the same dialog with no path yet; the path field is the
  // first thing it asks for.
  const manualEntry = pending !== null && pending.path === "";

  // The server allows one folder per computer, so the entry explains why it
  // is unavailable rather than disappearing.
  const folderBlocker = !canAddFolder
    ? t(($) => $.resources.add_local_desktop_only)
    : !daemonReady
      ? t(($) => $.resources.local_daemon_offline_hint)
      : hasCurrentFolder
        ? t(($) => $.resources.add_local_exists)
        : null;

  const attachRepo = async (url: string, ref?: string, ghAccount = "") => {
    try {
      await createResource.mutateAsync({
        resource_type: "github_repo",
        resource_ref: {
          // Omit the key entirely when empty rather than sending "": an absent
          // ref is what "use the default branch" looks like on the wire.
          ...(ref ? { url, ref } : { url }),
          ...(ghAccount.trim() ? { gh_account: ghAccount.trim() } : {}),
        },
      });
      toast.success(t(($) => $.resources.toast_attached));
      setRepoOpen(false);
    } catch (err) {
      toast.error(errorMessage(err, t(($) => $.resources.toast_attach_failed)));
    }
  };

  const pickFolder = async () => {
    if (picking || !daemonReady) return;
    setPicking(true);
    try {
      const picked = await pickDirectory();
      if (!picked.ok) {
        if (picked.reason && picked.reason !== "cancelled") {
          toast.error(picked.error ?? t(($) => $.resources.toast_local_pick_failed));
        }
        return;
      }
      const path = picked.path ?? "";
      const validation = await validateLocalDirectory(path);
      if (!validation.ok) {
        toast.error(
          localValidationMessage(validation, {
            not_absolute: t(($) => $.resources.local_validate_not_absolute),
            not_found: t(($) => $.resources.local_validate_not_found),
            not_a_directory: t(($) => $.resources.local_validate_not_a_directory),
            not_readable: t(($) => $.resources.local_validate_not_readable),
            not_writable: t(($) => $.resources.local_validate_not_writable),
            unsupported: t(($) => $.resources.local_validate_unsupported),
            fallback: t(($) => $.resources.toast_local_pick_failed),
          }),
        );
        return;
      }
      setError(null);
      setPending({
        path,
        label: picked.basename ?? path,
        // Same preselection rule as the create-project flow: a git repo this
        // daemon can actually run worktree mode on starts on parallel,
        // anything else starts on direct. The user still confirms.
        mode:
          validation.is_git_repo === true &&
          serverValidatesWorktree &&
          runtimeAdvertisesLocalWorktree(runtimes, daemonId)
            ? "worktree"
            : "in_place",
        isGitRepo: validation.is_git_repo,
        sparsePaths: "",
      });
    } catch (err) {
      toast.error(errorMessage(err, t(($) => $.resources.toast_local_pick_failed)));
    } finally {
      setPicking(false);
    }
  };

  // A browser cannot open the desktop picker, so it asks for the path directly.
  // The server and daemon validate it when the resource is saved or claimed.
  const beginManualFolder = () => {
    if (!daemonReady) {
      toast.error(t(($) => $.resources.local_daemon_offline_hint));
      return;
    }
    setError(null);
    setPending({
      path: "",
      label: "",
      mode: serverValidatesWorktree && runtimeAdvertisesLocalWorktree(runtimes, daemonId)
        ? "worktree"
        : "in_place",
      isGitRepo: undefined,
      sparsePaths: "",
    });
  };

  const addFolder = async () => {
    if (!pending || !daemonId || saving) return;
    if (manualEntry) {
      if (!isAbsolutePathLike(pending.path)) {
        setError(t(($) => $.resources.local_validate_not_absolute));
        return;
      }
    }
    setSaving(true);
    setError(null);
    const sparsePaths =
      pending.mode === "worktree" ? parseSparsePathsText(pending.sparsePaths) : [];
    try {
      await createResource.mutateAsync({
        resource_type: "local_directory",
        resource_ref: {
          local_path: pending.path,
          daemon_id: daemonId,
          label: pending.label || lastPathPart(pending.path),
          execution_mode: pending.mode,
          ...(sparsePaths.length > 0 ? { sparse_paths: sparsePaths } : {}),
        },
      });
      toast.success(t(($) => $.resources.toast_local_attached));
      setPending(null);
    } catch (err) {
      // Keep the choice on screen: the likely failures (the one-per-machine
      // conflict, the daemon-version gate) are things the user acts on here.
      setError(errorMessage(err, t(($) => $.resources.toast_attach_failed)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={setAnchor}
          render={<ObjectSectionAction icon={Plus} disabled={picking} />}
        >
          {t(($) => $.resources.add)}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-72"
          finalFocus={() => {
            const skip = openingRepo.current;
            openingRepo.current = false;
            return !skip;
          }}
        >
          <AddMenuItem
            icon={<FolderGit />}
            title={t(($) => $.resources.add_repo)}
            hint={t(($) => $.resources.add_repo_hint)}
            onClick={() => {
              openingRepo.current = true;
              setRepoOpen(true);
            }}
          />
          <AddMenuItem
            icon={<FolderOpen />}
            title={t(($) => $.resources.add_local)}
            hint={folderBlocker ?? t(($) => $.resources.add_local_hint)}
            disabled={folderBlocker !== null}
            onClick={() => {
              if (desktopMode) {
                void pickFolder();
              } else {
                beginManualFolder();
              }
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={repoOpen} onOpenChange={setRepoOpen}>
        <PopoverContent anchor={anchor} align="end" className="w-72 p-2">
          <AddRepositoryPanel
            workspaceRepos={workspaceRepos}
            attachedUrls={attachedUrls}
            busy={createResource.isPending}
            onAttach={attachRepo}
          />
        </PopoverContent>
      </Popover>
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setPending(null);
        }}
      >
        {pending && (
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t(($) => $.resources.local_dialog_title)}</DialogTitle>
              <DialogDescription>
                {t(($) => $.resources.local_dialog_description)}
              </DialogDescription>
            </DialogHeader>
            {manualEntry ? (
              <div className="space-y-1.5">
                <label
                  className="text-caption font-medium text-muted-foreground"
                  htmlFor="manual-local-directory-path"
                >
                  {t(($) => $.resources.manual_local_path_label)}
                </label>
                <input
                  id="manual-local-directory-path"
                  type="text"
                  value={pending.path}
                  autoFocus
                  onChange={(event) =>
                    setPending({
                      ...pending,
                      path: event.target.value,
                      label: lastPathPart(event.target.value),
                    })
                  }
                  placeholder={t(($) => $.resources.manual_local_path_placeholder)}
                  spellCheck={false}
                  className="h-8 w-full rounded-md border bg-transparent px-2 font-mono text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                />
                <p className="text-micro text-muted-foreground">
                  {t(($) => $.resources.manual_local_path_hint)}
                </p>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-lg border py-2 pr-1.5 pl-2.5">
                <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body font-medium">{pending.label}</div>
                  <div className="break-all font-mono text-micro text-muted-foreground">
                    {pending.path}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={picking || saving}
                  onClick={() => void pickFolder()}
                >
                  {t(($) => $.resources.local_dialog_change)}
                </Button>
              </div>
            )}
            <div className="space-y-1.5">
              <div className="text-caption font-medium text-muted-foreground">
                {t(($) => $.resources.local_dialog_mode_label)}
              </div>
              <LocalDirectoryModeOptions
                value={pending.mode}
                onChange={(mode) => setPending({ ...pending, mode })}
                unavailableReason={worktreeUnavailableReason(
                  pending.isGitRepo,
                  serverValidatesWorktree,
                )}
              />
            </div>
            {pending.mode === "worktree" && (
              <div className="space-y-1.5">
                <label
                  className="text-caption font-medium"
                  htmlFor="pending-local-directory-sparse-paths"
                >
                  {t(($) => $.resources.sparse_paths_label)}
                </label>
                <textarea
                  id="pending-local-directory-sparse-paths"
                  value={pending.sparsePaths}
                  onChange={(event) =>
                    setPending({ ...pending, sparsePaths: event.target.value })
                  }
                  placeholder={t(($) => $.resources.sparse_paths_placeholder)}
                  rows={3}
                  className="w-full rounded-md border bg-transparent px-2 py-1.5 font-mono text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                />
                <p className="text-micro text-muted-foreground">
                  {t(($) => $.resources.sparse_paths_hint)}
                </p>
              </div>
            )}
            {error && <InlineError message={error} />}
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPending(null)}
                disabled={saving}
              >
                {t(($) => $.resources.mode_cancel)}
              </Button>
              <Button
                size="sm"
                onClick={() => void addFolder()}
                disabled={saving || (manualEntry && !pending.path.trim())}
                aria-busy={saving}
              >
                {t(($) => $.resources.mode_add)}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function AddMenuItem({
  icon,
  title,
  hint,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      onClick={onClick}
      className="items-start [&_svg]:mt-0.5"
    >
      {icon}
      <span className="min-w-0">
        <span className="block">{title}</span>
        <span className="block text-caption text-muted-foreground">{hint}</span>
      </span>
    </DropdownMenuItem>
  );
}

// ---------------------------------------------------------------------------
// Rows

function ResourceRow({
  icon: Icon,
  dim = false,
  name,
  chip,
  aside,
  menu,
}: {
  icon: typeof FolderGit;
  dim?: boolean;
  name: React.ReactNode;
  chip?: React.ReactNode;
  aside?: React.ReactNode;
  menu?: React.ReactNode;
}) {
  return (
    <div
      data-resource-row=""
      className={cn(
        "group/resource flex min-h-11 items-center gap-3 py-1.5 pr-2 pl-3 text-body",
        dim && "opacity-60",
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 items-center gap-2">
        {name}
        {chip}
      </div>
      {/* Zero basis: takes only what the name leaves, so the name never truncates first.
          Safe alignment clips overflow on the right instead of spilling over the chip. */}
      <div className="flex min-w-0 flex-1 items-center justify-end-safe gap-1 overflow-hidden text-caption text-muted-foreground">
        {aside}
      </div>
      {menu ?? <span aria-hidden="true" className="size-6 shrink-0" />}
    </div>
  );
}

/** A row's ⋯ menu: one secondary action, then Remove. */
function ResourceRowMenu({
  resource,
  name,
  copyLabel,
  copyValue,
}: {
  resource: ProjectResource;
  name: string;
  copyLabel: string;
  copyValue: string;
}) {
  const { t } = useT("projects");
  const { remove, removing } = useRemoveResource(resource);
  const copy = async () => {
    if (await copyText(copyValue)) toast.success(t(($) => $.resources.toast_copied));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <IconButton
            label={t(($) => $.resources.row_menu, { name })}
            size="icon-xs"
            disabled={removing}
            aria-busy={removing}
            className={cn(
              "text-muted-foreground",
              !removing &&
                "opacity-0 group-hover/resource:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 [@media(pointer:coarse)]:opacity-100",
            )}
          />
        }
      >
        {removing ? <Spinner className="size-3" aria-hidden="true" /> : <MoreHorizontal />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem onClick={() => void copy()}>
          <Copy className="size-3.5" />
          {copyLabel}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void remove()}>
          <Trash2 className="size-3.5" />
          {t(($) => $.resources.remove_tooltip)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function GithubRepoRow({
  resource,
  description,
  readOnly,
}: {
  resource: GithubResource;
  description?: string | null;
  readOnly: boolean;
}) {
  const { t } = useT("projects");
  const ref = resource.resource_ref;
  const display = resource.label || repoShortLabel(ref.url);
  // Workspace repository descriptions are source-of-truth metadata. They stay
  // live here rather than being copied into the resource label, while an
  // explicit resource label remains the user's preferred primary text.
  const liveDescription = resource.label ? undefined : description?.trim();

  return (
    <ResourceRow
      icon={FolderGit}
      name={
        <Tooltip>
          <TooltipTrigger
            render={
              <a
                href={ref.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 truncate font-medium hover:underline"
              >
                {display}
              </a>
            }
          />
          <TooltipContent side="top">{ref.url}</TooltipContent>
        </Tooltip>
      }
      chip={
        <>
          <GithubRefChip resource={resource} readOnly={readOnly} />
          {!readOnly && <GithubRepoPreferences resource={resource} />}
        </>
      }
      aside={liveDescription ? <span className="truncate">{liveDescription}</span> : undefined}
      menu={
        readOnly ? undefined : (
          <ResourceRowMenu
            resource={resource}
            name={display}
            copyLabel={t(($) => $.resources.copy_url)}
            copyValue={ref.url}
          />
        )
      }
    />
  );
}

function LocalFolderRow({
  resource,
  current,
  currentMachineTitle,
  machine,
  serverValidatesWorktree,
  readOnly,
}: {
  resource: LocalDirectoryResource;
  current: boolean;
  currentMachineTitle?: string;
  machine?: RuntimeMachine;
  serverValidatesWorktree: boolean;
  readOnly: boolean;
}) {
  const { t } = useT("projects");
  // The name is the folder's own (or whatever a label update stored); there is
  // deliberately no rename. A folder is identified by its path (MUL-7525).
  const display = localDirectoryLabel(resource);
  const path = resource.resource_ref.local_path;
  const MachineIcon = current ? Laptop : Monitor;
  const machineTitle = current
    ? currentMachineTitle
    : (machine?.title ?? t(($) => $.resources.local_unknown_computer));
  const machineNote = current
    ? t(($) => $.resources.local_this_computer)
    : machine !== undefined && machine.health !== "online"
      ? t(($) => $.resources.local_offline)
      : undefined;

  return (
    // Folders on other machines are de-emphasised but stay editable: dropping
    // or reconfiguring a stale registration only rewrites the resource, which
    // works from any device.
    <ResourceRow
      icon={FolderOpen}
      dim={!current}
      name={
        <Tooltip>
          <TooltipTrigger
            render={<span className="min-w-0 truncate font-medium">{display}</span>}
          />
          <TooltipContent side="top">
            <span className="font-mono text-micro">{path}</span>
          </TooltipContent>
        </Tooltip>
      }
      chip={
        <>
          <ExecutionModeChip
            resource={resource}
            serverValidatesWorktree={serverValidatesWorktree}
            readOnly={readOnly}
          />
          {(resource.resource_ref.sparse_paths?.length ?? 0) > 0 && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className={readOnlyChipClassName}>
                    {t(($) => $.resources.sparse_badge)}
                  </span>
                }
              />
              <TooltipContent side="top" className="whitespace-pre-line">
                {resource.resource_ref.sparse_paths?.join("\n")}
              </TooltipContent>
            </Tooltip>
          )}
        </>
      }
      aside={
        <>
          <MachineIcon className="size-3 shrink-0" />
          {machineTitle && <span className="truncate">{machineTitle}</span>}
          {machineTitle && machineNote && <span aria-hidden="true">·</span>}
          {machineNote && <span className="shrink-0">{machineNote}</span>}
        </>
      }
      menu={
        readOnly ? undefined : (
          <ResourceRowMenu
            resource={resource}
            name={display}
            copyLabel={t(($) => $.resources.copy_path)}
            copyValue={path}
          />
        )
      }
    />
  );
}

function UnknownResourceRow({ resource, readOnly }: { resource: ProjectResource; readOnly: boolean }) {
  const { remove, removing } = useRemoveResource(resource);
  const { t } = useT("projects");
  return (
    <ResourceRow
      icon={FolderGit}
      name={
        <span className="min-w-0 truncate text-muted-foreground">
          {resource.label || resource.resource_type}
        </span>
      }
      menu={
        readOnly ? undefined : (
          <IconButton
            label={t(($) => $.resources.remove_tooltip)}
            size="icon-xs"
            className="text-muted-foreground"
            disabled={removing}
            aria-busy={removing}
            onClick={() => void remove()}
          >
            {removing ? <Spinner className="size-3" aria-hidden="true" /> : <Trash2 />}
          </IconButton>
        )
      }
    />
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-caption text-destructive">
      <TriangleAlert className="size-3.5 mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

function useRemoveResource(resource: ProjectResource) {
  const { t } = useT("projects");
  const deleteResource = useDeleteProjectResource(
    resource.workspace_id,
    resource.project_id,
  );
  const remove = async () => {
    if (deleteResource.isPending) return;
    try {
      await deleteResource.mutateAsync(resource.id);
      toast.success(t(($) => $.resources.toast_removed));
    } catch (err) {
      toast.error(errorMessage(err, t(($) => $.resources.toast_remove_failed)));
    }
  };
  return { remove, removing: deleteResource.isPending };
}

/**
 * One field for both ways of adding a repository: typing filters the
 * workspace's repositories, and a pasted clone URL turns the panel into an
 * attach form for that URL.
 */
function AddRepositoryPanel({
  workspaceRepos,
  attachedUrls,
  busy,
  onAttach,
}: {
  workspaceRepos: { url: string; description?: string | null }[];
  attachedUrls: Set<string>;
  busy: boolean;
  onAttach: (url: string, ref?: string, ghAccount?: string) => Promise<void>;
}) {
  const { t } = useT("projects");
  const [query, setQuery] = useState("");
  const [ref, setRef] = useState("");
  const [sshHostAlias, setSSHHostAlias] = useState("");
  const [ghAccount, setGhAccount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const isUrl = looksLikeRepoUrl(query);
  const refInvalid = isUrl && githubRefHasError(ref);

  // Someone who wants a branch copies it out of the address bar, so a pasted
  // .../tree/<branch> URL is split into its two halves rather than stored
  // whole as a clone URL that does not exist. Changing the URL also replaces
  // the branch field, so a plain clone URL cannot inherit the previous ref.
  const handleQueryChange = (next: string) => {
    if (!looksLikeRepoUrl(next)) {
      setQuery(next);
      setRef("");
      return;
    }
    const split = splitGithubUrlRef(next);
    setQuery(split.url);
    setRef(split.ref ?? "");
  };

  const submitUrl = async () => {
    const url = query.trim();
    if (!url || refInvalid || submitting) return;
    const resolved = applyGitHubSSHHostAlias(url, sshHostAlias);
    if (sshHostAlias.trim() && !resolved.applied) {
      toast.error(t(($) => $.resources.ssh_alias_invalid_url));
      return;
    }
    setSubmitting(true);
    try {
      await onAttach(resolved.url, ref.trim() || undefined, ghAccount);
    } finally {
      setSubmitting(false);
    }
  };

  const search = query.trim().toLowerCase();
  const filtered = workspaceRepos.filter((repo) =>
    repo.url.toLowerCase().includes(search),
  );
  const InputIcon = isUrl ? Link2 : Search;

  return (
    <div className="space-y-2">
      <div className="relative">
        <InputIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="text"
          value={query}
          autoFocus
          onChange={(e) => handleQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Enter" && isUrl) {
              e.preventDefault();
              void submitUrl();
            }
          }}
          spellCheck={false}
          aria-label={t(($) => $.resources.repos_input_placeholder)}
          placeholder={t(($) => $.resources.repos_input_placeholder)}
          className="h-8 w-full rounded-md border bg-transparent pl-7 pr-2 text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>
      {isUrl ? (
        <div className="space-y-2">
          {/* The default branch is the right answer often enough that this
              must not read as a second required step — it is prefilled from
              a /tree/ URL and otherwise left empty. */}
          <GithubRefField
            id="attach-repo-ref"
            value={ref}
            onChange={setRef}
            onSubmit={() => void submitUrl()}
          />
          <div className="space-y-1">
            <input
              type="text"
              value={sshHostAlias}
              onChange={(e) => setSSHHostAlias(e.target.value)}
              aria-label={t(($) => $.resources.ssh_alias_label)}
              placeholder={t(($) => $.resources.ssh_alias_placeholder)}
              spellCheck={false}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
            />
            <p className="text-micro text-muted-foreground">
              {t(($) => $.resources.ssh_alias_hint)}
            </p>
          </div>
          <div className="space-y-1">
            <input
              type="text"
              value={ghAccount}
              onChange={(e) => setGhAccount(e.target.value)}
              aria-label={t(($) => $.resources.gh_account_label)}
              placeholder={t(($) => $.resources.gh_account_placeholder)}
              spellCheck={false}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
            />
            <p className="text-micro text-muted-foreground">
              {t(($) => $.resources.gh_account_hint)}
            </p>
          </div>
          <Button
            size="sm"
            className="w-full"
            disabled={refInvalid || submitting || busy}
            onClick={() => void submitUrl()}
          >
            <Plus />
            <span className="truncate">
              {t(($) => $.resources.repos_add_url, {
                repo: repoShortLabel(query.trim()),
              })}
            </span>
          </Button>
        </div>
      ) : (
        workspaceRepos.length > 0 && (
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {filtered.length === 0 && search && (
              <p className="py-2 text-center text-caption text-muted-foreground">
                {t(($) => $.resources.repos_search_empty)}
              </p>
            )}
            {filtered.map((repo) => {
              const isAttached = attachedUrls.has(repo.url);
              const isDisabled = isAttached || busy;
              return (
                // aria-disabled instead of `disabled` so hover still reaches
                // the tooltip trigger on attached rows (browsers suppress
                // pointer events on disabled form controls).
                <button
                  key={repo.url}
                  type="button"
                  aria-disabled={isDisabled}
                  onClick={() => {
                    if (isDisabled) return;
                    void onAttach(repo.url);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-caption text-left hover:bg-accent transition-colors aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent"
                >
                  <FolderGit className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="block truncate">
                            {repoShortLabel(repo.url)}
                          </span>
                        }
                      />
                      <TooltipContent side="top">{repo.url}</TooltipContent>
                    </Tooltip>
                    {repo.description?.trim() && (
                      <span className="block truncate text-micro text-muted-foreground">
                        {repo.description.trim()}
                      </span>
                    )}
                  </span>
                  {isAttached && (
                    <span className="text-micro text-muted-foreground">
                      {t(($) => $.resources.attached_badge)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}


/**
 * The branch a repository's tasks start from, editable in place.
 *
 * Always rendered, showing "Default branch" when nothing is pinned: without
 * it, clearing a branch makes the line vanish, which reads the same as the
 * setting never having existed.
 */
function GithubRefChip({ resource, readOnly }: { resource: GithubResource; readOnly: boolean }) {
  const { t } = useT("projects");
  const updateResource = useUpdateProjectResource(
    resource.workspace_id,
    resource.project_id,
  );
  const ref = resource.resource_ref;
  const current = ref.ref ?? "";
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = githubRefHasError(draft);

  const handleOpenChange = (next: boolean) => {
    if (saving) return;
    setOpen(next);
    if (next) {
      setDraft(current);
      setError(null);
    }
  };

  const save = async () => {
    if (saving || invalid) return;
    const next = draft.trim();
    if (next === current) {
      setOpen(false);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateResource.mutateAsync({
        resourceId: resource.id,
        data: {
          // Spread first so the url and any other ref field survive the edit —
          // the server replaces the whole ref, it does not deep-merge. Clearing
          // drops the key, which is how the default branch is restored.
          resource_ref: next ? { ...ref, ref: next } : { ...ref, ref: undefined },
        },
      });
      toast.success(
        next
          ? t(($) => $.resources.toast_ref_updated)
          : t(($) => $.resources.toast_ref_cleared),
      );
      setOpen(false);
    } catch (err) {
      // Stay open so the rejected value is still there to fix.
      setError(errorMessage(err, t(($) => $.resources.toast_ref_update_failed)));
    } finally {
      setSaving(false);
    }
  };

  if (readOnly) {
    return (
      <span className={cn(readOnlyChipClassName, current && "text-foreground")}>
        <GitBranch className="size-3 shrink-0" />
        <span className={cn("max-w-32 truncate", current && "font-mono")}>
          {current || t(($) => $.resources.ref_default_label)}
        </span>
      </span>
    );
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <TooltipHint label={t(($) => $.resources.ref_edit_tooltip)}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className={cn(chipClassName, current && "text-foreground")}
            >
              <GitBranch className="size-3 shrink-0" />
              <span className={cn("max-w-32 truncate", current && "font-mono")}>
                {current || t(($) => $.resources.ref_default_label)}
              </span>
            </button>
          }
        />
      </TooltipHint>
      <PopoverContent align="start" className="w-72 gap-3 p-3">
        <GithubRefField
          value={draft}
          onChange={setDraft}
          onSubmit={() => void save()}
          autoFocus
        />
        {/* The ref is read when a task is claimed, so this is the one thing
            the change does NOT do — and the first thing people worry about. */}
        <p className="text-micro text-muted-foreground">
          {t(($) => $.resources.ref_running_note)}
        </p>
        {error && <InlineError message={error} />}
        <div className="flex justify-end gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={saving}
          >
            {t(($) => $.resources.ref_cancel)}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={saving || invalid}>
            {t(($) => $.resources.ref_save)}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
/**
 * Edits the URL and account of an attached repository. Both are read when a
 * task is claimed, so changing them does not affect runs already queued.
 */
function GithubRepoPreferences({ resource }: { resource: GithubResource }) {
  const { t } = useT("projects");
  const updateResource = useUpdateProjectResource(
    resource.workspace_id,
    resource.project_id,
  );
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState(resource.resource_ref.url);
  const [ghAccount, setGhAccount] = useState(resource.resource_ref.gh_account ?? "");
  const [sshHostAlias, setSSHHostAlias] = useState("");

  const handleOpenChange = (next: boolean) => {
    if (saving) return;
    setOpen(next);
    if (next) {
      setUrl(resource.resource_ref.url);
      setGhAccount(resource.resource_ref.gh_account ?? "");
      setSSHHostAlias("");
      setError(null);
    }
  };

  const save = async () => {
    if (saving) return;
    const resolved = applyGitHubSSHHostAlias(url.trim(), sshHostAlias);
    if (!resolved.url) {
      setError(t(($) => $.resources.ref_error_format));
      return;
    }
    if (sshHostAlias.trim() && !resolved.applied) {
      setError(t(($) => $.resources.ssh_alias_invalid_url));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateResource.mutateAsync({
        resourceId: resource.id,
        // Spread first so every other ref field survives the edit — the server
        // replaces the whole ref, it does not deep-merge.
        data: {
          resource_ref: {
            ...resource.resource_ref,
            url: resolved.url,
            ...(ghAccount.trim() ? { gh_account: ghAccount.trim() } : {}),
            ...(ghAccount.trim() ? {} : { gh_account: undefined }),
          },
        },
      });
      toast.success(t(($) => $.resources.toast_github_updated));
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err, t(($) => $.resources.toast_ref_update_failed)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <TooltipHint label={t(($) => $.resources.github_edit_tooltip)}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={t(($) => $.resources.github_edit_tooltip)}
            >
              <Pencil className="size-3" />
            </button>
          }
        />
      </TooltipHint>
      <PopoverContent align="start" className="w-96 gap-2 p-3">
        <div className="space-y-1">
          <label
            className="text-caption font-medium text-muted-foreground"
            htmlFor={`github-repo-url-${resource.id}`}
          >
            {t(($) => $.resources.github_remote_url_label)}
          </label>
          <input
            id={`github-repo-url-${resource.id}`}
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            spellCheck={false}
            className="h-8 w-full rounded-md border bg-transparent px-2 text-caption outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>
        <div className="space-y-1">
          <label
            className="text-caption font-medium text-muted-foreground"
            htmlFor={`github-repo-ssh-alias-${resource.id}`}
          >
            {t(($) => $.resources.ssh_alias_label)}
          </label>
          <input
            id={`github-repo-ssh-alias-${resource.id}`}
            type="text"
            value={sshHostAlias}
            onChange={(event) => setSSHHostAlias(event.target.value)}
            placeholder={t(($) => $.resources.ssh_alias_placeholder)}
            spellCheck={false}
            className="h-8 w-full rounded-md border bg-transparent px-2 text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
          />
          <p className="text-micro text-muted-foreground">
            {t(($) => $.resources.ssh_alias_hint)}
          </p>
        </div>
        <div className="space-y-1">
          <label
            className="text-caption font-medium text-muted-foreground"
            htmlFor={`github-repo-account-${resource.id}`}
          >
            {t(($) => $.resources.gh_account_label)}
          </label>
          <input
            id={`github-repo-account-${resource.id}`}
            type="text"
            value={ghAccount}
            onChange={(event) => setGhAccount(event.target.value)}
            placeholder={t(($) => $.resources.gh_account_placeholder)}
            spellCheck={false}
            className="h-8 w-full rounded-md border bg-transparent px-2 text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
          />
          <p className="text-micro text-muted-foreground">
            {t(($) => $.resources.gh_account_hint)}
          </p>
        </div>
        {error && <InlineError message={error} />}
        <div className="flex justify-end gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={saving}
          >
            {t(($) => $.resources.ref_cancel)}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={saving}>
            {t(($) => $.resources.ref_save)}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
/**
 * How runs use a folder, always visible — "direct" included — because it is
 * the first thing someone asks when a task queues (or does not). Picking an
 * option saves it; a server rejection stays inline so the choice can be fixed.
 */
function ExecutionModeChip({
  resource,
  serverValidatesWorktree,
  readOnly,
}: {
  resource: LocalDirectoryResource;
  serverValidatesWorktree: boolean;
  readOnly: boolean;
}) {
  const { t } = useT("projects");
  const updateResource = useUpdateProjectResource(
    resource.workspace_id,
    resource.project_id,
  );
  const ref = resource.resource_ref;
  const mode = executionModeOf(ref);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sparseDraft, setSparseDraft] = useState<string | null>(null);

  const sparsePaths = ref.sparse_paths ?? [];
  const sparseText = sparseDraft ?? sparsePaths.join("\n");

  const handleOpenChange = (next: boolean) => {
    if (saving) return;
    setOpen(next);
    if (next) setError(null);
    if (!next) setSparseDraft(null);
  };

  const save = async (next: LocalDirectoryExecutionMode, sparse: string[]) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateResource.mutateAsync({
        resourceId: resource.id,
        // Spread first so every other ref field survives the edit — the server
        // replaces the whole ref, it does not deep-merge.
        data: {
          resource_ref: {
            ...ref,
            execution_mode: next,
            ...(sparse.length > 0 ? { sparse_paths: sparse } : {}),
            ...(sparse.length === 0 ? { sparse_paths: undefined } : {}),
          },
        },
      });
      toast.success(t(($) => $.resources.toast_local_mode_updated));
      setSparseDraft(null);
      setOpen(false);
    } catch (err) {
      // The most likely failure is the server's daemon-version gate; closing
      // would leave a toast and no way to act on it.
      setError(errorMessage(err, t(($) => $.resources.toast_local_mode_update_failed)));
    } finally {
      setSaving(false);
    }
  };

  const choose = (next: LocalDirectoryExecutionMode) => {
    if (saving) return;
    if (next === mode && sparseDraft === null) {
      setOpen(false);
      return;
    }
    void save(next, next === "worktree" ? parseSparsePathsText(sparseText) : []);
  };

  const badge = (
    <>
      {mode === "worktree" ? (
        <GitBranch className="size-3 shrink-0" />
      ) : (
        <Pencil className="size-3 shrink-0" />
      )}
      {mode === "worktree"
        ? t(($) => $.resources.mode_badge_worktree)
        : t(($) => $.resources.mode_badge_in_place)}
    </>
  );

  if (readOnly) {
    return <span className={cn(readOnlyChipClassName, "text-foreground")}>{badge}</span>;
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <TooltipHint label={t(($) => $.resources.mode_edit_tooltip)}>
        <PopoverTrigger
          render={
            <button type="button" className={cn(chipClassName, "text-foreground")}>
              {badge}
            </button>
          }
        />
      </TooltipHint>
      <PopoverContent align="start" className="w-80 gap-2 p-2">
        {/* The path is already saved, so there is nothing to re-validate from
            the browser; unknown git status keeps the option available and the
            daemon has the final say. */}
        <LocalDirectoryModeOptions
          value={mode}
          onChange={choose}
          unavailableReason={worktreeUnavailableReason(undefined, serverValidatesWorktree)}
        />
        {mode === "worktree" && (
          <div className="space-y-1.5">
            <label
              className="text-caption font-medium"
              htmlFor={`local-directory-sparse-paths-${resource.id}`}
            >
              {t(($) => $.resources.sparse_paths_label)}
            </label>
            <textarea
              id={`local-directory-sparse-paths-${resource.id}`}
              value={sparseText}
              onChange={(event) => setSparseDraft(event.target.value)}
              placeholder={t(($) => $.resources.sparse_paths_placeholder)}
              rows={3}
              className="w-full rounded-md border bg-transparent px-2 py-1.5 font-mono text-caption outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
            />
            <div className="flex items-start justify-between gap-2">
              <p className="text-micro text-muted-foreground">
                {t(($) => $.resources.sparse_paths_hint)}
              </p>
              <Button
                size="xs"
                disabled={saving || sparseText === sparsePaths.join("\n")}
                onClick={() => void save(mode, parseSparsePathsText(sparseText))}
              >
                {t(($) => $.resources.ref_save)}
              </Button>
            </div>
          </div>
        )}
        {error && <InlineError message={error} />}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Which blocker (if any) applies to the worktree option.
 *
 * `isGitRepo === false` is a hard no — the daemon would fail every task on that
 * folder. `undefined` means we could not check (an older desktop build, or an
 * existing row whose path was validated at pick time), and is deliberately
 * permissive: the daemon re-checks authoritatively, so guessing "not a repo"
 * here would block a perfectly valid setup.
 *
 * Daemon capability is deliberately absent. It is the server's question, asked
 * on save; predicting it here is what produced an unfixable blocker for a user
 * already on the newest release (#7113). Deferring to the server does require
 * knowing it will answer, though — `serverValidates` is the server saying so.
 */
function worktreeUnavailableReason(
  isGitRepo: boolean | undefined,
  serverValidates: boolean,
): WorktreeUnavailableReason | undefined {
  if (isGitRepo === false) return "not_git";
  if (!serverValidates) return "server_outdated";
  return undefined;
}

function localValidationMessage(
  result: ValidateLocalDirectoryResult,
  strings: {
    not_absolute: string;
    not_found: string;
    not_a_directory: string;
    not_readable: string;
    not_writable: string;
    unsupported: string;
    fallback: string;
  },
): string {
  switch (result.reason) {
    case "not_absolute":
      return strings.not_absolute;
    case "not_found":
      return strings.not_found;
    case "not_a_directory":
      return strings.not_a_directory;
    case "not_readable":
      return strings.not_readable;
    case "not_writable":
      return strings.not_writable;
    case "unsupported":
      return strings.unsupported;
    case "error":
    default:
      return result.error ?? strings.fallback;
  }
}

// Paths typed by hand arrive one per line (or comma separated); repeats and
// blanks are noise, so collapse them here instead of sending them to the daemon.
function parseSparsePathsText(value: string): string[] {
  const seen = new Set<string>();
  for (const part of value.split(/[\n,]/)) {
    const trimmed = part.trim().replace(/^["']|["']$/g, "");
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

function isAbsolutePathLike(path: string): boolean {
  const trimmed = path.trim();
  return trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed);
}

function lastPathPart(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) || trimmed : trimmed;
}
