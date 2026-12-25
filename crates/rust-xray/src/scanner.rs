use proc_macro2::{LineColumn, Span};
use quote::ToTokens;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::{
    Attribute, Block, Expr, ExprAsync, ExprCall, ExprClosure, ExprIndex, ExprLit, ExprMethodCall,
    FnArg, ImplItem, Item, ItemConst, ItemFn, ItemMod, ItemStatic, Lit, Local, Meta, Pat, ReturnType,
    Stmt,
};
use walkdir::WalkDir;

fn report_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = value.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    #[serde(default)]
    pub add_missing_deps: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    pub start_offset: usize,
    pub end_offset: usize,
    pub new_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FixSuggestion {
    pub description: String,
    pub edits: Vec<TextEdit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub rule_id: String,
    pub severity: String,
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub end_line: usize,
    pub end_column: usize,
    pub message: String,
    pub hint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<FixSuggestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub tool: String,
    pub version: String,
    pub files_scanned: usize,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, Default)]
pub struct ProjectContext {
    pub has_tokio: bool,
    pub cargo_toml_path: Option<PathBuf>,
}

impl ProjectContext {
    pub fn detect_for_path(path: &Path) -> Self {
        let normalized = fs::canonicalize(path).unwrap_or_else(|_| {
            std::env::current_dir()
                .map(|directory| directory.join(path))
                .unwrap_or_else(|_| path.to_path_buf())
        });
        let mut current = if normalized.is_file() {
            normalized.parent().map(Path::to_path_buf)
        } else {
            Some(normalized)
        };
        while let Some(directory) = current {
            let candidate = directory.join("Cargo.toml");
            if candidate.is_file() {
                if let Ok(source) = fs::read_to_string(&candidate) {
                    return Self {
                        has_tokio: parse_has_tokio(&source),
                        cargo_toml_path: Some(candidate),
                    };
                }
            }
            current = directory.parent().map(Path::to_path_buf);
        }
        Self::default()
    }

    pub fn tokio_dependency_edit(&self, needs_fs: bool, needs_time: bool) -> Option<TextEdit> {
        if self.has_tokio {
            return None;
        }
        let cargo_path = self.cargo_toml_path.as_ref()?;
        let source = fs::read_to_string(cargo_path).ok()?;
        let mut features = Vec::new();
        if needs_fs {
            features.push("\"fs\"");
        }
        if needs_time {
            features.push("\"time\"");
        }
        let dependency = format!(
            "tokio = {{ version = \"1\", features = [{}] }}\n",
            features.join(", ")
        );
        let (offset, text) = dependency_insert(&source, dependency);
        Some(TextEdit {
            file: Some(report_path(cargo_path).to_string_lossy().to_string()),
            start_offset: offset,
            end_offset: offset,
            new_text: text,
        })
    }
}

pub fn parse_has_tokio(source: &str) -> bool {
    let mut in_dependencies = false;
    for raw in source.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let section = line.trim_matches(['[', ']']).trim();
            if section == "dependencies.tokio" || section.ends_with(".dependencies.tokio") {
                return true;
            }
            in_dependencies = section == "dependencies"
                || section == "dev-dependencies"
                || section == "build-dependencies"
                || section == "workspace.dependencies"
                || section.ends_with(".dependencies");
            continue;
        }
        if in_dependencies {
            if let Some((key, _)) = line.split_once('=') {
                if key.trim().trim_matches(['\'', '"']) == "tokio" {
                    return true;
                }
            }
        }
    }
    false
}

fn dependency_insert(source: &str, dependency: String) -> (usize, String) {
    let mut offset = 0;
    let mut insertion = None;
    let mut in_dependencies = false;
    for line in source.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if in_dependencies {
                break;
            }
            if trimmed == "[dependencies]" {
                in_dependencies = true;
                insertion = Some(offset + line.len());
            }
        } else if in_dependencies && !trimmed.is_empty() && !trimmed.starts_with('#') {
            insertion = Some(offset + line.len());
        }
        offset += line.len();
    }
    match insertion {
        Some(position) => {
            let prefix = if position > 0 && source.as_bytes().get(position - 1) != Some(&b'\n') {
                "\n"
            } else {
                ""
            };
            (position, format!("{prefix}{dependency}"))
        }
        None => {
            let prefix = if source.is_empty() || source.ends_with('\n') {
                "\n[dependencies]\n"
            } else {
                "\n\n[dependencies]\n"
            };
            (source.len(), format!("{prefix}{dependency}"))
        }
    }
}

#[derive(Debug, Clone)]
enum IgnoreRules {
    All,
    Selected(HashSet<String>),
}

