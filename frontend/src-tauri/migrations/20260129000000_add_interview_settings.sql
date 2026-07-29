-- Interview mode "Ask" configuration: editable persona/domain prompt and an optional
-- independent provider/model override (defaults to reusing the summary model config).
ALTER TABLE settings ADD COLUMN interviewSystemPrompt TEXT;
ALTER TABLE settings ADD COLUMN interviewUseSummaryModel INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN interviewProvider TEXT;
ALTER TABLE settings ADD COLUMN interviewModel TEXT;
