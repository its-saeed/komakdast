-- Interview mode clipboard-detected GitHub repo indexing: an opt-in toggle (off by
-- default) plus a single-row table tracking whichever repo is currently cloned/indexed
-- via the external codebase-memory-mcp tool. Komakdast stores no code/index data itself —
-- only enough metadata to show status in Settings and to gate whether Ask should query it.
ALTER TABLE settings ADD COLUMN interviewClipboardWatchEnabled INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS active_repo_index (
    id TEXT PRIMARY KEY DEFAULT '1',
    repo_url TEXT NOT NULL,
    project_name TEXT NOT NULL,
    local_path TEXT NOT NULL,
    indexed_at TEXT NOT NULL,
    nodes INTEGER NOT NULL,
    edges INTEGER NOT NULL
);