impl IgnoreRules {
    fn matches(&self, rule_id: &str) -> bool {
        match self {
            Self::All => true,
            Self::Selected(rules) => rules.contains(rule_id),
        }
    }
}

struct SourceMap<'a> {
    source: &'a str,
    line_starts: Vec<usize>,
    ignores: HashMap<usize, IgnoreRules>,
}

impl<'a> SourceMap<'a> {
    fn new(source: &'a str) -> Self {
        let mut line_starts = vec![0];
        for (offset, byte) in source.bytes().enumerate() {
            if byte == b'\n' {
                line_starts.push(offset + 1);
            }
        }
        let mut ignores = HashMap::new();
        for (index, line) in source.lines().enumerate() {
            if let Some(rules) = Self::ignore_directive(line) {
                let line_number = index + 1;
                if line[..line.find("//").unwrap_or(line.len())]
                    .trim()
                    .is_empty()
                {
                    Self::merge_ignore(&mut ignores, line_number + 1, rules.clone());
                    Self::merge_ignore(&mut ignores, line_number, rules);
                } else {
                    Self::merge_ignore(&mut ignores, line_number, rules);
                }
            }
        }
        Self {
            source,
            line_starts,
            ignores,
        }
    }

    fn ignore_directive(line: &str) -> Option<IgnoreRules> {
        let comment = line.split_once("//")?.1.trim();
        let specification = comment
            .strip_prefix("rust-xray:ignore")
            .or_else(|| comment.strip_prefix("rust-xray-ignore"))?
            .trim_start_matches([':', '=', ' ']);
        if specification.is_empty()
            || specification == "*"
            || specification.eq_ignore_ascii_case("all")
        {
            return Some(IgnoreRules::All);
        }
        let rules = specification
            .split(|character: char| character == ',' || character.is_whitespace())
            .filter(|token| token.starts_with("RUST-") || token.starts_with("rust-"))
            .map(str::to_ascii_uppercase)
            .collect();
        Some(IgnoreRules::Selected(rules))
    }

    fn merge_ignore(target: &mut HashMap<usize, IgnoreRules>, line: usize, incoming: IgnoreRules) {
        match (target.get_mut(&line), incoming) {
            (Some(value), IgnoreRules::All) => *value = IgnoreRules::All,
            (Some(IgnoreRules::All), _) => {}
            (Some(IgnoreRules::Selected(current)), IgnoreRules::Selected(next)) => {
                current.extend(next)
            }
            (None, value) => {
                target.insert(line, value);
            }
        }
    }

    fn ignored(&self, line: usize, rule_id: &str) -> bool {
        self.ignores
            .get(&line)
            .is_some_and(|rules| rules.matches(rule_id))
    }

    fn offset(&self, location: LineColumn) -> usize {
        if location.line == 0 {
            return 0;
        }
        let start = *self
            .line_starts
            .get(location.line - 1)
            .unwrap_or(&self.source.len());
        let mut offset = start.saturating_add(location.column).min(self.source.len());
        while offset > start && !self.source.is_char_boundary(offset) {
            offset -= 1;
        }
        offset
    }

    fn offsets(&self, span: Span) -> (usize, usize) {
        (self.offset(span.start()), self.offset(span.end()))
    }

    fn slice(&self, span: Span) -> &str {
        let (start, end) = self.offsets(span);
        &self.source[start..end]
    }

    fn after(&self, span: Span) -> &str {
        let (_, end) = self.offsets(span);
        let line_end = self.source[end..]
            .find('\n')
            .map_or(self.source.len(), |size| end + size);
        &self.source[end..line_end]
    }

    fn preceding(&self, span: Span, bytes: usize) -> &str {
        let (start, _) = self.offsets(span);
        let mut from = start.saturating_sub(bytes);
        while from < start && !self.source.is_char_boundary(from) {
            from += 1;
        }
        &self.source[from..start]
    }
}

pub fn scan_path(target: &Path) -> Result<ScanReport, String> {
    scan_path_with_options(target, &ScanOptions::default())
}

