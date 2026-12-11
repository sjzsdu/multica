// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { Agent, AgentRuntime } from "@multica/core/types";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../../locales/en/common.json";
import enRuntimes from "../../locales/en/runtimes.json";
import type { RuntimeMachine } from "./runtime-machines";

const TEST_RESOURCES = {
  en: { common: enCommon, runtimes: enRuntimes },
};

const { ApiError, apiDeleteMachine } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    body: unknown;
    constructor(message: string, status: number, body: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }
  return { ApiError, apiDeleteMachine: vi.fn() };
});

vi.mock("@multica/core/api", () => ({
  api: { deleteMachine: (...args: unknown[]) => apiDeleteMachine(...args) },
  ApiError,
}));

vi.mock("@multica/core/runtimes", () => ({
  runtimeDisplayLabel: (runtime: AgentRuntime) => runtime.name,
  runtimeProfileListOptions: () => ({ queryKey: ["runtime-profiles"] }),
}));

vi.mock("@multica/core/runtimes/mutations", () => ({
  useDeleteMachine: () => ({
    isPending: false,
    mutate: vi.fn(),
    mutateAsync: (vars: {
      daemonId: string;
      runtimeMode: string;
      expectedActiveAgentIds: string[];
    }) =>
      apiDeleteMachine(vars.daemonId, vars.runtimeMode, vars.expectedActiveAgentIds),
  }),
}));

vi.mock("@tanstack/react-query", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-query")>(
      "@tanstack/react-query",
    );
  return {
    ...actual,
    useQuery: vi.fn(() => ({ data: [], isLoading: false })),
  };
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { useQuery } from "@tanstack/react-query";
import { DeleteMachineDialog } from "./delete-machine-dialog";

const mockedUseQuery = vi.mocked(useQuery);

function makeRuntime(overrides: Partial<AgentRuntime> = {}): AgentRuntime {
  return {
    id: "rt-1",
    workspace_id: "ws-1",
    daemon_id: "daemon-1",
    name: "Claude (Studio Mac)",
    runtime_mode: "local",
    provider: "claude",
    launch_header: "",
    status: "offline",
    device_info: "Studio Mac · claude 1.0.0",
    metadata: {},
    owner_id: "user-me",
    visibility: "private",
    last_seen_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    workspace_id: "ws-1",
    runtime_id: "rt-1",
    name: `Agent ${id}`,
    description: "",
    instructions: "",
    avatar_url: null,
    runtime_mode: "local",
    runtime_config: {},
    custom_args: [],
    visibility: "private",
    permission_mode: "private",
    invocation_targets: [],
    status: "idle",
    max_concurrent_tasks: 1,
    model: "claude-sonnet-4-5",
    owner_id: "user-me",
    skills: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function makeMachine(runtimes: AgentRuntime[]): RuntimeMachine {
  return {
    id: "local:daemon-1",
    daemonId: "daemon-1",
    title: "Studio Mac",
    subtitle: null,
    deviceSummary: null,
    deviceInfo: null,
    cliVersion: null,
    launchedBy: null,
    mode: "local",
    section: "local",
    isCurrent: false,
    health: "offline",
    runtimes,
    onlineCount: 0,
    issueCount: 0,
    runningCount: 0,
    queuedCount: 0,
    providerNames: ["claude"],
    lastSeenAt: null,
  };
}

function renderDialog({
  runtimes = [makeRuntime(), makeRuntime({ id: "rt-2", name: "Codex (Studio Mac)", provider: "codex" })],
  cachedAgents = [],
  onDeleted = vi.fn(),
}: {
  runtimes?: AgentRuntime[];
  cachedAgents?: Agent[];
  onDeleted?: () => void;
} = {}) {
  mockedUseQuery.mockImplementation(((queryArg: unknown) => {
    const q = queryArg as { queryKey?: readonly unknown[] };
    const key = q?.queryKey ?? [];
    if (key[key.length - 1] === "agents") {
      return { data: cachedAgents, isLoading: false } as unknown as ReturnType<typeof useQuery>;
    }
    return { data: [], isLoading: false } as unknown as ReturnType<typeof useQuery>;
  }) as unknown as typeof useQuery);

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <QueryClientProvider client={qc}>
        <DeleteMachineDialog
          open
          onOpenChange={vi.fn()}
          machine={makeMachine(runtimes)}
          wsId="ws-1"
          onDeleted={onDeleted}
        />
      </QueryClientProvider>
    </I18nProvider>,
  );
  return { onDeleted };
}

describe("DeleteMachineDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists every runtime, gates the confirm on the unbind checkbox, and deletes the machine once", async () => {
    const agent = makeAgent("a-1", { name: "Alpha" });
    const { onDeleted } = renderDialog({ cachedAgents: [agent] });

    expect(screen.getByText("Delete this machine?")).toBeInTheDocument();
    expect(screen.getByText("Claude (Studio Mac)")).toBeInTheDocument();
    expect(screen.getByText("Codex (Studio Mac)")).toBeInTheDocument();
    expect(screen.getByText("Alpha")).toBeInTheDocument();

    const confirm = screen.getByRole("button", { name: "Delete machine" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox"));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(apiDeleteMachine).toHaveBeenCalledWith("daemon-1", "local", ["a-1"]),
    );
    expect(onDeleted).toHaveBeenCalled();
  });

  it("refreshes the plan and asks again when the server reports a changed agent set", async () => {
    apiDeleteMachine.mockRejectedValueOnce(
      new ApiError("plan changed", 409, {
        code: "runtime_delete_plan_changed",
        active_agents: [makeAgent("a-2", { name: "Beta" })],
      }),
    );
    const { onDeleted } = renderDialog();

    // With no cached agents the dialog starts in the light mode.
    fireEvent.click(screen.getByRole("button", { name: "Delete machine" }));

    expect(await screen.findByText("Beta")).toBeInTheDocument();
    expect(screen.getByText(/changed while this dialog was open/)).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Delete machine" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("turns the custom-runtime refusal into a named blocker instead of a generic failure", async () => {
    apiDeleteMachine.mockRejectedValueOnce(
      new ApiError("custom runtime", 409, { code: "machine_has_custom_runtimes" }),
    );
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Delete machine" }));

    expect(
      await screen.findByText(/This machine hosts a custom runtime/),
    ).toBeInTheDocument();
    expect(
      (screen.getByRole("button", { name: "Delete machine" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
