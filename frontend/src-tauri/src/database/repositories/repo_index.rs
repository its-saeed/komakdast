use chrono::Utc;
use serde::Serialize;
use sqlx::{Error as SqlxError, FromRow, SqlitePool};

/// Metadata for whichever repo is currently cloned/indexed via `codebase-memory-mcp`.
/// Komakdast stores no code or index data itself - only enough to show status in Settings
/// and to gate whether the Ask flow should bother querying the external tool.
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ActiveRepoIndex {
    pub repo_url: String,
    pub project_name: String,
    pub local_path: String,
    pub indexed_at: String,
    pub nodes: i64,
    pub edges: i64,
}

pub struct RepoIndexRepository;

impl RepoIndexRepository {
    pub async fn get_active_repo(
        pool: &SqlitePool,
    ) -> Result<Option<ActiveRepoIndex>, SqlxError> {
        sqlx::query_as::<_, ActiveRepoIndex>(
            "SELECT repo_url, project_name, local_path, indexed_at, nodes, edges FROM active_repo_index WHERE id = '1'",
        )
        .fetch_optional(pool)
        .await
    }

    /// Replaces whatever repo was previously active with the newly indexed one.
    pub async fn replace_active_repo(
        pool: &SqlitePool,
        repo_url: &str,
        project_name: &str,
        local_path: &str,
        nodes: i64,
        edges: i64,
    ) -> Result<(), SqlxError> {
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            r#"
            INSERT INTO active_repo_index (id, repo_url, project_name, local_path, indexed_at, nodes, edges)
            VALUES ('1', $1, $2, $3, $4, $5, $6)
            ON CONFLICT(id) DO UPDATE SET
                repo_url = excluded.repo_url,
                project_name = excluded.project_name,
                local_path = excluded.local_path,
                indexed_at = excluded.indexed_at,
                nodes = excluded.nodes,
                edges = excluded.edges
            "#,
        )
        .bind(repo_url)
        .bind(project_name)
        .bind(local_path)
        .bind(now)
        .bind(nodes)
        .bind(edges)
        .execute(pool)
        .await?;

        Ok(())
    }

    pub async fn clear_active_repo(pool: &SqlitePool) -> Result<(), SqlxError> {
        sqlx::query("DELETE FROM active_repo_index WHERE id = '1'")
            .execute(pool)
            .await?;

        Ok(())
    }
}