pub fn scan_path_with_options(target: &Path, options: &ScanOptions) -> Result<ScanReport, String> {
    let target = fs::canonicalize(target)
        .map_err(|error| format!("Path does not exist: {} ({error})", target.display()))?;
    let mut files = Vec::new();
    if target.is_file() {
        if target.extension().and_then(|value| value.to_str()) == Some("rs") {
            files.push(target.clone());
        }
    } else if target.is_dir() {
        for entry in WalkDir::new(&target).into_iter().filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            name != "target" && !name.starts_with('.')
        }) {
            let entry = entry.map_err(|error| error.to_string())?;
            if entry.file_type().is_file()
                && entry.path().extension().and_then(|value| value.to_str()) == Some("rs")
            {
                files.push(entry.path().to_path_buf());
            }
        }
    } else {
        return Err(format!("Path does not exist: {}", target.display()));
    }
    files.sort();
    let mut diagnostics = Vec::new();
    for file in &files {
        let context = ProjectContext::detect_for_path(file);
        let scope_root = context
            .cargo_toml_path
            .as_deref()
            .and_then(Path::parent)
            .or_else(|| if target.is_dir() { Some(target.as_path()) } else { file.parent() });
        let relative_file = scope_root
            .and_then(|root| file.strip_prefix(root).ok())
            .unwrap_or(file);
        let in_tests = relative_file
            .components()
            .any(|component| component.as_os_str() == "tests" || component.as_os_str() == "benches")
            || file.file_stem().and_then(|value| value.to_str()) == Some("tests");
        diagnostics.extend(scan_file_with_options(file, options, in_tests)?);
    }
    Ok(ScanReport {
        tool: "rust-xray".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        files_scanned: files.len(),
        diagnostics,
    })
}

pub fn scan_file(path: &Path) -> Result<Vec<Diagnostic>, String> {
    scan_file_with_options(path, &ScanOptions::default(), false)
}

pub fn scan_file_with_options(
    path: &Path,
    options: &ScanOptions,
    default_in_test: bool,
) -> Result<Vec<Diagnostic>, String> {
    let source = fs::read_to_string(path)
        .map_err(|error| format!("Failed to read {}: {error}", path.display()))?;
    let context = ProjectContext::detect_for_path(path);
    scan_source_internal(
        &report_path(path).to_string_lossy(),
        &source,
        options,
        &context,
        default_in_test,
    )
    .map_err(|error| format!("Failed to parse {}: {error}", path.display()))
}

pub fn scan_source(file: &str, source: &str) -> Result<Vec<Diagnostic>, syn::Error> {
    scan_source_with_options(file, source, &ScanOptions::default())
}

pub fn scan_source_with_options(
    file: &str,
    source: &str,
    options: &ScanOptions,
) -> Result<Vec<Diagnostic>, syn::Error> {
    scan_source_internal(file, source, options, &ProjectContext::default(), false)
}

fn scan_source_internal(
    file: &str,
    source: &str,
    options: &ScanOptions,
    context: &ProjectContext,
    default_in_test: bool,
) -> Result<Vec<Diagnostic>, syn::Error> {
    let syntax = syn::parse_file(source)?;
    let map = SourceMap::new(source);
    let mut scanner = Scanner {
        file,
        map: &map,
        context,
        options,
        diagnostics: Vec::new(),
        in_test: default_in_test,
        in_async: false,
        in_extern: false,
        loop_depth: 0,
        fn_returns_result: false,
        used_after: HashSet::new(),
    };
    scanner.visit_file(&syntax);
    Ok(scanner.diagnostics)
}

struct Scanner<'a> {
    file: &'a str,
    map: &'a SourceMap<'a>,
    context: &'a ProjectContext,
    options: &'a ScanOptions,
    diagnostics: Vec<Diagnostic>,
    in_test: bool,
    in_async: bool,
    in_extern: bool,
    loop_depth: usize,
    fn_returns_result: bool,
    used_after: HashSet<String>,
}

