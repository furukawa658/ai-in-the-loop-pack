use crate::models::GlossaryEntry;
use anyhow::Result;
use regex::Regex;
use rusqlite::{params, Connection};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use walkdir::WalkDir;

const INDEX_EXTENSIONS: &[&str] = &["md", "txt", "csv", "rs", "ts", "cs", "py", "java", "sql", "go"];
const IGNORED_DIRECTORIES: &[&str] = &[".git", ".ocr-xray", "node_modules", "target", "dist", "bin", "obj"];

pub struct GlossaryStore {
    connection: Connection,
}

impl GlossaryStore {
    pub fn open(workspace_root: &Path) -> Result<Self> {
        let directory = workspace_root.join(".ocr-xray");
        fs::create_dir_all(&directory)?;
        let connection = Connection::open(directory.join("glossary.db"))?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS file_hashes (path TEXT PRIMARY KEY, hash TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS glossary_terms (
                term TEXT NOT NULL,
                category TEXT NOT NULL,
                source_file TEXT NOT NULL,
                line_number INTEGER NOT NULL,
                snippet TEXT NOT NULL,
                PRIMARY KEY (term, source_file, line_number)
             );
             CREATE INDEX IF NOT EXISTS glossary_terms_term_idx ON glossary_terms(term);",
        )?;
        Ok(Self { connection })
    }

