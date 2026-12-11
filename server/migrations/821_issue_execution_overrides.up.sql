ALTER TABLE issue
    ADD COLUMN IF NOT EXISTS agent_execution_overrides JSONB NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(agent_execution_overrides) = 'array');

ALTER TABLE agent_task_queue
    ADD COLUMN IF NOT EXISTS runtime_source TEXT NOT NULL DEFAULT 'agent'
        CHECK (runtime_source IN ('agent', 'issue_override'));

ALTER TABLE agent_task_queue
    ADD COLUMN IF NOT EXISTS model TEXT;
