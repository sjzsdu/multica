package service

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// An issue-level execution override must pin the queued task to the override
// runtime and model, and the claim fence must accept a task whose runtime is
// intentionally not the agent's primary binding.
func TestEnqueueTaskForIssuePinsExecutionOverrideAndClaimAcceptsIt(t *testing.T) {
	pool := newResolveOriginatorPool(t)
	ctx := context.Background()
	q := db.New(pool)
	workspaceID, userID, agentID, issueID := seedAttributionFixture(t, pool)

	var overrideRuntimeID string
	if err := pool.QueryRow(ctx, `
		INSERT INTO agent_runtime (workspace_id, name, runtime_mode, provider, status, device_info, metadata, owner_id, last_seen_at)
		VALUES ($1, 'override-runtime', 'cloud', 'codex', 'online', '', '{}'::jsonb, $2, now())
		RETURNING id`, workspaceID, userID).Scan(&overrideRuntimeID); err != nil {
		t.Fatalf("seed override runtime: %v", err)
	}

	raw, err := json.Marshal([]IssueExecutionOverride{{
		AgentID:   agentID,
		RuntimeID: overrideRuntimeID,
		Model:     "override-model",
	}})
	if err != nil {
		t.Fatalf("marshal override: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE issue SET agent_execution_overrides = $1::jsonb WHERE id = $2`, raw, issueID); err != nil {
		t.Fatalf("store override: %v", err)
	}
	issue, err := q.GetIssue(ctx, util.MustParseUUID(issueID))
	if err != nil {
		t.Fatalf("load issue: %v", err)
	}

	svc := &TaskService{Queries: q, TxStarter: pool, Bus: events.New()}
	task, err := svc.EnqueueTaskForIssue(ctx, issue)
	if err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	if util.UUIDToString(task.RuntimeID) != overrideRuntimeID {
		t.Errorf("task runtime = %s, want override %s", util.UUIDToString(task.RuntimeID), overrideRuntimeID)
	}
	if task.RuntimeSource != "issue_override" {
		t.Errorf("runtime_source = %q, want issue_override", task.RuntimeSource)
	}
	if !task.Model.Valid || task.Model.String != "override-model" {
		t.Errorf("task model = %+v, want override-model", task.Model)
	}

	// Rebinding the agent must not move the pinned override task.
	var reboundRuntimeID string
	if err := pool.QueryRow(ctx, `
		INSERT INTO agent_runtime (workspace_id, name, runtime_mode, provider, status, device_info, metadata, owner_id, last_seen_at)
		VALUES ($1, 'rebound-runtime', 'cloud', 'codex', 'online', '', '{}'::jsonb, $2, now())
		RETURNING id`, workspaceID, userID).Scan(&reboundRuntimeID); err != nil {
		t.Fatalf("seed rebound runtime: %v", err)
	}
	reassigned, err := q.ReassignPendingAgentTasksToRuntime(ctx, db.ReassignPendingAgentTasksToRuntimeParams{
		AgentID:      util.MustParseUUID(agentID),
		NewRuntimeID: util.MustParseUUID(reboundRuntimeID),
	})
	if err != nil {
		t.Fatalf("reassign: %v", err)
	}
	if reassigned.ReassignedTasks != 0 {
		t.Errorf("reassigned %d override task(s), want 0", reassigned.ReassignedTasks)
	}
	reloaded, err := q.GetAgentTask(ctx, task.ID)
	if err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if reloaded.RuntimeID != task.RuntimeID {
		t.Errorf("task runtime moved on rebind: %v -> %v", task.RuntimeID, reloaded.RuntimeID)
	}

	claimed, err := q.ClaimAgentTask(ctx, db.ClaimAgentTaskParams{
		PrepareLeaseSecs: prepareLeaseDuration.Seconds(),
		AgentID:          util.MustParseUUID(agentID),
		RuntimeID:        util.MustParseUUID(overrideRuntimeID),
		RuntimeStaleSecs: RuntimeClaimFreshnessSeconds,
	})
	if err != nil {
		t.Fatalf("claim override task: %v", err)
	}
	if claimed.ID != task.ID {
		t.Fatalf("claimed task = %s, want %s", fmt.Sprint(claimed.ID), fmt.Sprint(task.ID))
	}

	model, thinking, tier := TaskExecutionSettings(issueAgentForTest(t, q, agentID), claimed)
	if model.String != "override-model" || thinking.Valid || tier.Valid {
		t.Errorf("claimed settings = (%q, %+v, %+v), want override model only", model.String, thinking, tier)
	}
}

func issueAgentForTest(t *testing.T, q *db.Queries, agentID string) db.Agent {
	t.Helper()
	agent, err := q.GetAgent(context.Background(), util.MustParseUUID(agentID))
	if err != nil {
		t.Fatalf("load agent: %v", err)
	}
	return agent
}
