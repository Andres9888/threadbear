Feature: The quilt
  As someone who starts a lot of threads
  I want a felt square sewn on for each thing I manage
  So the big ones are worth stopping for, and I can show them off

  # The quilt experiment (docs/protocol/quilt.md): the desktop app only. The
  # mock's (TB_MOCK_QUILT, set for @quilt) has 11 of 16 squares, all looked at
  # but the 5,000 threads one, which hasn't been celebrated, and a second quilt
  # with none.

  Background:
    Given the app is connected to a runner with the demo threads

  @quilt @quilt.moment
  Scenario: 5,000 threads takes the window over and sews its square on, once
    When it's a good moment for the quilt
    Then the quilt is celebrating "5,000 threads"
    And the new square is sewn on
    And the activity bar has no Quilt button once the quilt's closed
    When it's a good moment for the quilt
    Then no quilt is open

  @quilt @quilt.moment
  Scenario: A click hurries the sewing along
    When it's a good moment for the quilt
    Then the quilt is celebrating "5,000 threads"
    When I click beside the quilt
    Then the new square is sewn on within a second

  @quilt @quilt.moment
  Scenario: It waits until I'm back
    When it's a good moment for the quilt but I'm away
    Then no quilt is open
    When it's a good moment for the quilt
    Then the quilt is celebrating "5,000 threads"

  @quilt @quilt.note
  Scenario: A small one is a note, and opening the quilt gives it the full party
    Given I've seen all of my quilt
    When it's a good moment for the quilt
    And I earn "threadbear.inbox"
    Then the quilt's note says "Swept the den"
    And the activity bar's "Quilt" button has the accent dot
    When I click the quilt's note
    Then the quilt is sewing on "threadbear.inbox"
    And the new square is sewn on
    When I press Escape on the quilt
    Then no quilt is open
    And the activity bar has no Quilt button

  @quilt @quilt.note
  Scenario: A small one earned before a big one's party still gets its note
    Given I earn "threadbear.inbox"
    When it's a good moment for the quilt
    Then the quilt is celebrating "5,000 threads"
    And the new square is sewn on, with 1 still to be shown
    When I press Escape on the quilt
    Then the quilt's note says "Swept the den"

  @quilt @quilt.moment
  Scenario: Every new square has its party, one after another
    Given I've seen all of my quilt
    And I earn "threadbear.council"
    And I earn "threadbear.inbox"
    When I click the activity bar's Quilt button
    Then the quilt is sewing on "threadbear.inbox"
    And the quilt is sewing on "threadbear.council"
    And the new square is sewn on

  @quilt @quilt.moment
  Scenario: Closing it before a square's sewn on leaves that one for next time
    Given I've seen all of my quilt
    And I earn "threadbear.inbox"
    And I earn "threadbear.asleep"
    When I click the activity bar's Quilt button
    Then the quilt is sewing on "threadbear.inbox"
    And the new square is sewn on, with 1 still to be shown
    When I press Escape on the quilt
    Then no quilt is open
    And the activity bar's "Quilt" button has the accent dot
    When I click the activity bar's Quilt button
    Then the quilt is sewing on "threadbear.asleep"

  @quilt @quilt.page
  Scenario: Open Anything finds it the rest of the time
    Given I've seen all of my quilt
    Then the activity bar has no Quilt button
    When I open the quilt from Open Anything
    Then my quilt shows 11 of 16

  @quilt @quilt.page
  Scenario: A tag says what a square's for, starting with the closest to done
    Given I've seen all of my quilt
    When I open the quilt from Open Anything
    Then the quilt's tag says "King of the woods"
    When I point at "threadbear.night" on my quilt
    Then the quilt's tag says "Night owl"
    When I turn to my second quilt
    Then the quilt's tag says "Put by for winter"

  @quilt @quilt.page
  Scenario: After a party the tag's on the new square
    Given I've seen all of my quilt
    And I earn "threadbear.inbox"
    When I click the activity bar's Quilt button
    Then the quilt is sewing on "threadbear.inbox"
    And the new square is sewn on
    When I go on to my quilt
    Then the quilt's tag says "Swept the den"

  @quilt @quilt.page
  Scenario: Turning to the second quilt, which starts empty
    Given I've seen all of my quilt
    When I open the quilt from Open Anything
    Then my quilt shows 11 of 16
    When I turn to my second quilt
    Then my quilt shows 0 of 16
    When I point at "threadbear.council" on my quilt
    Then the quilt's tag says "Ask the owls"

  @quilt @quilt.share
  Scenario: Sharing draws my quilt and copies its picture
    Given I've seen all of my quilt
    When I open the quilt from Open Anything
    And I share my quilt
    Then the share animation is playing
    When I copy the quilt's picture
    Then a picture is on the clipboard

  @quilt @quilt.share
  Scenario: Copying the video puts its file on the clipboard
    Given I've seen all of my quilt
    When I open the quilt from Open Anything
    And I share my quilt
    Then the share animation is playing
    When I copy the quilt's video
    Then the video is on the clipboard

  @quilt @quilt.share
  Scenario: Saving puts the animation in Downloads as a video
    Given I've seen all of my quilt
    When I open the quilt from Open Anything
    And I share my quilt
    Then the share animation is playing
    When I save the quilt's video
    Then the saved video is an MP4

  @quilt-off @quilt.page
  Scenario: With the experiment off there's no sign of it
    Then the activity bar has no Quilt button
    And Open Anything has no quilt
