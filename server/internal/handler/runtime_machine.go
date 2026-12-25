package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"

	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type deleteMachineRequest struct {
	DaemonID               string   `json:"daemon_id"`
	RuntimeMode            string   `json:"runtime_mode"`
	ExpectedActiveAgentIDs []string `json:"expected_active_agent_ids"`
}

// DeleteMachine removes every runtime registered by one machine (daemon) and
// does it in a single transaction so a failure cannot leave the machine half
// deleted.
//
// The machine itself is not a row: the UI groups runtimes by runtime mode and
// daemon_id, and deleting a machine means deleting those runtime rows. Retiring
// a machine that will never reconnect otherwise needs one confirmation per
// runtime and leaves the machine in the list until the last one goes.
//
// Users can delete a machine only when they can delete each of its runtimes:
// owners/admins may delete any, while a member must own every runtime on the
// machine. Custom-profile instances are refused because deleting the instance
// alone would not remove the workspace-level profile, and removing that
// profile here would also remove the runtime from other machines.
func (h *Handler) DeleteMachine(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace_id")
	if !ok {
		return
	}

	var req deleteMachineRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	daemonID := strings.TrimSpace(req.DaemonID)
	if daemonID == "" {
		writeError(w, http.StatusBadRequest, "daemon_id is required")
		return
	}
	// One daemon can register runtimes under more than one mode, and the
	// machine the user sees is (mode, daemon_id). Scope the delete to the
	// group they confirmed instead of every row sharing the daemon id.
	runtimeMode := strings.TrimSpace(req.RuntimeMode)
	if runtimeMode == "" {
		writeError(w, http.StatusBadRequest, "runtime_mode is required")
		return
	}
	expected, ok := parseExpectedActiveAgentIDs(req.ExpectedActiveAgentIDs)
	if !ok {
		writeError(w, http.StatusBadRequest, "expected_active_agent_ids must be a list of valid UUIDs")
		return
	}

	runtimes, err := h.Queries.ListAgentRuntimes(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list machine runtimes")
		return
	}
	machineRuntimes := make([]db.AgentRuntime, 0, len(runtimes))
	for _, rt := range runtimes {
		if rt.DaemonID.Valid && rt.DaemonID.String == daemonID && rt.RuntimeMode == runtimeMode {
			machineRuntimes = append(machineRuntimes, rt)
		}
	}
	if len(machineRuntimes) == 0 {
		writeError(w, http.StatusNotFound, "machine not found")
		return
	}
	// Take the rows in a stable order so two machine deletes that overlap can
	// never grab the same pair in opposite orders.
	sort.Slice(machineRuntimes, func(i, j int) bool {
		return uuidToString(machineRuntimes[i].ID) < uuidToString(machineRuntimes[j].ID)
	})

	for _, rt := range machineRuntimes {
		if !h.canEditRuntime(r, member, rt) {
			writeError(w, http.StatusForbidden, "you can only delete a machine whose runtimes you can delete")
			return
		}
		if h.refuseQoderManagedRuntime(w, r.Context(), rt, "disconnect Qoder to remove its runtime") {
			return
		}
		profile, hasLiveProfile, err := runtimeLiveProfile(r.Context(), h.Queries, rt)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check runtime profile")
			return
		}
		if hasLiveProfile {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": fmt.Sprintf(
					"cannot delete this machine: it hosts the custom runtime %q. Delete that custom runtime from Custom runtimes first.",
					profile.DisplayName,
				),
				"code":         "machine_has_custom_runtimes",
				"runtime_id":   uuidToString(rt.ID),
				"profile_id":   uuidToString(profile.ID),
				"profile_name": profile.DisplayName,
			})
			return
		}
	}

	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete machine")
		return
	}
	defer tx.Rollback(r.Context())
	qtx := h.Queries.WithTx(tx)

	for _, rt := range machineRuntimes {
		if _, err := qtx.LockAgentRuntime(r.Context(), rt.ID); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to lock machine runtimes")
			return
		}
		if _, err := qtx.ListUserAgentsByRuntimeForUpdate(r.Context(), rt.ID); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to lock machine dependencies")
			return
		}
	}

	var activeAgents []db.Agent
	for _, rt := range machineRuntimes {
		agents, err := qtx.ListActiveAgentsByRuntimeForUpdate(r.Context(), rt.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to enumerate machine agents")
			return
		}
		activeAgents = append(activeAgents, agents...)
	}
	if !activeAgentSetMatches(activeAgents, expected) {
		// The dialog confirms one snapshot for the whole machine. Refuse with
		// the live set so the client can re-render and ask again.
		body := h.runtimeHasActiveAgentsResponse(activeAgents)
		body["code"] = "runtime_delete_plan_changed"
		body["error"] = "the active agent set changed; please review and confirm again."
		writeJSON(w, http.StatusConflict, body)
		return
	}

	teardowns := make([]service.RuntimeTeardownResult, 0, len(machineRuntimes))
	for _, rt := range machineRuntimes {
		teardown, err := service.TeardownRuntime(r.Context(), qtx, rt.ID, service.RuntimeTeardownOptions{
			CancelNonTerminalTasks: true,
		})
		if err != nil {
			if errors.Is(err, service.ErrRuntimeNotDrained) {
				slog.Error("machine delete aborted: tasks not drained",
					"runtime_id", uuidToString(rt.ID), "daemon_id", daemonID, "error", err)
				writeJSON(w, http.StatusConflict, map[string]any{
					"error": "a runtime on this machine still has tasks in flight; retry in a moment.",
					"code":  "runtime_delete_not_drained",
				})
				return
			}
			if errors.Is(err, service.ErrRuntimeWorkspaceMismatch) {
				slog.Error("machine delete aborted: agent workspace mismatch",
					"runtime_id", uuidToString(rt.ID), "daemon_id", daemonID, "error", err)
				writeJSON(w, http.StatusConflict, map[string]any{
					"error": "a runtime on this machine has an invalid cross-workspace agent binding.",
					"code":  "runtime_delete_workspace_mismatch",
				})
				return
			}
			slog.Error("machine delete teardown failed",
				"runtime_id", uuidToString(rt.ID), "daemon_id", daemonID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to delete machine")
			return
		}
		teardowns = append(teardowns, teardown)
	}

	for _, rt := range machineRuntimes {
		if err := qtx.DeleteAgentRuntime(r.Context(), rt.ID); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to delete machine")
			return
		}
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete machine")
		return
	}

	wsID := uuidToString(wsUUID)
	userID := uuidToString(member.UserID)
	agentsUnbound := 0
	tasksCancelled := 0
	autopilotsPaused := 0
	for i, rt := range machineRuntimes {
		h.NotifyRuntimeGone(uuidToString(rt.ID))
		// One refresh for the whole machine rather than one per runtime.
		h.PublishRuntimeTeardown(r.Context(), teardowns[i], wsID, "member", userID, "delete", false)
		agentsUnbound += len(teardowns[i].UnboundAgents)
		tasksCancelled += len(teardowns[i].CancelledTasks)
		autopilotsPaused += len(teardowns[i].PausedAutopilots)
	}
	h.PublishRuntimeRefresh(wsID, "member", userID, "delete")

	slog.Info("machine deleted",
		"daemon_id", daemonID,
		"runtime_mode", runtimeMode,
		"workspace_id", wsID,
		"deleted_by", userID,
		"runtimes_deleted", len(machineRuntimes),
		"agents_unbound", agentsUnbound,
		"tasks_cancelled", tasksCancelled,
		"autopilots_paused", autopilotsPaused,
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"status":            "ok",
		"runtimes_deleted":  len(machineRuntimes),
		"agents_unbound":    agentsUnbound,
		"tasks_cancelled":   tasksCancelled,
		"autopilots_paused": autopilotsPaused,
	})
}
