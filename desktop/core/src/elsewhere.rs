// A path in a reply that isn't on this machine: an agent here often works on
// another of Mike's (over ssh) and names a folder there, and a click only
// looked here and said "Couldn't find YouTube." (28 Dec 2026, a folder on
// bruce's drive). Each other machine that's online is asked with
// `files.list`; this says which paths to ask about, what an answer means,
// and what to say when none has it. The asking is reply_links.rs's.
use crate::reducer::text::is_windows_path;
use serde_json::Value;

/// What another machine said about a path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    /// It's there, by its whole path on that machine (`~` is its own home).
    Folder(String),
    File(String),
    NotThere,
    /// It didn't say: offline, too old, or not allowed to read it.
    Unknown,
}

/// The path to ask other machines about, for one a reply wrote: a whole path
/// or one from home (`~/dev`, each machine's own). One from the thread's
/// folder is only ever meant here.
pub fn path_to_ask(written: &str) -> Option<String> {
    let path = crate::file_refs::strip_line(written.trim());
    let path = if is_windows_path(path) {
        path.trim_end_matches(['/', '\\'])
    } else {
        path.trim_end_matches('/')
    };
    (path.len() > 1 && (path.starts_with('/') || path.starts_with("~/")) || is_windows_path(path))
        .then(|| path.to_owned())
}

/// Whether `path`, which couldn't be read here, is one this machine doesn't
/// have. Windows refuses a Mac's `/Volumes/Media` rather than not finding it,
/// as it names no drive. A share (`//server/x`) stays refused.
pub fn isnt_here(path: &str, error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
        || (!std::path::Path::new(path).is_absolute() && !path.starts_with("//"))
}

/// What `files.list` for `asked` came back with: its listing, or its error's
/// words, which end with the whole path (runner/src/files.ts, listFolderFor).
pub fn answer(asked: &str, said: Result<&Value, &str>) -> Answer {
    match said {
        Ok(list) => Answer::Folder(list["path"].as_str().unwrap_or(asked).to_owned()),
        Err(e) if e.starts_with("Not a folder") => Answer::File(
            e.split_once(": ")
                .map_or(asked, |(_, path)| path)
                .to_owned(),
        ),
        // A path of another system's (`C:\` asked of a Mac) isn't there.
        Err(e) if e.starts_with("No such folder") || e.starts_with("path must be absolute") => {
            Answer::NotThere
        }
        Err(_) => Answer::Unknown,
    }
}

fn listed(names: &[String], last: &str) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., end] => format!("{} {last} {end}", rest.join(", ")),
    }
}

/// While they're being asked.
pub fn looking_words(name: &str, asking: &[String]) -> String {
    format!("Looking for {name} on {}…", listed(asking, "and"))
}

/// None has it: where it isn't, and who couldn't say.
pub fn not_found_words(name: &str, without: &[String], unknown: &[String]) -> String {
    let mut words = format!("Couldn't find {name} on this computer");
    if !without.is_empty() {
        words = format!("{words} or on {}", listed(without, "or"));
    }
    if !unknown.is_empty() {
        words = format!("{words}, and couldn't check {}", listed(unknown, "or"));
    }
    words + "."
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn only_whole_paths_are_asked_about() {
        let ask = |p| path_to_ask(p);
        assert_eq!(
            ask("/Volumes/Media/YouTube/").as_deref(),
            Some("/Volumes/Media/YouTube")
        );
        assert_eq!(ask("~/dev/site").as_deref(), Some("~/dev/site"));
        assert_eq!(ask("/srv/a.ts:12-18").as_deref(), Some("/srv/a.ts"));
        assert_eq!(ask(r"C:\work\site").as_deref(), Some(r"C:\work\site"));
        assert_eq!(ask(r"C:\work\site\").as_deref(), Some(r"C:\work\site"));
        for here in ["src/a.ts", "a.ts", "/", "~", "~/", r"C:\", ""] {
            assert_eq!(ask(here), None, "{here}");
        }
    }

    #[test]
    fn a_path_of_another_system_isnt_here_even_when_refused() {
        use std::io::{Error, ErrorKind};
        let missing = Error::from(ErrorKind::NotFound);
        let refused = Error::from(ErrorKind::PermissionDenied);
        assert!(isnt_here("/Volumes/Media/a.txt", &missing));
        // Whole on a Mac or Linux, so refused there is there but unreadable.
        assert_eq!(isnt_here("/Volumes/Media/a.txt", &refused), cfg!(windows));
        assert_eq!(isnt_here(r"C:\work\a.txt", &refused), !cfg!(windows));
        assert!(!isnt_here("//server/share/a.txt", &refused));
        assert!(!isnt_here("//server", &refused));
    }

    #[test]
    fn an_answer_is_read_from_the_errors_words() {
        let list = json!({ "path": "/Users/bruce/dev", "entries": [] });
        assert_eq!(
            answer("~/dev", Ok(&list)),
            Answer::Folder("/Users/bruce/dev".into())
        );
        assert_eq!(
            answer("~/b.mp4", Err("Not a folder: /Users/bruce/b.mp4")),
            Answer::File("/Users/bruce/b.mp4".into())
        );
        for (words, want) in [
            ("No such folder: /a", Answer::NotThere),
            ("path must be absolute: C:/a", Answer::NotThere),
            ("bruce is offline", Answer::Unknown),
            ("Can't read /a: EACCES: permission denied", Answer::Unknown),
        ] {
            assert_eq!(answer("/a", Err(words)), want, "{words}");
        }
    }

    #[test]
    fn the_words_say_where_it_looked() {
        assert_eq!(
            looking_words("YouTube", &names(&["bruce", "tinker-desk"])),
            "Looking for YouTube on bruce and tinker-desk…"
        );
        assert_eq!(
            not_found_words("YouTube", &names(&["bruce", "cloud"]), &[]),
            "Couldn't find YouTube on this computer or on bruce or cloud."
        );
        assert_eq!(
            not_found_words("YouTube", &[], &names(&["bruce"])),
            "Couldn't find YouTube on this computer, and couldn't check bruce."
        );
        assert_eq!(
            not_found_words("YouTube", &[], &[]),
            "Couldn't find YouTube on this computer."
        );
    }
}
