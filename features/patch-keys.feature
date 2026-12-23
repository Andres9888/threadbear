Feature: Pressing the patch buttons from the keyboard
  On the Mac the buttons over the message box are Control-1 to Control-9
  from the left, with those from ~/.threadbear/patches first, and each
  shows its number. One whose patch says confirm waits for
  Return, so a slip can't start it (Andres, 22 Dec 2026).

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: Each button shows its number, my own buttons first
    When I open the thread "Compare SQLite and plain files for the runner"
    Then the buttons show their numbers: "1 Bro | 2 Clean up | 3 Explain the site"

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: A button that waits for Return shows no number until it stops
    When I open the thread "Compare SQLite and plain files for the runner"
    And I press "2" with "control"
    Then the button "Clean up" waits for Return
    And the buttons show their numbers: "1 Bro | 3 Explain the site"
    When I press "escape" with ""
    Then the buttons show their numbers: "1 Bro | 2 Clean up | 3 Explain the site"

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: Holding ⌘ shows each button's key, my own buttons first
    When I open the thread "Compare SQLite and plain files for the runner"
    And I hold ⌘
    Then the keys show beside the buttons: "Bro ⌃1 | Clean up ⌃2 | Explain the site ⌃3"

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: Control and a number sends that button's message, and leaves my draft
    When I open the thread "Compare SQLite and plain files for the runner"
    And I type "Half a thought" in the composer
    And I press "1" with "control"
    Then the transcript shows my message "Say that again in plain words."
    And the composer says "Half a thought"

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: A button that asks first runs on Return, not on its key again
    When I open the thread "Compare SQLite and plain files for the runner"
    And I press "2" with "control"
    Then the button "Clean up" waits for Return
    When I press "2" with "control"
    Then the button "Clean up" waits for Return
    And the transcript doesn't show my message "Close what this thread no longer needs."
    When I press Return
    Then the transcript shows my message "Close what this thread no longer needs."
    And no button waits for Return

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: Any other key is a never mind, and still types
    When I open the thread "Compare SQLite and plain files for the runner"
    And I press "2" with "control"
    Then the button "Clean up" waits for Return
    When I press "h" with ""
    Then no button waits for Return
    And the composer says "h"
    And the transcript doesn't show my message "Close what this thread no longer needs."

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: Opening another thread leaves Return to that thread
    When I open the thread "Compare SQLite and plain files for the runner"
    And I press "2" with "control"
    Then the button "Clean up" waits for Return
    When I open the thread "Tidy the imports in the uploader"
    And I press "escape" with ""
    And I open the thread "Compare SQLite and plain files for the runner"
    Then no button waits for Return
    And the transcript doesn't show my message "Close what this thread no longer needs."

  @composer.patchkeys @linux-pending @windows-pending
  Scenario: A number past the last button beeps
    When I open the thread "Compare SQLite and plain files for the runner"
    And I press "9" with "control"
    Then the app beeps
    And the composer is empty
