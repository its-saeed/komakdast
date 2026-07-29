-- Interview mode screenshot question extraction: an optional, independent provider/model
-- override just for the vision (image -> question text) step. Defaults to reusing the
-- regular interview model; the subsequent answering step always uses the regular interview
-- model regardless, so a fully local/Ollama interview setup only needs to reach a cloud
-- vision provider for the minimal act of reading a screenshot, if at all.
ALTER TABLE settings ADD COLUMN interviewVisionUseInterviewModel INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN interviewVisionProvider TEXT;
ALTER TABLE settings ADD COLUMN interviewVisionModel TEXT;
