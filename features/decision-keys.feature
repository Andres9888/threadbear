Feature: Answering a card with the keyboard
  With the message box empty, the open card takes plain keys: a digit picks
  an answer of the ask in front (0 is Something else), up and down move a
  highlight through its answers, Space picks the highlighted one, and Return
  sends as it always has. On a Done card the digits tick follow-ups. Open
  Decision Link (cmd-O) opens the ask's first link. Anything typed in the
  box keeps the keys for typing (Andres, 21 Dec 2026).

  @card.keys
  Scenario: A digit picks an answer and Return sends it
    When I open the thread "Morning brief"
    And the agent there finishes a long reply that asks for a decision
    And I press "2" with ""
    Then ask 1 on the card is answered "Keep testing"
    And the composer is empty
    When I press Return
    Then the transcript shows my message "Ship the depth cutout prototype? Keep testing"

  @card.keys
  Scenario: A digit past the last answer beeps and types nothing
    When I open the thread "Morning brief"
    And the agent there finishes a long reply that asks for a decision
    And I press "7" with ""
    Then the app beeps
    And the composer is empty

  @card.keys
  Scenario: Zero opens Something else
    When I open the thread "Morning brief"
    And the agent there finishes a long reply that asks for a decision
    And I press "0" with ""
    Then ask 1 on the card is answered 'something else: ""'

  @card.keys
  Scenario: Arrow keys move the highlight and Space picks
    When I open the thread "Morning brief"
    And the agent there finishes a long reply that asks for a decision
    And I press "down" with ""
    And I press "down" with ""
    Then answer 2 of ask 1 is highlighted on the card
    When I press "space" with ""
    Then ask 1 on the card is answered "Keep testing"
    When I press "escape" with ""
    Then nothing is highlighted on the card

  # The highlight stayed on the first page, so the digit changed that answer.
  @card.keys
  Scenario: After Space moves a paged card on, a digit answers the page it moved to
    When I open the thread "Ship the beta to TestFlight"
    And I press "down" with ""
    And I press "space" with ""
    And the card has had a moment to move on
    Then nothing is highlighted on the card
    When I press "0" with ""
    Then ask 2 on the card is answered 'something else: ""'

  @card.keys
  Scenario: Words in the box keep the keys for typing
    When I open the thread "Morning brief"
    And the agent there finishes a long reply that asks for a decision
    And I type "Try" in the composer
    And I press "2" with ""
    Then the composer says "Try2"
    And the box shows no picked answers

  @card.keys @card.done
  Scenario: A digit ticks a Done card's follow-up
    When I open the thread "Tidy the imports in the uploader"
    And I press "1" with ""
    Then the follow-up "Turn on the lint rule that sorts imports" is ticked
    When I press Return
    Then the transcript shows my message "Turn on the lint rule that sorts imports"

  @card.keys
  Scenario: Open Decision Link has cmd-O in the Go menu
    Then the "Go" menu has "Open Decision Link" on "⌘O"
