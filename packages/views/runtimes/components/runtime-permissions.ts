import type { AgentRuntime, RuntimeProfile } from "@multica/core/types";
import { isPendingCustomRuntime } from "./pending-runtime";

/**
 * Whether the viewer may delete this runtime from a list row or the machine
 * header. A runtime started from a custom profile is removed by deleting its
 * workspace profile, which only admins can do; any other runtime can be
 * deleted by its owner or an admin once it has registered.
 */
export function canDeleteRuntime({
  runtime,
  profile,
  isAdmin,
  userId,
}: {
  runtime: AgentRuntime;
  profile: RuntimeProfile | null;
  isAdmin: boolean;
  userId: string | null | undefined;
}): boolean {
  if (runtime.profile_id) return isAdmin && !!profile;
  return (
    !isPendingCustomRuntime(runtime) &&
    (isAdmin || (!!userId && runtime.owner_id === userId))
  );
}

/**
 * Whether the viewer may delete a whole machine. A machine is a grouping of
 * every runtime one daemon registered, so the action needs delete permission
 * on all of them. Profile-backed runtimes are excluded: the server refuses to
 * remove an instance on its own because the profile is workspace-wide.
 */
export function canDeleteMachine({
  runtimes,
  isAdmin,
  userId,
}: {
  runtimes: AgentRuntime[];
  isAdmin: boolean;
  userId: string | null | undefined;
}): boolean {
  return (
    runtimes.length > 0 &&
    runtimes.every(
      (runtime) =>
        !runtime.profile_id &&
        canDeleteRuntime({ runtime, profile: null, isAdmin, userId }),
    )
  );
}
