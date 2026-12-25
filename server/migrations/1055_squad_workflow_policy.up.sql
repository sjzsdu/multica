-- Renamed from 719_squad_workflow_policy to clear the upstream 719 prefix.
-- A deployment that already applied the old version has the table, so the
-- backfill must not insert a second policy row per squad.
CREATE TABLE IF NOT EXISTS squad_workflow_policy (
    squad_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO squad_workflow_policy (squad_id, workspace_id)
SELECT s.id, s.workspace_id
FROM squad s
WHERE NOT EXISTS (
    SELECT 1 FROM squad_workflow_policy p WHERE p.squad_id = s.id
);
