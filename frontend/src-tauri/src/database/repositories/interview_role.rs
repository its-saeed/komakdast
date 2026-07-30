use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{Error as SqlxError, FromRow, SqlitePool};
use uuid::Uuid;

/// Default persona/domain instruction seeded as the "Default" role the first time the
/// table is empty, so existing users always have at least one option to pick from in the
/// New Interview setup flow. Mirrors the previous hardcoded fallback in interview_commands.rs.
const DEFAULT_ROLE_NAME: &str = "Default";
const DEFAULT_ROLE_DESCRIPTION: &str =
    "You're in a Rust programming language interview, try to answer the questions with examples.";

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct InterviewRole {
    pub id: String,
    pub name: String,
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
}

pub struct InterviewRolesRepository;

impl InterviewRolesRepository {
    /// Lists all roles, seeding a "Default" role first if the table is empty.
    pub async fn list(pool: &SqlitePool) -> Result<Vec<InterviewRole>, SqlxError> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM interview_roles")
            .fetch_one(pool)
            .await?;

        if count == 0 {
            Self::create(pool, DEFAULT_ROLE_NAME, DEFAULT_ROLE_DESCRIPTION).await?;
        }

        sqlx::query_as::<_, InterviewRole>(
            "SELECT * FROM interview_roles ORDER BY created_at ASC",
        )
        .fetch_all(pool)
        .await
    }

    pub async fn create(
        pool: &SqlitePool,
        name: &str,
        description: &str,
    ) -> Result<InterviewRole, SqlxError> {
        let id = format!("role-{}", Uuid::new_v4());
        let now = Utc::now().to_rfc3339();

        sqlx::query(
            "INSERT INTO interview_roles (id, name, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(name)
        .bind(description)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;

        Ok(InterviewRole {
            id,
            name: name.to_string(),
            description: description.to_string(),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub async fn rename(pool: &SqlitePool, id: &str, name: &str) -> Result<(), SqlxError> {
        let now = Utc::now().to_rfc3339();
        sqlx::query("UPDATE interview_roles SET name = ?, updated_at = ? WHERE id = ?")
            .bind(name)
            .bind(&now)
            .bind(id)
            .execute(pool)
            .await?;
        Ok(())
    }

    pub async fn update_description(
        pool: &SqlitePool,
        id: &str,
        description: &str,
    ) -> Result<(), SqlxError> {
        let now = Utc::now().to_rfc3339();
        sqlx::query("UPDATE interview_roles SET description = ?, updated_at = ? WHERE id = ?")
            .bind(description)
            .bind(&now)
            .bind(id)
            .execute(pool)
            .await?;
        Ok(())
    }

    pub async fn delete(pool: &SqlitePool, id: &str) -> Result<(), SqlxError> {
        sqlx::query("DELETE FROM interview_roles WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await?;
        Ok(())
    }
}
