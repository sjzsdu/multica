-- name: CreateTaskToken :one
-- Takes the workspace write fence (see LockWorkspaceForDelete).
INSERT INTO task_token (token_hash, task_id, agent_id, workspace_id, user_id, expires_at, dispatched_at, id)
SELECT $1, $2, $3, $4, $5, $6, COALESCE(sqlc.narg('dispatched_at')::timestamptz, now()),
       COALESCE(sqlc.narg('id')::uuid, gen_random_uuid())
WHERE EXISTS (SELECT 1 FROM workspace WHERE workspace.id = $4 FOR KEY SHARE)
RETURNING *;

-- name: GetTaskTokenByHash :one
-- A token authenticates only while its task is live. Terminal task rows never
-- return to a live status (retries are new rows), so a token whose task is
-- completed, failed or cancelled is dead even when no path deleted it: the
-- bulk failure sweeps (runtime offline, stale tasks, daemon recovery) never
-- delete it, and the per-task deletes are best-effort (GitHub #11378).
-- originator_user_id, accountable_user_id and agent_owner_id are the other
-- people behind the run; authorization caps the token's authority at theirs.
SELECT tt.*, q.originator_user_id, q.accountable_user_id, a.owner_id AS agent_owner_id
FROM task_token tt
JOIN agent_task_queue q ON q.id = tt.task_id
JOIN agent a ON a.id = tt.agent_id
WHERE tt.token_hash = $1
  AND tt.expires_at > now()
  AND tt.revoked_at IS NULL
  AND q.status NOT IN ('completed', 'failed', 'cancelled');

-- name: GetTaskTokenByHashForRevocationCheck :one
-- Used only after GetTaskTokenByHash misses, to tell a revoked token from an
-- unknown or expired one. The expiry filter keeps expired tokens in the
-- "invalid token" bucket rather than reporting them as revoked.
SELECT * FROM task_token
WHERE token_hash = $1 AND expires_at > now();

-- name: DeleteTaskTokensByTask :many
-- Revocation is a soft delete: rows stay for diagnostics and are pruned by
-- DeleteExpiredTaskTokens. This task-wide form is reserved for cancellation,
-- where the agent process must never call back again.
UPDATE task_token SET revoked_at = now()
WHERE task_id = $1 AND revoked_at IS NULL
RETURNING *;

-- name: DeleteTaskTokensByTaskGeneration :many
-- Revoke only tokens minted at or before the given dispatch generation.
-- A stale reclaim mints a NEWER token for the same task; a completion from
-- the older delivery must not revoke it.
UPDATE task_token SET revoked_at = now()
WHERE task_id = $1 AND dispatched_at <= $2 AND revoked_at IS NULL
RETURNING *;

-- name: DeleteExpiredTaskTokens :exec
DELETE FROM task_token
WHERE expires_at <= now() OR revoked_at < now() - interval '7 days';
