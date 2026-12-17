//! The webview resolves the user's preference and supplies a supported locale.
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{LazyLock, RwLock};

#[derive(Deserialize)]
struct Catalog {
    locales: HashMap<String, String>,
    messages: HashMap<String, HashMap<String, String>>,
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/i18n.json")).expect("invalid translation catalog")
});
static LANGUAGE: RwLock<&'static str> = RwLock::new("en");

pub fn locale() -> &'static str {
    *LANGUAGE.read().unwrap()
}

pub fn select(locale: &str) -> bool {
    let next = CATALOG
        .locales
        .get_key_value(locale)
        .map_or("en", |(key, _)| key.as_str());
    let mut current = LANGUAGE.write().unwrap();
    let changed = *current != next;
    *current = next;
    changed
}

pub fn tr(key: &'static str) -> &'static str {
    let entry = &CATALOG.messages[key];
    entry.get(locale()).unwrap_or_else(|| &entry["en"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_supported_languages_and_falls_back_to_english() {
        select("zh-CN");
        assert_eq!(tr("menu.edit"), "编辑");
        assert!(!select("zh-CN"));
        assert!(select("invalid"));
        assert_eq!(tr("menu.edit"), "Edit");
    }
}
