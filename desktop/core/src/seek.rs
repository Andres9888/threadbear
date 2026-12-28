// Opening a thread at an event search found (gpui's `ThreadPane::open_at`):
// what to do next while the older pages come in. The website's is
// web/src/open-at.ts.

/// Pages read for an event before it stops, for the user to say go on.
pub const PAGES: u32 = 10;

/// An event being gone to, and the pages read for it so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seek {
    pub seq: i64,
    pages: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// Read the next older page.
    Page,
    /// The rows reach back to it: show it.
    Show,
    /// It's further back than it reads for by itself.
    Stop,
}

/// Why it stopped short of the event. Asked to go to it again, it carries on
/// from the pages it has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stopped {
    /// Further back than it reads for by itself.
    Further,
    /// The older pages wouldn't come.
    Failed,
    /// An edit took it back, or it isn't in the thread any more.
    Gone,
}

impl Stopped {
    pub fn name(self) -> &'static str {
        match self {
            Stopped::Further => "further",
            Stopped::Failed => "failed",
            Stopped::Gone => "gone",
        }
    }

    /// What the thread says over its transcript.
    pub fn line(self) -> &'static str {
        match self {
            Stopped::Further => "The message is further back",
            Stopped::Failed => "Couldn't load the older messages",
            Stopped::Gone => "That message isn't here any more",
        }
    }

    /// The button that goes on from there, if anything can.
    pub fn go_on(self) -> Option<&'static str> {
        match self {
            Stopped::Further => Some("Keep looking"),
            Stopped::Failed => Some("Try again"),
            Stopped::Gone => None,
        }
    }
}

impl Seek {
    pub fn new(seq: i64) -> Seek {
        Seek { seq, pages: 0 }
    }

    /// A page came, with or without rows in it.
    pub fn page_read(&mut self) {
        self.pages += 1;
    }

    /// `first_seq`: where the rows held start. `has_more`: there are older ones.
    pub fn next(&self, first_seq: i64, has_more: bool) -> Next {
        if self.seq >= first_seq || !has_more {
            Next::Show
        } else if self.pages < PAGES {
            Next::Page
        } else {
            Next::Stop
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_reads_back_to_the_event_and_stops_after_ten_pages() {
        let mut near = Seek::new(700);
        assert_eq!(near.next(1000, true), Next::Page);
        near.page_read();
        assert_eq!(near.next(500, true), Next::Show);
        // Nothing older: the nearest there is.
        assert_eq!(Seek::new(3).next(8, false), Next::Show);

        let mut far = Seek::new(3);
        let mut first = 9000;
        while far.next(first, true) == Next::Page {
            far.page_read();
            first -= 500;
        }
        assert_eq!((far.next(first, true), first), (Next::Stop, 4000));
        // Asked again, ten more.
        assert_eq!(Seek::new(3).next(first, true), Next::Page);
    }
}
