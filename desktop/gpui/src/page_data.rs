//! The Data view of a hosted page with tables of its own (API 122): the
//! side pane's Data button swaps the page preview for its saved rows, a tab
//! per table, newest first, with Export CSV and deleting a row. Read through
//! the runner's `artifacts.data`, which only the app may call.

use crate::highlights::{Palette, SidePane};
use crate::push_button::PushButton;
use crate::spinner::Spinner;
use crate::style::px;
use crate::{icons, style};
use gpui_kit::component::{h_flex, v_flex, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use serde_json::{json, Value};

/// Rows on screen at once; Load more reads the next page.
const PAGE: u64 = 100;
/// Columns shown when a table doesn't fix its fields.
const MAX_COLUMNS: usize = 8;

#[derive(Clone, Debug, Default)]
pub(crate) struct PageData {
    /// The runner said the page has tables: the Data button shows.
    pub has_tables: bool,
    /// The Data view is up instead of the page.
    pub showing: bool,
    pub loading: bool,
    pub exporting: bool,
    pub error: Option<String>,
    pub tables: Vec<Table>,
    pub selected: usize,
    /// The selected table's rows read so far, newest first.
    pub rows: Vec<Row>,
    /// Where the next page starts, while there's more.
    pub more: Option<String>,
    /// The row whose Delete is waiting for a second click.
    pub confirming: Option<String>,
    /// Where the last export went.
    pub exported: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct Table {
    pub name: String,
    pub access: String,
    pub max_rows: u64,
    pub rows: u64,
    pub fields: Vec<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct Row {
    pub id: String,
    pub data: Value,
    pub created_at: f64,
}

impl PageData {
    pub(crate) fn total_rows(&self) -> u64 {
        self.tables.iter().map(|t| t.rows).sum()
    }

    fn table(&self) -> Option<&Table> {
        self.tables.get(self.selected)
    }

    /// The columns to show: the table's own fields, or the keys its rows use.
    fn columns(&self) -> Vec<String> {
        if let Some(table) = self.table().filter(|t| !t.fields.is_empty()) {
            return table.fields.clone();
        }
        let mut seen: Vec<String> = Vec::new();
        for row in &self.rows {
            if let Some(obj) = row.data.as_object() {
                for key in obj.keys() {
                    if !seen.contains(key) && seen.len() < MAX_COLUMNS {
                        seen.push(key.clone());
                    }
                }
            }
        }
        seen
    }
}

fn parse_tables(result: &Value) -> Vec<Table> {
    result["tables"]
        .as_array()
        .map(|tables| {
            tables
                .iter()
                .filter_map(|t| {
                    Some(Table {
                        name: t["name"].as_str()?.to_owned(),
                        access: t["access"].as_str().unwrap_or("owner").to_owned(),
                        max_rows: t["maxRows"].as_u64().unwrap_or(0),
                        rows: t["rows"].as_u64().unwrap_or(0),
                        fields: t["fields"]
                            .as_array()
                            .map(|f| {
                                f.iter()
                                    .filter_map(|f| f["name"].as_str().map(str::to_owned))
                                    .collect()
                            })
                            .unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_rows(result: &Value) -> (Vec<Row>, Option<String>) {
    let rows = result["rows"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|r| {
                    Some(Row {
                        id: r["id"].as_str()?.to_owned(),
                        data: r["data"].clone(),
                        created_at: r["createdAt"].as_f64().unwrap_or(0.),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (rows, result["cursor"].as_str().map(str::to_owned))
}

/// A cell's words: text as it is, yes/no for true/false, JSON for the rest.
pub(crate) fn cell_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => if *b { "Yes" } else { "No" }.to_owned(),
        Some(Value::Number(n)) => n.to_string(),
        Some(other) => other.to_string(),
    }
}

/// One CSV field, quoted when it has to be. A leading =, +, - or @ gets a
/// quote mark first, so a spreadsheet doesn't run a visitor's text as a formula.
pub(crate) fn csv_field(text: &str) -> String {
    let guarded = if text.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{text}")
    } else {
        text.to_owned()
    };
    if guarded.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", guarded.replace('"', "\"\""))
    } else {
        guarded
    }
}

pub(crate) fn to_csv(columns: &[String], rows: &[Row]) -> String {
    let mut out = String::new();
    let head: Vec<String> = columns
        .iter()
        .map(|c| csv_field(c))
        .chain(["added".to_owned()])
        .collect();
    out.push_str(&head.join(","));
    out.push('\n');
    for row in rows {
        let mut fields: Vec<String> = columns
            .iter()
            .map(|c| csv_field(&cell_text(row.data.get(c))))
            .collect();
        fields.push(iso_time(row.created_at));
        out.push_str(&fields.join(","));
        out.push('\n');
    }
    out
}

/// UTC, to the second (days-from-civil, Howard Hinnant's algorithm).
fn iso_time(ms: f64) -> String {
    let secs = (ms / 1000.).floor() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn ago(ms: f64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(ms);
    let secs = ((now - ms) / 1000.).max(0.) as u64;
    match secs {
        0..=59 => "just now".to_owned(),
        60..=3599 => format!("{}m ago", secs / 60),
        3600..=86_399 => format!("{}h ago", secs / 3600),
        _ => format!("{}d ago", secs / 86_400),
    }
}

/// Who can do what with a table, in a few words.
fn access_words(access: &str) -> &'static str {
    match access {
        "public-read" => "Anyone with the link can see it; only you can add",
        "public-write" => "Anyone with the link can add; only you can see",
        "public-read-write" => "Anyone with the link can see and add",
        _ => "Only you can see or add",
    }
}

/// A file in Downloads for an export, not over one that's there.
fn export_path(title: &str, table: &str) -> std::path::PathBuf {
    let clean = |s: &str| -> String {
        s.chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
            .collect::<String>()
            .trim_matches('-')
            .chars()
            .take(60)
            .collect()
    };
    let dir = std::path::Path::new(&crate::files::home_dir()).join("Downloads");
    let base = format!("{}-{}", clean(title), clean(table));
    let mut path = dir.join(format!("{base}.csv"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{base}-{n}.csv"));
        n += 1;
    }
    path
}

impl SidePane {
    fn page_data_mut(&mut self, panel_id: &str, opened: u64) -> Option<(&mut PageData, String)> {
        let open = self
            .files
            .open
            .get_mut(panel_id)
            .filter(|f| f.opened == opened)?;
        let crate::files::FileBody::Page(page) = &mut open.body else {
            return None;
        };
        let real = page.real.clone();
        Some((&mut page.data, real))
    }

    /// The tables and their counts: after an upload says the page has tables,
    /// on Refresh, and before the rows when the view opens.
    pub(crate) fn load_page_tables(
        &mut self,
        panel_id: &str,
        opened: u64,
        then_rows: bool,
        cx: &mut Context<Self>,
    ) {
        let Some((data, real)) = self.page_data_mut(panel_id, opened) else {
            return;
        };
        data.loading = true;
        data.error = None;
        let call = crate::call_action(
            self.client.clone(),
            "artifacts.data",
            json!({ "path": real, "req": { "op": "tables" } }),
        );
        let panel_id = panel_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = call.await.map_err(|e| e.message);
            this.update(cx, |this, cx| {
                let Some((data, _)) = this.page_data_mut(&panel_id, opened) else {
                    return;
                };
                match result {
                    Ok(result) => {
                        let tables = parse_tables(&result);
                        let keep = data
                            .table()
                            .and_then(|t| tables.iter().position(|n| n.name == t.name));
                        data.selected = keep.unwrap_or(0);
                        data.tables = tables;
                        data.has_tables = !data.tables.is_empty();
                        if then_rows && data.has_tables {
                            this.load_page_rows(&panel_id, opened, false, cx);
                            return;
                        }
                        data.loading = false;
                    }
                    Err(message) => {
                        data.loading = false;
                        data.error = Some(message);
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// The selected table's newest rows, or the next page of them.
    fn load_page_rows(&mut self, panel_id: &str, opened: u64, more: bool, cx: &mut Context<Self>) {
        let Some((data, real)) = self.page_data_mut(panel_id, opened) else {
            return;
        };
        let Some(table) = data.table().map(|t| t.name.clone()) else {
            return;
        };
        let cursor = if more { data.more.clone() } else { None };
        if more && cursor.is_none() {
            return;
        }
        data.loading = true;
        data.error = None;
        let mut req = json!({ "op": "list", "table": table, "order": "desc", "limit": PAGE });
        if let Some(cursor) = cursor {
            req["cursor"] = json!(cursor);
        }
        let call = crate::call_action(
            self.client.clone(),
            "artifacts.data",
            json!({ "path": real, "req": req }),
        );
        let panel_id = panel_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = call.await.map_err(|e| e.message);
            this.update(cx, |this, cx| {
                let Some((data, _)) = this.page_data_mut(&panel_id, opened) else {
                    return;
                };
                // Another tab chosen meanwhile: this answer is for the old one.
                if data.table().map(|t| t.name.as_str()) != Some(table.as_str()) {
                    return;
                }
                data.loading = false;
                match result {
                    Ok(result) => {
                        let (rows, cursor) = parse_rows(&result);
                        if more {
                            data.rows.extend(rows);
                        } else {
                            data.rows = rows;
                        }
                        data.more = cursor;
                    }
                    Err(message) => data.error = Some(message),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// The Data button: the rows instead of the page, or back.
    pub(crate) fn toggle_page_data(&mut self, panel_id: &str, opened: u64, cx: &mut Context<Self>) {
        let Some((data, _)) = self.page_data_mut(panel_id, opened) else {
            return;
        };
        data.showing = !data.showing;
        data.confirming = None;
        let showing = data.showing;
        cx.notify();
        if showing {
            self.load_page_tables(panel_id, opened, true, cx);
        }
    }

    fn select_page_table(&mut self, panel_id: &str, opened: u64, index: usize, cx: &mut Context<Self>) {
        let Some((data, _)) = self.page_data_mut(panel_id, opened) else {
            return;
        };
        if data.selected == index {
            return;
        }
        data.selected = index;
        data.rows.clear();
        data.more = None;
        data.confirming = None;
        self.load_page_rows(panel_id, opened, false, cx);
    }

    /// Delete, after its second click: gone from the list at once, and back
    /// with the error if the runner says no.
    fn delete_page_row(&mut self, panel_id: &str, opened: u64, id: String, cx: &mut Context<Self>) {
        let Some((data, real)) = self.page_data_mut(panel_id, opened) else {
            return;
        };
        if data.confirming.as_deref() != Some(id.as_str()) {
            data.confirming = Some(id);
            cx.notify();
            return;
        }
        data.confirming = None;
        let Some(table) = data.table().map(|t| t.name.clone()) else {
            return;
        };
        data.rows.retain(|r| r.id != id);
        if let Some(t) = data.tables.get_mut(data.selected) {
            t.rows = t.rows.saturating_sub(1);
        }
        let call = crate::call_action(
            self.client.clone(),
            "artifacts.data",
            json!({ "path": real, "req": { "op": "remove", "table": table, "id": id } }),
        );
        let panel_id = panel_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = call.await;
            this.update(cx, |this, cx| {
                if let Err(e) = result {
                    this.load_page_tables(&panel_id, opened, true, cx);
                    if let Some((data, _)) = this.page_data_mut(&panel_id, opened) {
                        data.error = Some(e.message);
                    }
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }

    /// Every row of the selected table, oldest first, as a CSV in Downloads,
    /// shown in Finder.
    fn export_page_table(&mut self, panel_id: &str, opened: u64, title: String, cx: &mut Context<Self>) {
        let columns_now;
        let (real, table) = {
            let Some((data, real)) = self.page_data_mut(panel_id, opened) else {
                return;
            };
            if data.exporting {
                return;
            }
            let Some(table) = data.table().map(|t| t.name.clone()) else {
                return;
            };
            data.exporting = true;
            data.exported = None;
            data.error = None;
            columns_now = data.columns();
            (real, table)
        };
        let client = self.client.clone();
        let panel_id = panel_id.to_owned();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let mut rows: Vec<Row> = Vec::new();
            let mut cursor: Option<String> = None;
            let outcome: Result<std::path::PathBuf, String> = async {
                loop {
                    let mut req = json!({ "op": "list", "table": table, "order": "asc", "limit": 200 });
                    if let Some(c) = &cursor {
                        req["cursor"] = json!(c);
                    }
                    let result = crate::call_action(
                        client.clone(),
                        "artifacts.data",
                        json!({ "path": real, "req": req }),
                    )
                    .await
                    .map_err(|e| e.message)?;
                    let (page, next) = parse_rows(&result);
                    rows.extend(page);
                    cursor = next;
                    if cursor.is_none() {
                        break;
                    }
                }
                let mut columns = columns_now.clone();
                for row in &rows {
                    if let Some(obj) = row.data.as_object() {
                        for key in obj.keys() {
                            if !columns.contains(key) {
                                columns.push(key.clone());
                            }
                        }
                    }
                }
                let path = export_path(&title, &table);
                std::fs::write(&path, to_csv(&columns, &rows)).map_err(|e| e.to_string())?;
                Ok(path)
            }
            .await;
            this.update(cx, |this, cx| {
                if let Some((data, _)) = this.page_data_mut(&panel_id, opened) {
                    data.exporting = false;
                    match &outcome {
                        Ok(path) => data.exported = Some(path.to_string_lossy().into_owned()),
                        Err(message) => data.error = Some(format!("Couldn't export: {message}")),
                    }
                }
                if let Ok(path) = outcome {
                    crate::files::reveal(
                        &path.to_string_lossy(),
                        crate::open_gate::Origin::ThisMac,
                        cx,
                    );
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// The Data button for the page's web row: only on a page with tables,
    /// with how many rows they hold.
    pub(crate) fn page_data_button(
        &self,
        data: &PageData,
        panel_id: &str,
        opened: u64,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !data.has_tables {
            return None;
        }
        let label = if data.tables.is_empty() {
            if data.showing { "Show page".to_owned() } else { "Data".to_owned() }
        } else if data.showing {
            "Show page".to_owned()
        } else {
            format!("Data · {}", data.total_rows())
        };
        let panel_id = panel_id.to_owned();
        Some(
            PushButton::new(
                "hl-page-data",
                label,
                if data.showing {
                    "Go back to the page"
                } else {
                    "See what this page has saved"
                },
            )
            .render(
                cx,
                cx.listener(move |this, _, _, cx| this.toggle_page_data(&panel_id, opened, cx)),
            ),
        )
    }

    /// The view that stands in for the page while Data is on.
    pub(crate) fn page_data_view(
        &self,
        data: &PageData,
        panel_id: &str,
        opened: u64,
        title: &str,
        public: bool,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let small = px(style::size::SMALL);
        let label = px(style::size::LABEL);
        if data.tables.is_empty() {
            let words = data.error.clone().unwrap_or_else(|| "Loading…".to_owned());
            return div()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .gap(px(6.))
                .when(data.loading, |d| d.child(Spinner::new().with_size(px(12.)).color(p.secondary)))
                .child(div().text_size(label).text_color(p.secondary).child(words))
                .into_any_element();
        }

        let tabs = h_flex()
            .flex_none()
            .px(px(10.))
            .pt(px(6.))
            .gap(px(4.))
            .border_b_1()
            .border_color(p.hairline)
            .children(data.tables.iter().enumerate().map(|(i, t)| {
                let on = i == data.selected;
                let panel_id = panel_id.to_owned();
                div()
                    .id(("hl-page-data-tab", i))
                    .px(px(9.))
                    .py(px(5.))
                    .rounded_t(px(6.))
                    .text_size(label)
                    .cursor_pointer()
                    .when(on, |d| d.bg(p.hover).text_color(p.fg).font_weight(FontWeight::SEMIBOLD))
                    .when(!on, |d| d.text_color(p.secondary).hover(|s| s.text_color(p.fg)))
                    .child(format!("{} · {}", t.name, t.rows))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.select_page_table(&panel_id, opened, i, cx)
                    }))
            }));

        let columns = data.columns();
        let header = h_flex()
            .flex_none()
            .px(px(10.))
            .py(px(6.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.hairline)
            .text_size(small)
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(p.secondary)
            .children(columns.iter().map(|c| div().flex_1().min_w_0().truncate().child(c.clone())))
            .child(div().w(px(64.)).flex_none().child("Added"))
            .child(div().w(px(58.)).flex_none());

        let rows = data.rows.iter().enumerate().map(|(i, row)| {
            let confirming = data.confirming.as_deref() == Some(row.id.as_str());
            let (panel_id, id) = (panel_id.to_owned(), row.id.clone());
            let delete = div()
                .id(("hl-page-data-delete", i))
                .w(px(58.))
                .flex_none()
                .flex()
                .justify_end()
                .cursor_pointer()
                .child(if confirming {
                    div()
                        .px(px(6.))
                        .py(px(1.))
                        .rounded(px(5.))
                        .bg(p.status_failed)
                        .text_color(gpui::white())
                        .text_size(small)
                        .font_weight(FontWeight::MEDIUM)
                        .child("Delete")
                        .into_any_element()
                } else {
                    icons::symbol("trash")
                        .with_size(px(12.))
                        .text_color(p.faint)
                        .into_any_element()
                })
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.delete_page_row(&panel_id, opened, id.clone(), cx)
                }));
            h_flex()
                .px(px(10.))
                .py(px(6.))
                .gap(px(8.))
                .items_start()
                .border_b_1()
                .border_color(p.hairline)
                .text_size(label)
                .text_color(p.fg)
                .children(columns.iter().map(|c| {
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .child(cell_text(row.data.get(c)))
                }))
                .child(
                    div()
                        .w(px(64.))
                        .flex_none()
                        .text_size(small)
                        .text_color(p.secondary)
                        .child(ago(row.created_at)),
                )
                .child(delete)
        });

        let empty = data.rows.is_empty() && !data.loading;
        let list = div()
            .id("hl-page-data-rows")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .children(rows)
            .when(empty, |d| {
                d.child(
                    div()
                        .p(px(16.))
                        .text_size(label)
                        .text_color(p.secondary)
                        .child("Nothing saved yet."),
                )
            })
            .when(data.more.is_some(), |d| {
                let panel_id = panel_id.to_owned();
                d.child(
                    div().p(px(10.)).child(
                        PushButton::new("hl-page-data-more", "Load more", "Show older rows")
                            .busy(data.loading)
                            .render(
                                cx,
                                cx.listener(move |this, _, _, cx| {
                                    this.load_page_rows(&panel_id, opened, true, cx)
                                }),
                            ),
                    ),
                )
            });

        let table = data.table();
        let mut summary = table
            .map(|t| access_words(&t.access).to_owned())
            .unwrap_or_default();
        if !public && table.is_some_and(|t| t.access != "owner") {
            summary.push_str(" (once the page is Anyone with link)");
        }
        if let Some(t) = table {
            summary.push_str(&format!(" · {} of {}", t.rows, t.max_rows));
        }
        let (export_panel, refresh_panel) = (panel_id.to_owned(), panel_id.to_owned());
        let title = title.to_owned();
        let footer = v_flex()
            .flex_none()
            .px(px(10.))
            .py(px(8.))
            .gap(px(4.))
            .border_t_1()
            .border_color(p.hairline)
            .child(
                h_flex()
                    .gap(px(6.))
                    .items_center()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(small)
                            .text_color(p.secondary)
                            .child(summary),
                    )
                    .when(data.loading, |d| {
                        d.child(Spinner::new().with_size(px(11.)).color(p.secondary))
                    })
                    .child(
                        PushButton::new(
                            "hl-page-data-export",
                            if data.exporting { "Exporting…" } else { "Export CSV" },
                            "Save every row as a CSV in Downloads",
                        )
                        .busy(data.exporting)
                        .render(
                            cx,
                            cx.listener(move |this, _, _, cx| {
                                this.export_page_table(&export_panel, opened, title.clone(), cx)
                            }),
                        ),
                    )
                    .child(
                        PushButton::new("hl-page-data-refresh", "Refresh", "Read the rows again")
                            .busy(data.loading)
                            .render(
                                cx,
                                cx.listener(move |this, _, _, cx| {
                                    this.load_page_tables(&refresh_panel, opened, true, cx)
                                }),
                            ),
                    ),
            )
            .children(data.error.clone().map(|e| {
                div()
                    .text_size(small)
                    .text_color(p.status_failed)
                    .child(e)
            }))
            .children(data.exported.clone().map(|path| {
                div()
                    .text_size(small)
                    .text_color(p.secondary)
                    .child(format!("Saved to {path}"))
            }));

        v_flex()
            .id("hl-page-data")
            .size_full()
            .child(tabs)
            .child(header)
            .child(list)
            .child(footer)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    // Not `super::*`: that brings in gpui's own `test` attribute.
    use super::{csv_field, iso_time, to_csv, PageData, Row, Table};
    use serde_json::json;

    #[test]
    fn csv_quotes_and_defuses_formulas() {
        assert_eq!(csv_field("plain"), "plain");
        assert_eq!(csv_field("a, b"), "\"a, b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
        assert_eq!(csv_field("+1"), "'+1");
        let rows = vec![Row { id: "a".into(), data: json!({ "name": "Ann", "coming": true }), created_at: 0. }];
        assert_eq!(
            to_csv(&["name".into(), "coming".into()], &rows),
            "name,coming,added\nAnn,Yes,1970-01-01T00:00:00Z\n"
        );
    }

    #[test]
    fn iso_time_is_utc() {
        assert_eq!(iso_time(1_796_112_868_169.), "2026-12-01T08:14:28Z");
        assert_eq!(iso_time(951_782_400_000.), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn columns_follow_fields_or_the_rows() {
        let mut data = PageData {
            tables: vec![Table { name: "t".into(), access: "owner".into(), max_rows: 5, rows: 1, fields: vec![] }],
            rows: vec![Row { id: "a".into(), data: json!({ "b": 1, "a": 2 }), created_at: 0. }],
            ..Default::default()
        };
        assert_eq!(data.columns().len(), 2);
        data.tables[0].fields = vec!["x".into()];
        assert_eq!(data.columns(), vec!["x".to_owned()]);
    }
}
