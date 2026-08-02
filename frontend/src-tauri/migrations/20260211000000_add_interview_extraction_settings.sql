-- Manual "Extract Questions" step: an optional, independent provider/model override just
-- for question extraction. Defaults to reusing the regular interview ("Ask") model.
ALTER TABLE settings ADD COLUMN interviewExtractionUseInterviewModel INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN interviewExtractionProvider TEXT;
ALTER TABLE settings ADD COLUMN interviewExtractionModel TEXT;
