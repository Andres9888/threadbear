// Ours, not upstream's: what a copy offers other apps besides words. Upstream
// kept a copied picture or file to itself, so it only pasted back into the
// app it came from.
use gpui::{ClipboardEntry, ClipboardItem};
use http_client::Url;

/// A list of files, as most apps and every browser read one.
const FILES: &str = "text/uri-list";
/// And as GNOME's Files does.
const FILES_FOR_GNOME: &str = "x-special/gnome-copied-files";

/// Each picture's and file list's MIME type, with its bytes.
pub(crate) fn pictures_and_files(item: &ClipboardItem) -> Vec<(&'static str, Vec<u8>)> {
    let mut offered = Vec::new();
    for entry in item.entries() {
        match entry {
            ClipboardEntry::String(_) => {}
            ClipboardEntry::Image(image) => {
                offered.push((image.format.mime_type(), image.bytes.clone()));
            }
            ClipboardEntry::ExternalPaths(paths) => {
                let files: Vec<String> = paths
                    .paths()
                    .iter()
                    .filter_map(|path| Url::from_file_path(path).ok())
                    .map(String::from)
                    .collect();
                if !files.is_empty() {
                    offered.push((FILES, (files.join("\r\n") + "\r\n").into_bytes()));
                    offered.push((
                        FILES_FOR_GNOME,
                        format!("copy\n{}", files.join("\n")).into_bytes(),
                    ));
                }
            }
        }
    }
    offered
}

/// The words of a copy. None for one that's only a picture or files, so an app
/// that takes words first isn't handed an empty line or a path instead.
pub(crate) fn words(item: &ClipboardItem) -> Option<String> {
    let mut entries = item.entries().iter();
    let any = entries.any(|entry| matches!(entry, ClipboardEntry::String(_)));
    (any || pictures_and_files(item).is_empty()).then(|| item.text().unwrap_or_default())
}
