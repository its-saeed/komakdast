use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Connection, Error as SqlxError, FromRow, SqlitePool};
use tracing::{error, info};
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct InterviewAnswerRow {
    pub id: String,
    pub meeting_id: String,
    pub question_context: String,
    pub answer: String,
    pub anchor_audio_time: Option<f64>,
    pub created_at: String,
}

/// One Q&A pair produced by interview mode's Ask action, as submitted from the frontend
/// at recording-stop time (see `api_save_transcript`'s `interview_answers` param).
#[derive(Debug, Deserialize)]
pub struct InterviewAnswerInput {
    pub question_context: String,
    pub answer: String,
    pub anchor_audio_time: Option<f64>,
}

pub struct InterviewAnswersRepository;

impl InterviewAnswersRepository {
    /// Inserts all interview answers for a meeting in a single transaction.
    pub async fn insert_many(
        pool: &SqlitePool,
        meeting_id: &str,
        answers: &[InterviewAnswerInput],
    ) -> Result<(), SqlxError> {
        if answers.is_empty() {
            return Ok(());
        }

        let mut conn = pool.acquire().await?;
        let mut transaction = conn.begin().await?;
        let now = Utc::now().to_rfc3339();

        for answer in answers {
            let id = format!("interview-answer-{}", Uuid::new_v4());
            let result = sqlx::query(
                "INSERT INTO interview_answers (id, meeting_id, question_context, answer, anchor_audio_time, created_at)
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(meeting_id)
            .bind(&answer.question_context)
            .bind(&answer.answer)
            .bind(answer.anchor_audio_time)
            .bind(&now)
            .execute(&mut *transaction)
            .await;

            if let Err(e) = result {
                error!(
                    "Failed to save interview answer for meeting {}: {}",
                    meeting_id, e
                );
                transaction.rollback().await?;
                return Err(e);
            }
        }

        transaction.commit().await?;
        info!(
            "Successfully saved {} interview answer(s) for meeting {}",
            answers.len(),
            meeting_id
        );

        Ok(())
    }

    pub async fn get_for_meeting(
        pool: &SqlitePool,
        meeting_id: &str,
    ) -> Result<Vec<InterviewAnswerRow>, SqlxError> {
        sqlx::query_as::<_, InterviewAnswerRow>(
            "SELECT * FROM interview_answers WHERE meeting_id = ? ORDER BY created_at ASC",
        )
        .bind(meeting_id)
        .fetch_all(pool)
        .await
    }
}