    pub fn build_incremental(&mut self, workspace_root: &Path) -> Result<(usize, usize)> {
        let heading = Regex::new(r"^#{1,4}\s+(.+)$")?;
        let table_row = Regex::new(r"^\|\s*`?([^|\n`]+?)`?\s*\|\s*([^|\n]+?)\s*\|")?;
        let inline_code = Regex::new(r"`([A-Za-z0-9_.-]{3,48})`")?;
        let domain_term = Regex::new(r"([\p{Han}\p{Katakana}ー]{3,20})")?;
        let code_identifier = Regex::new(r"\b([A-Z][A-Z0-9_]{3,40}|[A-Z][A-Za-z0-9]{4,40})\b")?;
        let stopwords: HashSet<&str> = [
            "String", "Option", "Result", "Error", "Default", "Clone", "Debug", "Serialize",
            "Deserialize", "TODO", "NOTE", "FIXME", "HTTP", "HTTPS", "JSON", "UTF8", "NULL",
            "TRUE", "FALSE", "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE",
        ]
        .into_iter()
        .collect();

        let mut updated_files = 0;
        let mut seen_paths = HashSet::new();
        for entry in WalkDir::new(workspace_root)
            .into_iter()
            .filter_entry(|entry| !IGNORED_DIRECTORIES.contains(&entry.file_name().to_string_lossy().as_ref()))
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_file())
        {
            let path = entry.path();
            let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("");
            if !INDEX_EXTENSIONS.contains(&extension) {
                continue;
            }

            let relative_path = path.strip_prefix(workspace_root).unwrap_or(path)
                .to_string_lossy().replace('\\', "/");
            seen_paths.insert(relative_path.clone());
            let bytes = fs::read(path)?;
            let hash = blake3::hash(&bytes).to_hex().to_string();
            let existing_hash: Option<String> = self.connection.query_row(
                "SELECT hash FROM file_hashes WHERE path = ?1",
                params![relative_path],
                |row| row.get(0),
            ).ok();
            if existing_hash.as_deref() == Some(hash.as_str()) {
                continue;
            }

            let content = String::from_utf8_lossy(&bytes);
            let lines: Vec<&str> = content.lines().collect();
            let transaction = self.connection.transaction()?;
            transaction.execute("DELETE FROM glossary_terms WHERE source_file = ?1", params![relative_path])?;
            for (index, line) in lines.iter().enumerate() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let snippet = lines.get(index + 1).copied().map(str::trim)
                    .filter(|next| !next.is_empty() && !next.starts_with('#'))
                    .unwrap_or(trimmed);

                if let Some(captures) = heading.captures(trimmed) {
                    let term = captures[1].trim_matches('`').trim();
                    insert_term(&transaction, term, "heading", &relative_path, index + 1, snippet)?;
                }
                if let Some(captures) = table_row.captures(trimmed) {
                    let term = captures[1].trim();
                    if !term.starts_with("---") && !term.starts_with(":---") {
                        insert_term(&transaction, term, "table_key", &relative_path, index + 1, captures[2].trim())?;
                    }
                }
                for captures in inline_code.captures_iter(trimmed) {
                    let term = &captures[1];
                    if !stopwords.contains(term) {
                        insert_term(&transaction, term, "inline_code", &relative_path, index + 1, trimmed)?;
                    }
                }
                for captures in domain_term.captures_iter(trimmed) {
                    insert_term(&transaction, &captures[1], "domain_term", &relative_path, index + 1, trimmed)?;
                }
                if extension != "md" && extension != "txt" && extension != "csv" {
                    for captures in code_identifier.captures_iter(trimmed) {
                        let term = &captures[1];
                        if !stopwords.contains(term) {
                            insert_term(&transaction, term, "code_ident", &relative_path, index + 1, trimmed)?;
                        }
                    }
                }
            }
            transaction.execute(
                "INSERT INTO file_hashes (path, hash) VALUES (?1, ?2)
                 ON CONFLICT(path) DO UPDATE SET hash = excluded.hash",
                params![relative_path, hash],
            )?;
            transaction.commit()?;
            updated_files += 1;
        }

        let mut statement = self.connection.prepare("SELECT path FROM file_hashes")?;
        let tracked: Vec<String> = statement.query_map([], |row| row.get(0))?
            .filter_map(Result::ok).collect();
        drop(statement);
        for old_path in tracked {
            if !seen_paths.contains(&old_path) {
                self.connection.execute("DELETE FROM glossary_terms WHERE source_file = ?1", params![old_path])?;
                self.connection.execute("DELETE FROM file_hashes WHERE path = ?1", params![old_path])?;
            }
        }

        let total_terms = self.connection.query_row("SELECT COUNT(DISTINCT term) FROM glossary_terms", [], |row| row.get(0))?;
        Ok((updated_files, total_terms))
    }

    pub fn load_all_entries(&self) -> Result<Vec<GlossaryEntry>> {
        let mut statement = self.connection.prepare(
            "SELECT term, category, source_file, line_number, snippet FROM glossary_terms
             ORDER BY CASE category WHEN 'table_key' THEN 1 WHEN 'heading' THEN 2 WHEN 'inline_code' THEN 3 ELSE 4 END, term",
        )?;
        let entries = statement.query_map([], |row| Ok(GlossaryEntry {
            term: row.get(0)?,
            category: row.get(1)?,
            source_file: row.get(2)?,
            line_number: row.get::<_, i64>(3)? as usize,
            snippet: row.get(4)?,
        }))?.collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(entries)
    }

    pub fn ground_terms_in_text(&self, text: &str, entries: &[GlossaryEntry]) -> Vec<GlossaryEntry> {
        let mut seen = HashSet::new();
        entries.iter()
            .filter(|entry| entry.term.chars().count() >= 3)
            .filter(|entry| matches!(entry.category.as_str(), "table_key" | "heading" | "inline_code" | "code_ident"))
            .filter(|entry| text.contains(&entry.term))
            .filter(|entry| seen.insert(entry.term.clone()))
            .take(15)
            .cloned()
            .collect()
    }
}

fn insert_term(
    connection: &Connection,
    term: &str,
    category: &str,
    source_file: &str,
    line_number: usize,
    snippet: &str,
) -> Result<()> {
    let term = term.trim();
    if term.chars().count() < 2 {
        return Ok(());
    }
    let snippet: String = snippet.chars().take(160).collect();
    connection.execute(
        "INSERT OR IGNORE INTO glossary_terms (term, category, source_file, line_number, snippet)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![term, category, source_file, line_number as i64, snippet],
    )?;
    Ok(())
}