impl Scanner<'_> {
    fn emit(
        &mut self,
        rule_id: &str,
        severity: &str,
        span: Span,
        message: impl Into<String>,
        hint: impl Into<String>,
        fix: Option<FixSuggestion>,
    ) {
        let start = span.start();
        if self.in_test || self.map.ignored(start.line, rule_id) {
            return;
        }
        let end = span.end();
        self.diagnostics.push(Diagnostic {
            rule_id: rule_id.to_string(),
            severity: severity.to_string(),
            file: self.file.to_string(),
            line: start.line,
            column: start.column,
            end_line: end.line,
            end_column: end.column,
            message: message.into(),
            hint: hint.into(),
            fix,
        });
    }

    fn cfg_test(attributes: &[Attribute]) -> bool {
        attributes.iter().any(Self::test_attribute)
    }

    fn test_attribute(attribute: &Attribute) -> bool {
        if attribute
            .path()
            .segments
            .last()
            .is_some_and(|segment| segment.ident == "test")
        {
            return true;
        }
        if !attribute.path().is_ident("cfg") {
            return false;
        }
        attribute
            .parse_args::<Meta>()
            .map(|meta| Self::cfg_requires_test(&meta))
            .unwrap_or(false)
    }

    fn allow_has_reason(attribute: &Attribute) -> bool {
        let mut has_reason = false;
        let parsed = attribute.parse_nested_meta(|meta| {
            if meta.path.is_ident("reason") {
                let value: syn::LitStr = meta.value()?.parse()?;
                has_reason = !value.value().trim().is_empty();
            }
            Ok(())
        });
        parsed.is_ok() && has_reason
    }

    fn cfg_requires_test(meta: &Meta) -> bool {
        match meta {
            Meta::Path(path) => path.is_ident("test"),
            Meta::List(list) if list.path.is_ident("all") => {
                let nested = syn::punctuated::Punctuated::<Meta, syn::Token![,]>::parse_terminated;
                list.parse_args_with(nested)
                    .is_ok_and(|values| values.iter().any(Self::cfg_requires_test))
            }
            Meta::List(list) if list.path.is_ident("any") => {
                let nested = syn::punctuated::Punctuated::<Meta, syn::Token![,]>::parse_terminated;
                list.parse_args_with(nested)
                    .is_ok_and(|values| !values.is_empty() && values.iter().all(Self::cfg_requires_test))
            }
            _ => false,
        }
    }

    fn impl_item_attributes(item: &ImplItem) -> &[Attribute] {
        match item {
            ImplItem::Const(value) => &value.attrs,
            ImplItem::Fn(value) => &value.attrs,
            ImplItem::Macro(value) => &value.attrs,
            ImplItem::Type(value) => &value.attrs,
            _ => &[],
        }
    }

    fn item_attributes(item: &Item) -> &[Attribute] {
        match item {
            Item::Const(value) => &value.attrs,
            Item::Enum(value) => &value.attrs,
            Item::ExternCrate(value) => &value.attrs,
            Item::Fn(value) => &value.attrs,
            Item::ForeignMod(value) => &value.attrs,
            Item::Impl(value) => &value.attrs,
            Item::Macro(value) => &value.attrs,
            Item::Mod(value) => &value.attrs,
            Item::Static(value) => &value.attrs,
            Item::Struct(value) => &value.attrs,
            Item::Trait(value) => &value.attrs,
            Item::TraitAlias(value) => &value.attrs,
            Item::Type(value) => &value.attrs,
            Item::Union(value) => &value.attrs,
            Item::Use(value) => &value.attrs,
            _ => &[],
        }
    }

    fn result_return(output: &ReturnType) -> bool {
        match output {
            ReturnType::Default => false,
            ReturnType::Type(_, value) => quote::quote!(#value).to_string().contains("Result"),
        }
    }

    fn path_text(path: &syn::Path) -> String {
        path.segments
            .iter()
            .map(|segment| segment.ident.to_string())
            .collect::<Vec<_>>()
            .join("::")
    }

    fn likely_result(expression: &Expr) -> bool {
        let value = expression.to_token_stream().to_string();
        [
            "read", "write", "open", "create", "remove", "parse", "lock", "send", "recv", "bind",
            "connect", "execute", "query", "fetch", "flush", "sync_all", "var",
        ]
        .iter()
        .any(|marker| value.contains(marker))
    }

    fn block_usage(block: &Block, name: &str) -> (bool, bool) {
        let mut collector = IdentCollector::default();
        collector.visit_block(block);
        let count = collector
            .identifiers
            .iter()
            .filter(|item| item.as_str() == name)
            .count();
        let text = block.to_token_stream().to_string();
        let mutates = ["push", "insert", "clear", "pop", "into_bytes", "into_boxed"]
            .iter()
            .any(|operation| text.contains(&format!("{name} . {operation}")));
        (count > 0, mutates)
    }

    fn fix(&self, span: Span, description: String, new_text: String) -> FixSuggestion {
        let (start_offset, end_offset) = self.map.offsets(span);
        FixSuggestion {
            description,
            edits: vec![TextEdit {
                file: None,
                start_offset,
                end_offset,
                new_text,
            }],
        }
    }
}

#[derive(Default)]
struct IdentCollector {
    identifiers: Vec<String>,
}

impl<'ast> Visit<'ast> for IdentCollector {
    fn visit_expr_path(&mut self, node: &'ast syn::ExprPath) {
        if let Some(identifier) = node.path.get_ident() {
            self.identifiers.push(identifier.to_string());
        }
        visit::visit_expr_path(self, node);
    }
}

