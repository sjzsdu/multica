ALTER TABLE squad_workflow_approval
    ADD COLUMN IF NOT EXISTS pipeline_round INTEGER NOT NULL DEFAULT 0 CHECK (pipeline_round >= 0);
