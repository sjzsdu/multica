import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Issue } from "@multica/core/types";
import { IssueExecutionSettingsSection } from "./issue-execution-settings-section";

const mutateAsync = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey[0] === "agents"
      ? [{ id: "agent-1", name: "Reviewer", owner_id: "user-1", archived_at: null }]
      : queryKey[0] === "runtimes"
        ? [{ id: "runtime-1", name: "Laptop", custom_name: null, provider: "codex", status: "online", owner_id: "user-1", visibility: "private" }]
        : [],
  }),
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/issues/mutations", () => ({ useUpdateIssue: () => ({ mutateAsync }) }));
vi.mock("@multica/core/runtimes/queries", () => ({ runtimeListOptions: () => ({ queryKey: ["runtimes"] }) }));
vi.mock("@multica/core/workspace/queries", () => ({ agentListOptions: () => ({ queryKey: ["agents"] }) }));
vi.mock("../../agents/components/inspector/model-picker", () => ({ ModelPicker: () => null }));
vi.mock("../../runtimes/components/provider-logo", () => ({ ProviderLogo: () => null }));
vi.mock("../../i18n", () => ({
  useT: () => ({
    t: (selector: (dict: unknown) => unknown) =>
      selector({
        execution_settings: {
          section_title: "Execution settings",
          add: "Add agent override",
          empty: "No overrides",
          persist_hint: "Applies to future runs",
          select_agent: "Select an agent",
          select_runtime: "Select a runtime",
          cancel: "Cancel",
          remove: "Remove override",
          update_failed: "Failed to update",
        },
      }),
  }),
}));

const issue = (overrides: Issue["agent_execution_overrides"]): Issue => ({
  id: "issue-1",
  agent_execution_overrides: overrides,
} as Issue);

describe("IssueExecutionSettingsSection", () => {
  it("renders an existing override and removes it through the update mutation", () => {
    render(
      <IssueExecutionSettingsSection
        issue={issue([{ agent_id: "agent-1", runtime_id: "runtime-1", model: "m" }])}
        canEdit
      />,
    );
    expect(screen.getByText("Execution settings")).toBeTruthy();
    expect(screen.getByText("Reviewer")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Remove override"));
    expect(mutateAsync).toHaveBeenCalledWith({
      id: "issue-1",
      agent_execution_overrides: [],
    });
  });

  it("shows the empty hint when the issue has no overrides", () => {
    render(<IssueExecutionSettingsSection issue={issue([])} canEdit />);
    fireEvent.click(screen.getByText("Execution settings"));
    expect(screen.getByText("No overrides")).toBeTruthy();
  });
});
