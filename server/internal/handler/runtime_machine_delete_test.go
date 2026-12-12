package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
)

// DeleteMachine is the batch form of runtime deletion: one confirmation for
// every runtime a daemon registered. These tests pin the parts a partial or
// half-applied delete would break — all runtimes go, bound agents are only
// unbound, and a profile-backed instance refuses the whole machine instead of
// deleting a workspace-wide profile by accident.

func insertMachineRuntime(t *testing.T, ctx context.Context, daemonID, mode, name string) string {
	t.Helper()
	// agent_runtime_workspace_daemon_provider_key allows one built-in runtime
	// per (workspace, daemon, provider), so each fixture row needs its own
	// provider to put several runtimes on the same machine.
	provider := "machine-delete-test-" + uuid.NewString()[:8]
	var runtimeID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO agent_runtime (
			workspace_id, daemon_id, name, runtime_mode, provider, status,
			device_info, metadata, owner_id, last_seen_at
		)
		VALUES ($1, $2, $3, $4, $7, 'offline', $5, '{}'::jsonb, $6, now())
		RETURNING id
	`, testWorkspaceID, daemonID, name, mode, name+" device", testUserID, provider).Scan(&runtimeID); err != nil {
		t.Fatalf("insert machine runtime: %v", err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM agent WHERE runtime_id = $1`, runtimeID)
		testPool.Exec(context.Background(), `DELETE FROM agent_runtime WHERE id = $1`, runtimeID)
	})
	return runtimeID
}

func postDeleteMachine(t *testing.T, daemonID, mode string, expectedActiveAgents []string) map[string]any {
	t.Helper()
	w := httptest.NewRecorder()
	req := newRequest("POST", "/api/runtimes/delete-machine", map[string]any{
		"daemon_id":                 daemonID,
		"runtime_mode":              mode,
		"expected_active_agent_ids": expectedActiveAgents,
	})
	testHandler.DeleteMachine(w, req)

	var body map[string]any
	if err := json.NewDecoder(w.Body).Decode(&body); err != nil {
		t.Fatalf("decode response (status %d): %v", w.Code, err)
	}
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %v", w.Code, body)
	}
	return body
}

func countMachineRuntimes(t *testing.T, ctx context.Context, daemonID string) int {
	t.Helper()
	var count int
	if err := testPool.QueryRow(ctx,
		`SELECT count(*) FROM agent_runtime WHERE workspace_id = $1 AND daemon_id = $2`,
		testWorkspaceID, daemonID,
	).Scan(&count); err != nil {
		t.Fatalf("count machine runtimes: %v", err)
	}
	return count
}

func TestDeleteMachine_RemovesEveryRuntimeAndUnbindsAgents(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	daemonID := "machine-delete-" + uuid.NewString()
	first := insertMachineRuntime(t, ctx, daemonID, "local", "Machine Delete One")
	insertMachineRuntime(t, ctx, daemonID, "local", "Machine Delete Two")
	agentID := createCascadeFixtureAgent(t, ctx, first, "Machine Delete Agent")

	body := postDeleteMachine(t, daemonID, "local", []string{agentID})

	if got := countMachineRuntimes(t, ctx, daemonID); got != 0 {
		t.Fatalf("expected every runtime on the machine to be gone, %d left", got)
	}
	if got, _ := body["runtimes_deleted"].(float64); got != 2 {
		t.Fatalf("runtimes_deleted = %v, want 2", body["runtimes_deleted"])
	}
	if got, _ := body["agents_unbound"].(float64); got != 1 {
		t.Fatalf("agents_unbound = %v, want 1", body["agents_unbound"])
	}

	var boundRuntime *string
	if err := testPool.QueryRow(ctx,
		`SELECT runtime_id::text FROM agent WHERE id = $1`, agentID,
	).Scan(&boundRuntime); err != nil {
		t.Fatalf("read agent binding: %v", err)
	}
	if boundRuntime != nil {
		t.Fatalf("agent must be unbound, still points at %q", *boundRuntime)
	}

	// Runtimes on other machines stay put.
	insertMachineRuntime(t, ctx, daemonID+"-other", "local", "Machine Delete Other")
	if got := countMachineRuntimes(t, ctx, daemonID+"-other"); got != 1 {
		t.Fatalf("unrelated machine lost a runtime, %d left", got)
	}
}

func TestDeleteMachine_RefusesProfileBackedRuntime(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	daemonID := "machine-delete-profile-" + uuid.NewString()
	profileRuntime, profileID := createProfileBackedRuntime(t, ctx, "Machine Delete Profile")
	if _, err := testPool.Exec(ctx,
		`UPDATE agent_runtime SET daemon_id = $2 WHERE id = $1`, profileRuntime, daemonID,
	); err != nil {
		t.Fatalf("pin profile runtime to daemon: %v", err)
	}
	insertMachineRuntime(t, ctx, daemonID, "local", "Machine Delete Plain")

	w := httptest.NewRecorder()
	req := newRequest("POST", "/api/runtimes/delete-machine", map[string]any{
		"daemon_id":                 daemonID,
		"runtime_mode":              "local",
		"expected_active_agent_ids": []string{},
	})
	testHandler.DeleteMachine(w, req)

	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
	body := decodeConflict(t, w)
	if got, _ := body["code"].(string); got != "machine_has_custom_runtimes" {
		t.Fatalf("code = %q, want machine_has_custom_runtimes", got)
	}
	if got, _ := body["profile_id"].(string); got != profileID {
		t.Fatalf("profile_id = %q, want %q", got, profileID)
	}
	if got := countMachineRuntimes(t, ctx, daemonID); got != 2 {
		t.Fatalf("refused delete mutated the machine, %d runtimes left", got)
	}
}

func TestDeleteMachine_PlanChangedKeepsRuntimes(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()

	daemonID := "machine-delete-plan-" + uuid.NewString()
	runtimeID := insertMachineRuntime(t, ctx, daemonID, "local", "Machine Delete Plan")
	createCascadeFixtureAgent(t, ctx, runtimeID, "Machine Delete Plan Agent")

	w := httptest.NewRecorder()
	req := newRequest("POST", "/api/runtimes/delete-machine", map[string]any{
		"daemon_id":                 daemonID,
		"runtime_mode":              "local",
		"expected_active_agent_ids": []string{},
	})
	testHandler.DeleteMachine(w, req)

	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d: %s", w.Code, w.Body.String())
	}
	body := decodeConflict(t, w)
	if got, _ := body["code"].(string); got != "runtime_delete_plan_changed" {
		t.Fatalf("code = %q, want runtime_delete_plan_changed", got)
	}
	if got := countMachineRuntimes(t, ctx, daemonID); got != 1 {
		t.Fatalf("plan-changed delete must not remove runtimes, %d left", got)
	}
}

func TestDeleteMachine_UnknownDaemonReturnsNotFound(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	w := httptest.NewRecorder()
	req := newRequest("POST", "/api/runtimes/delete-machine", map[string]any{
		"daemon_id":                 "machine-delete-missing-" + uuid.NewString(),
		"runtime_mode":              "local",
		"expected_active_agent_ids": []string{},
	})
	testHandler.DeleteMachine(w, req)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d: %s", w.Code, w.Body.String())
	}
}
