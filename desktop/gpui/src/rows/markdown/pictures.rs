// Pictures with a paragraph to themselves in a reply: one picture, or
// several on back-to-back lines (Markdown makes those one paragraph). Each
// is drawn full width, one under the other. The kit still handles pictures
// among words and pictures wrapped in a link, at the height of a line.
// Another Mac's are asked of its runner, a tile holding each one's place.
use crate::remote_pictures::{self, ReplyPictures};
use crate::style::{self, px};
use gpui_kit::base::text::{MarkdownNode, MarkdownParseContext, MarkdownPlugin};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use markdown::mdast::Node;
use threadbear_core::reducer::ImageRef;

pub(crate) struct Pictures {
    /// How to ask for another Mac's; None when the files are this Mac's.
    pub(crate) theirs: Option<ReplyPictures>,
}

#[derive(Clone)]
struct Picture {
    /// The file here, or what asks for another Mac's (`ReplyPictures::path`).
    path: String,
    offset: usize,
}

/// The pictures of one paragraph, in order.
#[derive(Clone)]
struct Group(Vec<Picture>);

impl MarkdownPlugin for Pictures {
    fn is_block(&self) -> bool {
        true
    }

    fn name(&self) -> &str {
        "reply-picture"
    }

    fn parse(&self, node: &Node, cx: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::Paragraph(paragraph) = node else {
            return None;
        };
        let mut pictures = Vec::new();
        let mut alts = Vec::new();
        for child in &paragraph.children {
            match child {
                Node::Image(image) => {
                    let path = match &self.theirs {
                        Some(theirs) => theirs.path(&image.url)?,
                        None => super::picture_path(&image.url)
                            .filter(|path| super::is_picture_file(path))?
                            .to_string_lossy()
                            .into_owned(),
                    };
                    pictures.push(Picture {
                        path,
                        offset: cx.offset() + child.position()?.start.offset,
                    });
                    alts.push(image.alt.clone());
                }
                // The line break or space between two pictures.
                Node::Break(_) => {}
                Node::Text(text) if text.value.trim().is_empty() => {}
                _ => return None,
            }
        }
        if pictures.is_empty() {
            return None;
        }
        let source = cx.node_source(node)?.to_owned();
        Some(
            MarkdownNode::new(self.name(), Group(pictures))
                .text(source.clone())
                .markdown(source)
                .accessibility_label(alts.join(", ")),
        )
    }

    fn render(&self, node: &MarkdownNode, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Some(Group(pictures)) = node.data::<Group>() else {
            return div();
        };
        div().children(pictures.iter().filter_map(|picture| match &self.theirs {
            Some(theirs) => Some(from_other_mac(picture, theirs, cx)),
            None => from_here(picture, window, cx),
        }))
    }
}

/// Another Mac's picture, or till it's here a tile saying where it has got.
/// One that couldn't be got says why on hover, and a click asks again.
fn from_other_mac(picture: &Picture, theirs: &ReplyPictures, cx: &mut App) -> Div {
    let got = theirs.picture(&picture.path, cx);
    let words = remote_pictures::words(&got, &theirs.runner_name).unwrap_or_default();
    let why = match got {
        remote_pictures::Picture::Ready(image) => {
            return framed(picture, image, Some(&theirs.runner), cx)
        }
        remote_pictures::Picture::Failed(why) => Some(why),
        remote_pictures::Picture::Loading | remote_pictures::Picture::Truncated => None,
    };
    let tile = div()
        .id(("reply-picture", picture.offset))
        .w_full()
        .h(px(96.))
        .px(px(12.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(8.))
        .bg(style::code_background(cx))
        .border_1()
        .border_color(style::card_border(cx))
        .text_size(px(style::size::SMALL))
        .text_color(style::faint_text(cx))
        .child(div().min_w_0().truncate().child(words));
    let row = div().py(px(4.));
    let Some(why) = why else {
        return row.child(tile);
    };
    let (runner, path) = (theirs.runner.clone(), picture.path.clone());
    row.child(
        crate::highlights::tipped(tile.cursor_pointer(), format!("{why} Click to try again."))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(move |_, _, cx| {
                cx.stop_propagation();
                remote_pictures::retry(&runner, &path, cx);
                cx.refresh_windows();
            }),
    )
}

/// A picture on this Mac.
fn from_here(picture: &Picture, window: &mut Window, cx: &mut App) -> Option<Div> {
    // Use the same budgeted decode as other reply pictures. Let the
    // frame set the height from the available width: the image element
    // alone reserves its full height even when its parent is narrower.
    let ImageSource::Custom(load) = super::file_picture(&picture.path) else {
        return None;
    };
    let Some(Ok(image)) = load(window, cx) else {
        return None;
    };
    Some(framed(picture, image, None, cx))
}

/// A picture at its natural width (or the reply's, if narrower), framed,
/// opening in the viewer on click. `runner` is the other Mac it's from.
fn framed(
    picture: &Picture,
    image: std::sync::Arc<RenderImage>,
    runner: Option<&str>,
    cx: &mut App,
) -> Div {
    let size = image.size(0);
    let width = size.width.0 as f32;
    let height = size.height.0 as f32;
    let path = picture.path.clone();
    let name = threadbear_core::highlights::last_component(&path).to_owned();
    // The right-click menu's Copy reads the file, so only for one here.
    let pressed = runner.is_none().then(|| path.clone());
    let runner = runner.map(str::to_owned);
    let place = crate::viewer::Place::default();
    let places = crate::viewer::Places::of(vec![place.clone()], Some(cx.theme().background));
    let accent = style::accent(cx);
    // An overlay keeps the picture at its natural width and doesn't
    // reflow the rest of the reply when the stroke gets thicker.
    let frame = crate::highlights::tipped(
        div()
            .id(("reply-picture", picture.offset))
            .absolute()
            .inset_0()
            .rounded(px(8.))
            .border_1()
            .border_color(style::faint_text(cx))
            .hover(move |s| s.border_2().border_color(accent))
            .cursor_pointer()
            // A selection in the surrounding text would take focus from the viewer.
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_down(MouseButton::Right, move |event, _, _| {
                if let Some(path) = pressed.clone() {
                    gpui_kit::base::text::note_pressed_image(path.into(), event.position)
                }
            }),
        format!("Enlarge {name}"),
    )
    .on_click(move |_, window, cx| {
        cx.stop_propagation();
        let picture = ImageRef::new(&path, "");
        let (places, runner) = (places.clone(), runner.clone());
        window.defer(cx, move |window, cx| {
            let runner = runner.as_deref();
            crate::viewer::open_from_tile(&[picture], 0, &places, runner, window, cx)
        });
    });
    div().py(px(4.)).child(
        div()
            .relative()
            .w_full()
            .max_w(gpui_kit::px(width))
            .aspect_ratio(width / height)
            .child(
                img(ImageSource::Render(image))
                    .id(("reply-picture-img", picture.offset))
                    .absolute()
                    .inset_0()
                    .size_full()
                    .rounded(px(8.))
                    .object_fit(ObjectFit::Contain),
            )
            .child(place.tracker())
            .child(frame),
    )
}
