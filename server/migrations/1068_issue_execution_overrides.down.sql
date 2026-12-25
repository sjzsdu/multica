ALTER TABLE agent_task_queue
    DROP COLUMN IF EXISTS model;

ALTER TABLE agent_task_queue
    DROP COLUMN IF EXISTS runtime_source;

ALTER TABLE issue
    DROP COLUMN IF EXISTS agent_execution_overrides;
