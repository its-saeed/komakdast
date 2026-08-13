//! Shared LLM provider/credential resolution.
//!
//! Extracted from `SummaryService::process_transcript_background` so that other
//! one-shot LLM callers (e.g. interview mode's Ask command) don't have to
//! re-implement provider/API-key/endpoint resolution a second time.

use sqlx::SqlitePool;

use crate::database::repositories::setting::SettingsRepository;
use crate::summary::llm_client::LLMProvider;

pub struct ResolvedLlmConfig {
    pub provider: LLMProvider,
    pub api_key: String,
    pub ollama_endpoint: Option<String>,
    pub custom_openai_endpoint: Option<String>,
    pub custom_openai_max_tokens: Option<u32>,
    pub custom_openai_temperature: Option<f32>,
    pub custom_openai_top_p: Option<f32>,
}

/// Resolve everything `generate_summary` needs to call a provider, given only
/// the provider name. Mirrors the resolution logic in
/// `SummaryService::process_transcript_background`.
pub async fn resolve_llm_config(
    pool: &SqlitePool,
    provider_str: &str,
) -> Result<ResolvedLlmConfig, String> {
    let provider = LLMProvider::from_str(provider_str)?;

    // Validate and setup api_key. Flexible for Ollama, BuiltInAI, and CustomOpenAI.
    let api_key = if provider == LLMProvider::Ollama
        || provider == LLMProvider::BuiltInAI
        || provider == LLMProvider::CustomOpenAI
    {
        String::new()
    } else {
        match SettingsRepository::get_api_key(pool, provider_str).await {
            Ok(Some(key)) if !key.is_empty() => key,
            Ok(None) | Ok(Some(_)) => {
                return Err(format!("API key not found for {}", provider_str));
            }
            Err(e) => {
                return Err(format!(
                    "Failed to retrieve API key for {}: {}",
                    provider_str, e
                ));
            }
        }
    };

    // Get Ollama endpoint if provider is Ollama
    let ollama_endpoint = if provider == LLMProvider::Ollama {
        match SettingsRepository::get_model_config(pool).await {
            Ok(Some(config)) => config.ollama_endpoint,
            Ok(None) => None,
            Err(e) => {
                log::info!("Failed to retrieve Ollama endpoint: {}, using default", e);
                None
            }
        }
    } else {
        None
    };

    // Get CustomOpenAI config if provider is CustomOpenAI
    let (
        custom_openai_endpoint,
        custom_openai_api_key,
        custom_openai_max_tokens,
        custom_openai_temperature,
        custom_openai_top_p,
    ) = if provider == LLMProvider::CustomOpenAI {
        match SettingsRepository::get_custom_openai_config(pool).await {
            Ok(Some(config)) => (
                Some(config.endpoint),
                config.api_key,
                config.max_tokens.map(|t| t as u32),
                config.temperature,
                config.top_p,
            ),
            Ok(None) => {
                return Err(
                    "Custom OpenAI provider selected but no configuration found".to_string()
                );
            }
            Err(e) => {
                return Err(format!("Failed to retrieve custom OpenAI config: {}", e));
            }
        }
    } else {
        (None, None, None, None, None)
    };

    // For CustomOpenAI, use its API key (if any) instead of the empty string
    let final_api_key = if provider == LLMProvider::CustomOpenAI {
        custom_openai_api_key.unwrap_or_default()
    } else {
        api_key
    };

    Ok(ResolvedLlmConfig {
        provider,
        api_key: final_api_key,
        ollama_endpoint,
        custom_openai_endpoint,
        custom_openai_max_tokens,
        custom_openai_temperature,
        custom_openai_top_p,
    })
}

/// Resolves the user's regular meeting-summary model, ignoring interview-specific
/// overrides. Interview checkpoints deliberately use this model because they summarize
/// the conversation as a whole rather than answer one question.
pub async fn resolve_summary_llm_config(
    pool: &SqlitePool,
) -> Result<(ResolvedLlmConfig, String), String> {
    let setting = SettingsRepository::get_model_config(pool)
        .await
        .map_err(|e| format!("Failed to load model configuration: {e}"))?
        .ok_or_else(|| "No summary model configured. Set one in Settings.".to_string())?;
    let resolved = resolve_llm_config(pool, &setting.provider).await?;
    Ok((resolved, setting.model))
}

/// Resolves the provider/model config for interview mode's Ask feature: either the user's
/// regular meeting-summary model (default), or an independent override configured in
/// Settings > Interview.
pub async fn resolve_interview_llm_config(
    pool: &SqlitePool,
) -> Result<(ResolvedLlmConfig, String), String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    if interview_settings.use_summary_model {
        resolve_summary_llm_config(pool).await
    } else {
        let provider = interview_settings
            .provider
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .ok_or_else(|| {
                "Interview mode provider not configured. Set one in Settings > Interview."
                    .to_string()
            })?;
        let model = interview_settings
            .model
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .ok_or_else(|| {
                "Interview mode model not configured. Set one in Settings > Interview.".to_string()
            })?
            .to_string();
        let resolved = resolve_llm_config(pool, provider).await?;
        Ok((resolved, model))
    }
}

/// Resolves the provider/model config for the manual "Extract Questions" step only.
/// Defaults to the same config as `resolve_interview_llm_config`; when overridden, lets the
/// user point extraction at a different (e.g. more reliable/faster) model than the one used
/// to answer questions, without affecting the Ask/answer flow.
pub async fn resolve_extraction_llm_config(
    pool: &SqlitePool,
) -> Result<(ResolvedLlmConfig, String), String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    if interview_settings.extraction_use_interview_model {
        resolve_interview_llm_config(pool).await
    } else {
        let provider = interview_settings
            .extraction_provider
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .ok_or_else(|| {
                "Question extraction provider not configured. Set one in Settings > Interview."
                    .to_string()
            })?;
        let model = interview_settings
            .extraction_model
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .ok_or_else(|| {
                "Question extraction model not configured. Set one in Settings > Interview."
                    .to_string()
            })?
            .to_string();
        let resolved = resolve_llm_config(pool, provider).await?;
        Ok((resolved, model))
    }
}

/// Resolves the provider/model config for the screenshot vision (image -> question text)
/// step only. Defaults to the same config as `resolve_interview_llm_config`; when
/// overridden, the frontend restricts the choice to vision-capable providers
/// (OpenAI/Claude) so the answering step can keep using a fully local/Ollama setup while
/// only the screenshot-reading step reaches a cloud vision provider.
pub async fn resolve_vision_llm_config(
    pool: &SqlitePool,
) -> Result<(ResolvedLlmConfig, String), String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    if interview_settings.vision_use_interview_model {
        resolve_interview_llm_config(pool).await
    } else {
        let provider = interview_settings
            .vision_provider
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .ok_or_else(|| {
                "Screenshot vision provider not configured. Set one in Settings > Interview."
                    .to_string()
            })?;
        let model = interview_settings
            .vision_model
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .ok_or_else(|| {
                "Screenshot vision model not configured. Set one in Settings > Interview."
                    .to_string()
            })?
            .to_string();
        let resolved = resolve_llm_config(pool, provider).await?;
        Ok((resolved, model))
    }
}