impl<'ast> Visit<'ast> for Scanner<'_> {
    fn visit_file(&mut self, node: &'ast syn::File) {
        let previous = self.in_test;
        self.in_test |= Self::cfg_test(&node.attrs);
        visit::visit_file(self, node);
        self.in_test = previous;
    }

    fn visit_item(&mut self, node: &'ast Item) {
        let previous = self.in_test;
        self.in_test |= Self::cfg_test(Self::item_attributes(node));
        visit::visit_item(self, node);
        self.in_test = previous;
    }

    fn visit_impl_item(&mut self, node: &'ast ImplItem) {
        let previous = self.in_test;
        self.in_test |= Self::cfg_test(Self::impl_item_attributes(node));
        visit::visit_impl_item(self, node);
        self.in_test = previous;
    }

    fn visit_attribute(&mut self, node: &'ast Attribute) {
        if !self.in_test && node.path().is_ident("allow") {
            if !Self::allow_has_reason(node) {
                self.emit(
                    "RUST-016",
                    "warning",
                    node.span(),
                    "`#[allow(...)]` suppresses a lint without recording why it is safe",
                    "Add `reason = \"...\"` or remove the suppression after fixing the underlying lint.",
                    None,
                );
            }
        }
        visit::visit_attribute(self, node);
    }

    fn visit_item_mod(&mut self, node: &'ast ItemMod) {
        let previous = self.in_test;
        self.in_test |= Self::cfg_test(&node.attrs);
        visit::visit_item_mod(self, node);
        self.in_test = previous;
    }

    fn visit_item_fn(&mut self, node: &'ast ItemFn) {
        let previous = (
            self.in_test,
            self.in_async,
            self.in_extern,
            self.fn_returns_result,
        );
        self.in_test |= Self::cfg_test(&node.attrs);
        self.in_async = node.sig.asyncness.is_some();
        self.in_extern |= node.sig.abi.is_some()
            || node.attrs.iter().any(|attribute| {
                attribute.path().is_ident("no_mangle") || attribute.path().is_ident("wasm_bindgen")
            });
        self.fn_returns_result = Self::result_return(&node.sig.output);

        if node.sig.unsafety.is_some()
            && !self
                .map
                .preceding(node.sig.span(), 120)
                .contains("// SAFETY:")
        {
            self.emit(
                "RUST-013",
                "error",
                node.sig.span(),
                format!(
                    "unsafe fn `{}` lacks a documented safety invariant",
                    node.sig.ident
                ),
                "Add a precise // SAFETY: comment or replace the unsafe API.",
                None,
            );
        }

        if !self.in_extern {
            for argument in &node.sig.inputs {
                if let FnArg::Typed(pattern_type) = argument {
                    if let Pat::Ident(pattern) = &*pattern_type.pat {
                        let identifier = pattern.ident.to_string();
                        let type_text = pattern_type.ty.to_token_stream().to_string();
                        let is_string = type_text == "String";
                        let is_vec = type_text.starts_with("Vec <");
                        if (is_string || is_vec) && pattern.mutability.is_none() {
                            let (used, mutates) = Self::block_usage(&node.block, &identifier);
                            if used && !mutates {
                                self.emit(
                                    "RUST-007",
                                    "info",
                                    pattern_type.span(),
                                    format!("Owned parameter `{identifier}` is only read"),
                                    "Consider changing the parameter to `&str` or a slice after checking all callers.",
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        }

        visit::visit_item_fn(self, node);
        (
            self.in_test,
            self.in_async,
            self.in_extern,
            self.fn_returns_result,
        ) = previous;
    }

    fn visit_expr_async(&mut self, node: &'ast ExprAsync) {
        let previous = self.in_async;
        self.in_async = true;
        visit::visit_expr_async(self, node);
        self.in_async = previous;
    }

    fn visit_expr_closure(&mut self, node: &'ast ExprClosure) {
        let previous = (self.in_async, self.fn_returns_result);
        self.in_async = node.asyncness.is_some();
        self.fn_returns_result = Self::result_return(&node.output);
        visit::visit_expr_closure(self, node);
        (self.in_async, self.fn_returns_result) = previous;
    }

    fn visit_expr_for_loop(&mut self, node: &'ast syn::ExprForLoop) {
        self.loop_depth += 1;
        visit::visit_expr_for_loop(self, node);
        self.loop_depth -= 1;
    }

    fn visit_expr_while(&mut self, node: &'ast syn::ExprWhile) {
        self.loop_depth += 1;
        visit::visit_expr_while(self, node);
        self.loop_depth -= 1;
    }

    fn visit_expr_loop(&mut self, node: &'ast syn::ExprLoop) {
        self.loop_depth += 1;
        visit::visit_expr_loop(self, node);
        self.loop_depth -= 1;
    }

    fn visit_block(&mut self, node: &'ast Block) {
        let mut mutex_guards = Vec::<(String, Span)>::new();
        for (index, statement) in node.stmts.iter().enumerate() {
            let mut collector = IdentCollector::default();
            for future in &node.stmts[index + 1..] {
                collector.visit_stmt(future);
            }
            self.used_after = collector.identifiers.into_iter().collect();

            let statement_text = statement.to_token_stream().to_string();
            if let Stmt::Local(local) = statement {
                if statement_text.contains(". lock (") {
                    if let Pat::Ident(pattern) = &local.pat {
                        mutex_guards.push((pattern.ident.to_string(), local.span()));
                    }
                }
                if matches!(local.pat, Pat::Wild(_))
                    && local.init.as_ref().is_some_and(|initializer| {
                        let text = initializer.expr.to_token_stream().to_string();
                        [
                            "read",
                            "write",
                            "send",
                            "remove_file",
                            "flush",
                            "create",
                            "parse",
                        ]
                        .iter()
                        .any(|marker| text.contains(marker))
                    })
                {
                    self.emit(
                        "RUST-003",
                        "warning",
                        local.span(),
                        "A fallible result is silently discarded with `let _ = ...`",
                        "Handle the error or propagate it with `?`.",
                        None,
                    );
                }
            }

            let mut dropped = Vec::new();
            for (name, span) in &mutex_guards {
                if self.in_async && statement_text.contains(". await") {
                    self.emit(
                        "RUST-011",
                        "error",
                        *span,
                        format!("Synchronous MutexGuard `{name}` may be held across `.await`"),
                        "Drop the guard before `.await` or use the async runtime mutex.",
                        None,
                    );
                }
                if statement_text.contains(&format!("drop ( {name}")) {
                    dropped.push(name.clone());
                }
            }
            if !dropped.is_empty() {
                mutex_guards.retain(|(guard, _)| !dropped.contains(guard));
            }

            if let Stmt::Expr(expression, Some(_)) = statement {
                let text = expression.to_token_stream().to_string();
                let is_future = text.contains("_async (")
                    || text.contains("tokio :: spawn")
                    || text.contains("tokio :: fs ::")
                    || text.contains("tokio :: time :: sleep");
                if is_future && !text.contains(". await") {
                    let original = self.map.slice(expression.span());
                    let fix = self.in_async.then(|| FixSuggestion {
                        description: "Append `.await` to the Future".to_string(),
                        edits: vec![TextEdit {
                            file: None,
                            start_offset: self.map.offsets(expression.span()).0,
                            end_offset: self.map.offsets(expression.span()).1,
                            new_text: format!("{original}.await"),
                        }],
                    });
                    self.emit(
                        "RUST-012",
                        "error",
                        statement.span(),
                        "Future is created and discarded without `.await`",
                        "Poll the Future with `.await` or explicitly spawn and manage the task.",
                        fix,
                    );
                }
            }
            self.visit_stmt(statement);
        }
    }

    fn visit_local(&mut self, node: &'ast Local) {
        let tokens = node.to_token_stream().to_string();
        if tokens.contains("Arc :: new") && tokens.contains("Mutex :: new") {
            self.emit(
                "RUST-008",
                "info",
                node.span(),
                "Arc<Mutex<T>> is present; verify a multi-thread boundary is required",
                "Prefer borrowing, Rc<RefCell<T>>, or a narrower state owner when appropriate.",
                None,
            );
        }

        if let Pat::Ident(pattern) = &node.pat {
            let name = pattern.ident.to_string();
            let lower = name.to_ascii_lowercase();
            if [
                "api_key",
                "secret",
                "token",
                "password",
                "passwd",
                "private_key",
            ]
            .iter()
            .any(|marker| lower.contains(marker))
            {
                if let Some(initializer) = &node.init {
                    if let Expr::Lit(ExprLit {
                        lit: Lit::Str(value),
                        ..
                    }) = &*initializer.expr
                    {
                        let literal = value.value();
                        let lower = literal.to_ascii_lowercase();
                        let dummy = ["dummy", "test", "example", "changeme", "xxxx"]
                            .iter()
                            .any(|marker| lower.contains(marker));
                        if literal.len() >= 16 && !dummy {
                            let environment = name.to_ascii_uppercase();
                            let replacement = format!(
                                "std::env::var(\"{environment}\").expect(\"{environment} must be set\")"
                            );
                            self.emit(
                                "RUST-015",
                                "error",
                                value.span(),
                                format!("Hardcoded secret assigned to `{name}`"),
                                format!("Load `{environment}` from the environment at runtime."),
                                Some(self.fix(
                                    value.span(),
                                    "Replace secret literal with an environment lookup".to_string(),
                                    replacement,
                                )),
                            );
                        }
                    }
                }
            }
        }
        visit::visit_local(self, node);
    }

    fn visit_item_const(&mut self, node: &'ast ItemConst) {
        let lower = node.ident.to_string().to_ascii_lowercase();
        if ["api_key", "secret", "token", "password", "private_key"]
            .iter()
            .any(|marker| lower.contains(marker))
        {
            self.emit(
                "RUST-015",
                "error",
                node.span(),
                format!("Potential hardcoded secret constant `{}`", node.ident),
                "Load secrets at runtime instead of storing them in constants.",
                None,
            );
        }
        visit::visit_item_const(self, node);
    }

    fn visit_item_static(&mut self, node: &'ast ItemStatic) {
        let lower = node.ident.to_string().to_ascii_lowercase();
        if ["api_key", "secret", "token", "password", "private_key"]
            .iter()
            .any(|marker| lower.contains(marker))
        {
            self.emit(
                "RUST-015",
                "error",
                node.span(),
                format!("Potential hardcoded secret static `{}`", node.ident),
                "Load secrets at runtime instead of storing them in static items.",
                None,
            );
        }
        visit::visit_item_static(self, node);
    }

    fn visit_expr_method_call(&mut self, node: &'ast ExprMethodCall) {
        let method = node.method.to_string();
        if method == "unwrap" && node.args.is_empty() {
            let can_fix =
                self.fn_returns_result && !self.in_extern && Self::likely_result(&node.receiver);
            let fix = can_fix.then(|| {
                let (_, receiver_end) = self.map.offsets(node.receiver.span());
                let (_, call_end) = self.map.offsets(node.span());
                FixSuggestion {
                    description: "Replace `.unwrap()` with `?` error propagation".to_string(),
                    edits: vec![TextEdit {
                        file: None,
                        start_offset: receiver_end,
                        end_offset: call_end,
                        new_text: "?".to_string(),
                    }],
                }
            });
            self.emit(
                "RUST-001",
                "error",
                node.span(),
                "`.unwrap()` can panic in production code",
                if can_fix {
                    "Propagate the error with `?`."
                } else {
                    "Use `?`, `ok_or_else`, or an explicit fallback."
                },
                fix,
            );
        }
        if self.in_extern && matches!(method.as_str(), "unwrap" | "expect") {
            self.emit(
                "RUST-014",
                "error",
                node.span(),
                format!("Panic-inducing `.{method}()` is used at an FFI boundary"),
                "Return an error code and catch unwinding before crossing the boundary.",
                None,
            );
        }
        visit::visit_expr_method_call(self, node);
    }

    fn visit_expr_call(&mut self, node: &'ast ExprCall) {
        for argument in &node.args {
            if let Expr::MethodCall(method) = argument {
                if method.method == "clone" && method.args.is_empty() {
                    if let Expr::Path(path) = &*method.receiver {
                        if let Some(identifier) = path.path.get_ident() {
                            let name = identifier.to_string();
                            if !self.used_after.contains(&name) {
                                self.emit(
                                    "RUST-005",
                                    "warning",
                                    method.span(),
                                    format!("`{name}.clone()` may be an ownership escape hatch because `{name}` is not used later"),
                                    "Verify the callee ownership requirement and move the value when possible.",
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        }

        if let Expr::Path(path) = &*node.func {
            let function = Self::path_text(&path.path);
            if self.loop_depth > 0
                && matches!(
                    function.as_str(),
                    "String::new" | "Vec::new" | "Regex::new" | "regex::Regex::new"
                )
            {
                self.emit(
                    "RUST-006",
                    "warning",
                    node.span(),
                    format!("`{function}()` is called on every loop iteration"),
                    "Hoist the allocation or reuse a cleared buffer.",
                    None,
                );
            }

            if self.in_async {
                let async_file = match function.as_str() {
                    "std::fs::read" => Some("tokio::fs::read"),
                    "std::fs::read_to_string" => Some("tokio::fs::read_to_string"),
                    "std::fs::write" => Some("tokio::fs::write"),
                    "std::fs::remove_file" => Some("tokio::fs::remove_file"),
                    "std::fs::create_dir_all" => Some("tokio::fs::create_dir_all"),
                    _ => None,
                };
                if let Some(replacement_path) = async_file {
                    if !self
                        .map
                        .after(node.span())
                        .trim_start()
                        .starts_with(".await")
                    {
                        let (start_offset, end_offset) = self.map.offsets(node.span());
                        let replacement = format!(
                            "{}.await",
                            self.map
                                .slice(node.span())
                                .replacen(&function, replacement_path, 1)
                        );
                        let (fix, hint) = if self.context.has_tokio {
                            (
                                Some(self.fix(
                                    node.span(),
                                    format!("Replace with `{replacement_path}(...).await`"),
                                    replacement,
                                )),
                                format!(
                                    "Replace blocking I/O with `{replacement_path}(...).await`."
                                ),
                            )
                        } else if self.options.add_missing_deps {
                            let mut edits = vec![TextEdit {
                                file: None,
                                start_offset,
                                end_offset,
                                new_text: replacement,
                            }];
                            if let Some(edit) = self.context.tokio_dependency_edit(true, false) {
                                edits.push(edit);
                            }
                            (
                                Some(FixSuggestion {
                                    description:
                                        "Replace blocking I/O and add the minimal tokio dependency"
                                            .to_string(),
                                    edits,
                                }),
                                "Replace the call and add tokio with the fs feature.".to_string(),
                            )
                        } else {
                            (
                                None,
                                "Cargo.toml has no tokio dependency. Add it explicitly or use spawn_blocking.".to_string(),
                            )
                        };
                        self.emit(
                            "RUST-009",
                            "error",
                            node.span(),
                            format!("Blocking `{function}` is called in an async context"),
                            hint,
                            fix,
                        );
                    }
                }

                if function == "std::thread::sleep"
                    && !self
                        .map
                        .after(node.span())
                        .trim_start()
                        .starts_with(".await")
                {
                    let (start_offset, end_offset) = self.map.offsets(node.span());
                    let replacement = format!(
                        "{}.await",
                        self.map.slice(node.span()).replacen(
                            "std::thread::sleep",
                            "tokio::time::sleep",
                            1
                        )
                    );
                    let (fix, hint) = if self.context.has_tokio {
                        (
                            Some(self.fix(
                                node.span(),
                                "Replace with `tokio::time::sleep(...).await`".to_string(),
                                replacement,
                            )),
                            "Replace blocking sleep with `tokio::time::sleep(...).await`."
                                .to_string(),
                        )
                    } else if self.options.add_missing_deps {
                        let mut edits = vec![TextEdit {
                            file: None,
                            start_offset,
                            end_offset,
                            new_text: replacement,
                        }];
                        if let Some(edit) = self.context.tokio_dependency_edit(false, true) {
                            edits.push(edit);
                        }
                        (
                            Some(FixSuggestion {
                                description:
                                    "Replace blocking sleep and add the minimal tokio dependency"
                                        .to_string(),
                                edits,
                            }),
                            "Replace the call and add tokio with the time feature.".to_string(),
                        )
                    } else {
                        (
                            None,
                            "Use the active runtime timer or explicitly add tokio before applying a repair.".to_string(),
                        )
                    };
                    self.emit(
                        "RUST-010",
                        "error",
                        node.span(),
                        "Blocking `std::thread::sleep` is called in an async context",
                        hint,
                        fix,
                    );
                }
            }
        }
        visit::visit_expr_call(self, node);
    }

    fn visit_expr_index(&mut self, node: &'ast ExprIndex) {
        if !node.index.to_token_stream().to_string().contains("..") {
            self.emit(
                "RUST-004",
                "warning",
                node.span(),
                "Direct indexing can panic when the index is out of bounds",
                "Use bounds-checked access such as `.get(i)` and handle the missing case.",
                None,
            );
        }
        visit::visit_expr_index(self, node);
    }

    fn visit_expr_try(&mut self, node: &'ast syn::ExprTry) {
        if self.in_extern {
            self.emit(
                "RUST-014",
                "error",
                node.span(),
                "The `?` operator can return across an FFI unwind boundary before panic containment",
                "Convert the error to an FFI-safe status or value inside the boundary.",
                None,
            );
        }
        visit::visit_expr_try(self, node);
    }

    fn visit_expr_unsafe(&mut self, node: &'ast syn::ExprUnsafe) {
        if !self.map.preceding(node.span(), 120).contains("// SAFETY:") {
            self.emit(
                "RUST-013",
                "error",
                node.span(),
                "Unsafe block lacks a `// SAFETY:` justification",
                "Document the memory-safety invariants immediately before the block or use a safe API.",
                None,
            );
        }
        visit::visit_expr_unsafe(self, node);
    }

    fn visit_macro(&mut self, node: &'ast syn::Macro) {
        let name = Self::path_text(&node.path);
        if self.in_extern && matches!(name.as_str(), "panic" | "std::panic") {
            self.emit(
                "RUST-014",
                "error",
                node.span(),
                "`panic!()` is used at an FFI boundary",
                "Catch unwinding and convert the failure to an FFI-safe result.",
                None,
            );
        }
        if matches!(
            name.as_str(),
            "todo" | "unimplemented" | "unreachable" | "std::todo" | "std::unimplemented"
        ) {
            self.emit(
                "RUST-002",
                "error",
                node.span(),
                format!("Production placeholder `{name}!()` remains in source"),
                "Implement the branch or return an explicit error.",
                None,
            );
        }
        visit::visit_macro(self, node);
    }
}
