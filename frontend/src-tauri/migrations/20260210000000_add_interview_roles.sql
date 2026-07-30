-- Named persona presets ("Roles") for the interview-first redesign's New Interview setup
-- flow. Replaces the single free-text system prompt in interview_settings: a user picks a
-- role per-session instead of editing one global prompt each time. No "currently selected"
-- concept here - selection is session-scoped, tracked only in frontend state.
CREATE TABLE IF NOT EXISTS interview_roles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
