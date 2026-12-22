Feature: Putting starred threads in your own order
  As someone who keeps a few threads at the top
  I want to drag them into the order I work in
  So the one I want next is where I left it

  Background:
    Given the app is connected to a runner with the demo threads
    When I star the row "Morning brief"
    And I star the row "Rebuild the three landing pages"
    Then the "Starred" section is in the order "Morning brief, Rebuild the three landing pages"

  @sidebar.starredorder
  Scenario: A starred thread dragged above another stays there
    When I drag the row "Rebuild the three landing pages" to just above "Morning brief"
    Then the "Starred" section is in the order "Rebuild the three landing pages, Morning brief"
    When the app is quit and opened again
    Then the "Starred" section is in the order "Rebuild the three landing pages, Morning brief"

  @sidebar.starredorder
  Scenario: A thread dragged up from the Inbox is starred where it's dropped
    When I drag the row "Make uploads resume after a crash" to just below "Morning brief"
    Then the "Starred" section is in the order "Morning brief, Make uploads resume after a crash, Rebuild the three landing pages"

  @sidebar.starredorder
  Scenario: Escape leaves the order as it was
    When I drag the row "Rebuild the three landing pages" to just above "Morning brief" and press Escape
    Then the "Starred" section is in the order "Morning brief, Rebuild the three landing pages"

  @sidebar.starredorder
  Scenario: Resting on a row before dragging it still drags the row
    When I hold the row "Rebuild the three landing pages" a moment, then drag it to just above "Morning brief"
    Then the "Starred" section is in the order "Rebuild the three landing pages, Morning brief"
