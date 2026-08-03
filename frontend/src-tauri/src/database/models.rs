use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct MeetingModel {
    pub id: String,
    pub title: String,
    pub created_at: DateTimeUtc,
    pub updated_at: DateTimeUtc,
    pub folder_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::Type)]
#[sqlx(transparent)]
pub struct DateTimeUtc(pub DateTime<Utc>);

impl From<NaiveDateTime> for DateTimeUtc {
    fn from(naive: NaiveDateTime) -> Self {
        DateTimeUtc(DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc))
    }
}

// Renamed from TranscriptSegment to Transcript to match the table name
#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct Transcript {
    pub id: String,
    pub meeting_id: String,
    pub transcript: String,
    pub timestamp: String,
    pub summary: Option<String>,
    pub action_items: Option<String>,
    pub key_points: Option<String>,
    // Recording-relative timestamps for audio-transcript synchronization
    pub audio_start_time: Option<f64>,
    pub audio_end_time: Option<f64>,
    pub duration: Option<f64>,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct SummaryProcess {
    pub meeting_id: String,
    pub status: String,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub updated_at: chrono::DateTime<chrono::Utc>,
    pub error: Option<String>,
    pub result: Option<String>, // JSON
    pub start_time: Option<chrono::DateTime<chrono::Utc>>,
    pub end_time: Option<chrono::DateTime<chrono::Utc>>,
    pub chunk_count: i64,
    pub processing_time: f64,
    pub metadata: Option<String>,      // JSON
    pub result_backup: Option<String>, // Backup of result before regeneration
    pub result_backup_timestamp: Option<chrono::DateTime<chrono::Utc>>, // When backup was created
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct TranscriptChunk {
    pub meeting_id: String,
    pub meeting_name: Option<String>,
    pub transcript_text: String,
    pub model: String,
    pub model_name: String,
    pub chunk_size: Option<i64>,
    pub overlap: Option<i64>,
    pub created_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct Setting {
    pub id: String,
    pub provider: String,
    pub model: String,
    #[sqlx(rename = "whisperModel")]
    #[serde(rename = "whisperModel")]
    pub whisper_model: String,
    #[sqlx(rename = "groqApiKey")]
    #[serde(rename = "groqApiKey")]
    pub groq_api_key: Option<String>,
    #[sqlx(rename = "openaiApiKey")]
    #[serde(rename = "openaiApiKey")]
    pub openai_api_key: Option<String>,
    #[sqlx(rename = "anthropicApiKey")]
    #[serde(rename = "anthropicApiKey")]
    pub anthropic_api_key: Option<String>,
    #[sqlx(rename = "ollamaApiKey")]
    #[serde(rename = "ollamaApiKey")]
    pub ollama_api_key: Option<String>,
    #[sqlx(rename = "openRouterApiKey")]
    #[serde(rename = "openRouterApiKey")]
    pub open_router_api_key: Option<String>,
    #[sqlx(rename = "ollamaEndpoint")]
    #[serde(rename = "ollamaEndpoint")]
    pub ollama_endpoint: Option<String>,
    /// Custom OpenAI-compatible endpoint configuration stored as JSON
    #[sqlx(rename = "customOpenAIConfig")]
    #[serde(rename = "customOpenAIConfig")]
    pub custom_openai_config: Option<String>,
    /// Interview mode "Ask" settings: editable persona/domain prompt and optional model override
    #[sqlx(rename = "interviewSystemPrompt")]
    #[serde(rename = "interviewSystemPrompt")]
    pub interview_system_prompt: Option<String>,
    #[sqlx(rename = "interviewUseSummaryModel")]
    #[serde(rename = "interviewUseSummaryModel")]
    pub interview_use_summary_model: bool,
    #[sqlx(rename = "interviewProvider")]
    #[serde(rename = "interviewProvider")]
    pub interview_provider: Option<String>,
    #[sqlx(rename = "interviewModel")]
    #[serde(rename = "interviewModel")]
    pub interview_model: Option<String>,
    /// Screenshot question extraction: optional independent provider/model override for the
    /// vision (image -> question text) step only
    #[sqlx(rename = "interviewVisionUseInterviewModel")]
    #[serde(rename = "interviewVisionUseInterviewModel")]
    pub interview_vision_use_interview_model: bool,
    #[sqlx(rename = "interviewVisionProvider")]
    #[serde(rename = "interviewVisionProvider")]
    pub interview_vision_provider: Option<String>,
    #[sqlx(rename = "interviewVisionModel")]
    #[serde(rename = "interviewVisionModel")]
    pub interview_vision_model: Option<String>,
    /// Manual "Extract Questions" step: optional independent provider/model override
    #[sqlx(rename = "interviewExtractionUseInterviewModel")]
    #[serde(rename = "interviewExtractionUseInterviewModel")]
    pub interview_extraction_use_interview_model: bool,
    #[sqlx(rename = "interviewExtractionProvider")]
    #[serde(rename = "interviewExtractionProvider")]
    pub interview_extraction_provider: Option<String>,
    #[sqlx(rename = "interviewExtractionModel")]
    #[serde(rename = "interviewExtractionModel")]
    pub interview_extraction_model: Option<String>,
    /// Opt-in clipboard watching for GitHub repo URLs, gated on codebase-memory-mcp being installed
    #[sqlx(rename = "interviewClipboardWatchEnabled")]
    #[serde(rename = "interviewClipboardWatchEnabled")]
    pub interview_clipboard_watch_enabled: bool,
    #[sqlx(rename = "interviewExtractionPrompt")]
    #[serde(rename = "interviewExtractionPrompt")]
    pub interview_extraction_prompt: Option<String>,
    #[sqlx(rename = "interviewAnswerPrompt")]
    #[serde(rename = "interviewAnswerPrompt")]
    pub interview_answer_prompt: Option<String>,
}

impl Setting {
    /// Parse the custom OpenAI config from JSON string
    pub fn get_custom_openai_config(&self) -> Option<crate::summary::CustomOpenAIConfig> {
        self.custom_openai_config
            .as_ref()
            .and_then(|json| serde_json::from_str(json).ok())
    }
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct TranscriptSetting {
    pub id: String,
    pub provider: String,
    pub model: String,
    #[sqlx(rename = "whisperApiKey")]
    #[serde(rename = "whisperApiKey")]
    pub whisper_api_key: Option<String>,
    #[sqlx(rename = "deepgramApiKey")]
    #[serde(rename = "deepgramApiKey")]
    pub deepgram_api_key: Option<String>,
    #[sqlx(rename = "elevenLabsApiKey")]
    #[serde(rename = "elevenLabsApiKey")]
    pub eleven_labs_api_key: Option<String>,
    #[sqlx(rename = "groqApiKey")]
    #[serde(rename = "groqApiKey")]
    pub groq_api_key: Option<String>,
    #[sqlx(rename = "openaiApiKey")]
    #[serde(rename = "openaiApiKey")]
    pub openai_api_key: Option<String>,
}
