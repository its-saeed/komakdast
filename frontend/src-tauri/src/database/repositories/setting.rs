use crate::database::models::{Setting, TranscriptSetting};
use crate::summary::CustomOpenAIConfig;
use sqlx::SqlitePool;

#[derive(serde::Deserialize, Debug)]
pub struct SaveModelConfigRequest {
    pub provider: String,
    pub model: String,
    #[serde(rename = "whisperModel")]
    pub whisper_model: String,
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
    #[serde(rename = "ollamaEndpoint")]
    pub ollama_endpoint: Option<String>,
}

#[derive(serde::Deserialize, Debug)]
pub struct SaveTranscriptConfigRequest {
    pub provider: String,
    pub model: String,
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
}

pub struct SettingsRepository;

// Transcript providers: localWhisper, deepgram, elevenLabs, groq, openai
// Summary providers: openai, claude, ollama, groq, added openrouter
// NOTE: Handle data exclusion in the higher layer as this is database abstraction layer(using SELECT *)

impl SettingsRepository {
    pub async fn get_model_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<Setting>, sqlx::Error> {
        let setting = sqlx::query_as::<_, Setting>("SELECT * FROM settings LIMIT 1")
            .fetch_optional(pool)
            .await?;
        Ok(setting)
    }

    pub async fn save_model_config(
        pool: &SqlitePool,
        provider: &str,
        model: &str,
        whisper_model: &str,
        ollama_endpoint: Option<&str>,
    ) -> std::result::Result<(), sqlx::Error> {
        // Using id '1' for backward compatibility
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, ollamaEndpoint)
            VALUES ('1', $1, $2, $3, $4)
            ON CONFLICT(id) DO UPDATE SET
                provider = excluded.provider,
                model = excluded.model,
                whisperModel = excluded.whisperModel,
                ollamaEndpoint = excluded.ollamaEndpoint
            "#,
        )
        .bind(provider)
        .bind(model)
        .bind(whisper_model)
        .bind(ollama_endpoint)
        .execute(pool)
        .await?;

        Ok(())
    }

    pub async fn save_api_key(
        pool: &SqlitePool,
        provider: &str,
        api_key: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        // Custom OpenAI uses JSON config (customOpenAIConfig) instead of a separate API key column
        if provider == "custom-openai" {
            return Err(sqlx::Error::Protocol(
                "custom-openai provider should use save_custom_openai_config() instead of save_api_key()".into(),
            ));
        }

        let api_key_column = match provider {
            "openai" => "openaiApiKey",
            "claude" => "anthropicApiKey",
            "ollama" => "ollamaApiKey",
            "groq" => "groqApiKey",
            "openrouter" => "openRouterApiKey",
            "builtin-ai" => return Ok(()), // No API key needed
            _ => {
                return Err(sqlx::Error::Protocol(
                    format!("Invalid provider: {}", provider).into(),
                ))
            }
        };

        let query = format!(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, "{}")
            VALUES ('1', 'openai', 'gpt-4o-2024-11-20', 'large-v3', $1)
            ON CONFLICT(id) DO UPDATE SET
                "{}" = $1
            "#,
            api_key_column, api_key_column
        );
        sqlx::query(&query).bind(api_key).execute(pool).await?;

        Ok(())
    }

    pub async fn get_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<Option<String>, sqlx::Error> {
        // Custom OpenAI uses JSON config - extract API key from there
        if provider == "custom-openai" {
            let config = Self::get_custom_openai_config(pool).await?;
            return Ok(config.and_then(|c| c.api_key));
        }

        let api_key_column = match provider {
            "openai" => "openaiApiKey",
            "ollama" => "ollamaApiKey",
            "groq" => "groqApiKey",
            "claude" => "anthropicApiKey",
            "openrouter" => "openRouterApiKey",
            "builtin-ai" => return Ok(None), // No API key needed
            _ => {
                return Err(sqlx::Error::Protocol(
                    format!("Invalid provider: {}", provider).into(),
                ))
            }
        };

        let query = format!(
            "SELECT {} FROM settings WHERE id = '1' LIMIT 1",
            api_key_column
        );
        let api_key = sqlx::query_scalar(&query).fetch_optional(pool).await?;
        Ok(api_key)
    }

    pub async fn get_transcript_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<TranscriptSetting>, sqlx::Error> {
        let setting =
            sqlx::query_as::<_, TranscriptSetting>("SELECT * FROM transcript_settings LIMIT 1")
                .fetch_optional(pool)
                .await?;
        Ok(setting)
    }

    pub async fn save_transcript_config(
        pool: &SqlitePool,
        provider: &str,
        model: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        sqlx::query(
            r#"
            INSERT INTO transcript_settings (id, provider, model)
            VALUES ('1', $1, $2)
            ON CONFLICT(id) DO UPDATE SET
                provider = excluded.provider,
                model = excluded.model
            "#,
        )
        .bind(provider)
        .bind(model)
        .execute(pool)
        .await?;

        Ok(())
    }

    pub async fn save_transcript_api_key(
        pool: &SqlitePool,
        provider: &str,
        api_key: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        let api_key_column = match provider {
            "localWhisper" => "whisperApiKey",
            "parakeet" => return Ok(()), // Parakeet doesn't need an API key, return early
            "deepgram" => "deepgramApiKey",
            "elevenLabs" => "elevenLabsApiKey",
            "groq" => "groqApiKey",
            "openai" => "openaiApiKey",
            _ => {
                return Err(sqlx::Error::Protocol(
                    format!("Invalid provider: {}", provider).into(),
                ))
            }
        };

        let query = format!(
            r#"
            INSERT INTO transcript_settings (id, provider, model, "{}")
            VALUES ('1', 'parakeet', '{}', $1)
            ON CONFLICT(id) DO UPDATE SET
                "{}" = $1
            "#,
            api_key_column,
            crate::config::DEFAULT_PARAKEET_MODEL,
            api_key_column
        );
        sqlx::query(&query).bind(api_key).execute(pool).await?;

        Ok(())
    }

    pub async fn get_transcript_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<Option<String>, sqlx::Error> {
        let api_key_column = match provider {
            "localWhisper" => "whisperApiKey",
            "parakeet" => return Ok(None), // Parakeet doesn't need an API key
            "deepgram" => "deepgramApiKey",
            "elevenLabs" => "elevenLabsApiKey",
            "groq" => "groqApiKey",
            "openai" => "openaiApiKey",
            _ => {
                return Err(sqlx::Error::Protocol(
                    format!("Invalid provider: {}", provider).into(),
                ))
            }
        };

        let query = format!(
            "SELECT {} FROM transcript_settings WHERE id = '1' LIMIT 1",
            api_key_column
        );
        let api_key = sqlx::query_scalar(&query).fetch_optional(pool).await?;
        Ok(api_key)
    }

    pub async fn delete_api_key(
        pool: &SqlitePool,
        provider: &str,
    ) -> std::result::Result<(), sqlx::Error> {
        // Custom OpenAI uses JSON config - clear the entire config
        if provider == "custom-openai" {
            sqlx::query("UPDATE settings SET customOpenAIConfig = NULL WHERE id = '1'")
                .execute(pool)
                .await?;
            return Ok(());
        }

        let api_key_column = match provider {
            "openai" => "openaiApiKey",
            "ollama" => "ollamaApiKey",
            "groq" => "groqApiKey",
            "claude" => "anthropicApiKey",
            "openrouter" => "openRouterApiKey",
            "builtin-ai" => return Ok(()), // No API key needed
            _ => {
                return Err(sqlx::Error::Protocol(
                    format!("Invalid provider: {}", provider).into(),
                ))
            }
        };

        let query = format!(
            "UPDATE settings SET {} = NULL WHERE id = '1'",
            api_key_column
        );
        sqlx::query(&query).execute(pool).await?;

        Ok(())
    }

    // ===== CUSTOM OPENAI CONFIG METHODS =====

    /// Gets the custom OpenAI configuration from JSON
    ///
    /// # Returns
    /// * `Ok(Some(CustomOpenAIConfig))` - Config exists and is valid JSON
    /// * `Ok(None)` - No config stored
    /// * `Err(sqlx::Error)` - Database error
    pub async fn get_custom_openai_config(
        pool: &SqlitePool,
    ) -> std::result::Result<Option<CustomOpenAIConfig>, sqlx::Error> {
        use sqlx::Row;

        let row = sqlx::query(
            r#"
            SELECT customOpenAIConfig
            FROM settings
            WHERE id = '1'
            LIMIT 1
            "#,
        )
        .fetch_optional(pool)
        .await?;

        match row {
            Some(record) => {
                let config_json: Option<String> = record.get("customOpenAIConfig");

                if let Some(json) = config_json {
                    // Parse JSON into CustomOpenAIConfig
                    let config: CustomOpenAIConfig = serde_json::from_str(&json).map_err(|e| {
                        sqlx::Error::Protocol(
                            format!("Invalid JSON in customOpenAIConfig: {}", e).into(),
                        )
                    })?;

                    Ok(Some(config))
                } else {
                    Ok(None)
                }
            }
            None => Ok(None),
        }
    }

    /// Saves the custom OpenAI configuration as JSON
    ///
    /// # Arguments
    /// * `pool` - Database connection pool
    /// * `config` - CustomOpenAIConfig to save (includes endpoint, apiKey, model, maxTokens, temperature, topP)
    ///
    /// # Returns
    /// * `Ok(())` - Config saved successfully
    /// * `Err(sqlx::Error)` - Database or JSON serialization error
    pub async fn save_custom_openai_config(
        pool: &SqlitePool,
        config: &CustomOpenAIConfig,
    ) -> std::result::Result<(), sqlx::Error> {
        // Serialize config to JSON
        let config_json = serde_json::to_string(config).map_err(|e| {
            sqlx::Error::Protocol(format!("Failed to serialize config to JSON: {}", e).into())
        })?;

        // Upsert into settings table
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, customOpenAIConfig)
            VALUES ('1', 'custom-openai', $1, 'large-v3', $2)
            ON CONFLICT(id) DO UPDATE SET
                customOpenAIConfig = excluded.customOpenAIConfig
            "#,
        )
        .bind(&config.model)
        .bind(config_json)
        .execute(pool)
        .await?;

        Ok(())
    }

    /// Loads interview mode's "Ask" settings (persona prompt + optional model override).
    /// Returns defaults (use_summary_model: true, everything else None) if no settings row exists yet.
    pub async fn get_interview_settings(
        pool: &SqlitePool,
    ) -> std::result::Result<InterviewSettings, sqlx::Error> {
        use sqlx::Row;

        let row = sqlx::query(
            r#"
            SELECT interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel,
                   interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel,
                   interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel,
                   interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt,
                   interviewResumeFileName, interviewResumeContent
            FROM settings
            WHERE id = '1'
            LIMIT 1
            "#,
        )
        .fetch_optional(pool)
        .await?;

        match row {
            Some(record) => Ok(InterviewSettings {
                system_prompt: record.get("interviewSystemPrompt"),
                use_summary_model: record.get("interviewUseSummaryModel"),
                provider: record.get("interviewProvider"),
                model: record.get("interviewModel"),
                vision_use_interview_model: record.get("interviewVisionUseInterviewModel"),
                vision_provider: record.get("interviewVisionProvider"),
                vision_model: record.get("interviewVisionModel"),
                extraction_use_interview_model: record.get("interviewExtractionUseInterviewModel"),
                extraction_provider: record.get("interviewExtractionProvider"),
                extraction_model: record.get("interviewExtractionModel"),
                clipboard_watch_enabled: record.get("interviewClipboardWatchEnabled"),
                extraction_prompt: record.get("interviewExtractionPrompt"),
                answer_prompt: record.get("interviewAnswerPrompt"),
                resume_file_name: record.get("interviewResumeFileName"),
                resume_content: record.get("interviewResumeContent"),
            }),
            None => Ok(InterviewSettings::default()),
        }
    }

    /// Saves interview mode's "Ask" settings
    #[allow(clippy::too_many_arguments)]
    pub async fn save_interview_settings(
        pool: &SqlitePool,
        system_prompt: Option<&str>,
        use_summary_model: bool,
        provider: Option<&str>,
        model: Option<&str>,
        vision_use_interview_model: bool,
        vision_provider: Option<&str>,
        vision_model: Option<&str>,
        extraction_use_interview_model: bool,
        extraction_provider: Option<&str>,
        extraction_model: Option<&str>,
        clipboard_watch_enabled: bool,
        extraction_prompt: Option<&str>,
        answer_prompt: Option<&str>,
        resume_file_name: Option<&str>,
        resume_content: Option<&str>,
    ) -> std::result::Result<(), sqlx::Error> {
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel, interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel, interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel, interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt, interviewResumeFileName, interviewResumeContent)
            VALUES ('1', 'openai', 'gpt-4o', 'large-v3', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT(id) DO UPDATE SET
                interviewSystemPrompt = excluded.interviewSystemPrompt,
                interviewUseSummaryModel = excluded.interviewUseSummaryModel,
                interviewProvider = excluded.interviewProvider,
                interviewModel = excluded.interviewModel,
                interviewVisionUseInterviewModel = excluded.interviewVisionUseInterviewModel,
                interviewVisionProvider = excluded.interviewVisionProvider,
                interviewVisionModel = excluded.interviewVisionModel,
                interviewExtractionUseInterviewModel = excluded.interviewExtractionUseInterviewModel,
                interviewExtractionProvider = excluded.interviewExtractionProvider,
                interviewExtractionModel = excluded.interviewExtractionModel,
                interviewClipboardWatchEnabled = excluded.interviewClipboardWatchEnabled,
                interviewExtractionPrompt = excluded.interviewExtractionPrompt,
                interviewAnswerPrompt = excluded.interviewAnswerPrompt,
                interviewResumeFileName = excluded.interviewResumeFileName,
                interviewResumeContent = excluded.interviewResumeContent
            "#,
        )
        .bind(system_prompt)
        .bind(use_summary_model)
        .bind(provider)
        .bind(model)
        .bind(vision_use_interview_model)
        .bind(vision_provider)
        .bind(vision_model)
        .bind(extraction_use_interview_model)
        .bind(extraction_provider)
        .bind(extraction_model)
        .bind(clipboard_watch_enabled)
        .bind(extraction_prompt)
        .bind(answer_prompt)
        .bind(resume_file_name)
        .bind(resume_content)
        .execute(pool)
        .await?;

        Ok(())
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct InterviewSettings {
    pub system_prompt: Option<String>,
    #[serde(default = "default_use_summary_model")]
    pub use_summary_model: bool,
    pub provider: Option<String>,
    pub model: Option<String>,
    #[serde(default = "default_use_summary_model")]
    pub vision_use_interview_model: bool,
    pub vision_provider: Option<String>,
    pub vision_model: Option<String>,
    #[serde(default = "default_use_summary_model")]
    pub extraction_use_interview_model: bool,
    pub extraction_provider: Option<String>,
    pub extraction_model: Option<String>,
    #[serde(default)]
    pub clipboard_watch_enabled: bool,
    #[serde(default)]
    pub extraction_prompt: Option<String>,
    #[serde(default)]
    pub answer_prompt: Option<String>,
    #[serde(default)]
    pub resume_file_name: Option<String>,
    #[serde(default)]
    pub resume_content: Option<String>,
}

impl Default for InterviewSettings {
    fn default() -> Self {
        Self {
            system_prompt: None,
            use_summary_model: true,
            provider: None,
            model: None,
            vision_use_interview_model: true,
            vision_provider: None,
            vision_model: None,
            extraction_use_interview_model: true,
            extraction_provider: None,
            extraction_model: None,
            clipboard_watch_enabled: false,
            extraction_prompt: None,
            answer_prompt: None,
            resume_file_name: None,
            resume_content: None,
        }
    }
}

fn default_use_summary_model() -> bool {
    true
}
