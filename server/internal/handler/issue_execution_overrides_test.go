package handler

import (
	"net/http"
	"testing"
)

func TestUpdateIssueExecutionOverrides(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	runtimeID := dbfx.Runtime(t, "execution override runtime")
	agentID := dbfx.Agent(t, "execution override agent", runtimeID)
	issueID := dbfx.Issue(t, "execution overrides")

	var updated IssueResponse
	putIssueForTest(t, issueID, map[string]any{
		"agent_execution_overrides": []map[string]any{{
			"agent_id":   agentID,
			"runtime_id": runtimeID,
			"model":      "override-model",
		}},
	}).Want(http.StatusOK).JSON(&updated)
	if len(updated.AgentExecutionOverrides) != 1 {
		t.Fatalf("overrides = %+v, want one entry", updated.AgentExecutionOverrides)
	}
	entry := updated.AgentExecutionOverrides[0]
	if entry.AgentID != agentID || entry.RuntimeID != runtimeID || entry.Model != "override-model" {
		t.Fatalf("entry = %+v, want the requested pin", entry)
	}

	// GET returns the durable list too.
	if got := getIssueForTest(t, issueID); len(got.AgentExecutionOverrides) != 1 {
		t.Fatalf("GET overrides = %+v, want one entry", got.AgentExecutionOverrides)
	}

	// Explicit null clears the list.
	var cleared IssueResponse
	putIssueForTest(t, issueID, map[string]any{"agent_execution_overrides": nil}).
		Want(http.StatusOK).JSON(&cleared)
	if len(cleared.AgentExecutionOverrides) != 0 {
		t.Fatalf("cleared overrides = %+v, want empty", cleared.AgentExecutionOverrides)
	}

	// Omitting the field preserves the existing list.
	putIssueForTest(t, issueID, map[string]any{
		"agent_execution_overrides": []map[string]any{{"agent_id": agentID, "runtime_id": runtimeID}},
	}).Want(http.StatusOK)
	var preserved IssueResponse
	putIssueForTest(t, issueID, map[string]any{"title": "execution overrides renamed"}).
		Want(http.StatusOK).JSON(&preserved)
	if len(preserved.AgentExecutionOverrides) != 1 {
		t.Fatalf("preserved overrides = %+v, want one entry", preserved.AgentExecutionOverrides)
	}
}

func TestUpdateIssueExecutionOverridesValidation(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	runtimeID := dbfx.Runtime(t, "execution override validation runtime")
	agentID := dbfx.Agent(t, "execution override validation agent", runtimeID)
	issueID := dbfx.Issue(t, "execution override validation")

	cases := []struct {
		name   string
		value  any
		status int
	}{
		{"unknown agent", []map[string]any{{"agent_id": "00000000-0000-0000-0000-000000000001", "runtime_id": runtimeID}}, http.StatusBadRequest},
		{"unknown runtime", []map[string]any{{"agent_id": agentID, "runtime_id": "00000000-0000-0000-0000-000000000002"}}, http.StatusBadRequest},
		{"duplicate agent", []map[string]any{
			{"agent_id": agentID, "runtime_id": runtimeID},
			{"agent_id": agentID, "runtime_id": runtimeID},
		}, http.StatusBadRequest},
		{
			"too many entries",
			func() []map[string]any {
				entries := make([]map[string]any, 0, maxIssueExecutionOverrides+1)
				for i := 0; i <= maxIssueExecutionOverrides; i++ {
					entries = append(entries, map[string]any{"agent_id": agentID, "runtime_id": runtimeID})
				}
				return entries
			}(),
			http.StatusBadRequest,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			putIssueForTest(t, issueID, map[string]any{"agent_execution_overrides": tc.value}).Want(tc.status)
		})
	}

	// A valid entry still lands after the refused writes.
	var updated IssueResponse
	putIssueForTest(t, issueID, map[string]any{
		"agent_execution_overrides": []map[string]any{{"agent_id": agentID, "runtime_id": runtimeID}},
	}).Want(http.StatusOK).JSON(&updated)
	if len(updated.AgentExecutionOverrides) != 1 {
		t.Fatalf("overrides = %+v, want one entry", updated.AgentExecutionOverrides)
	}
}
