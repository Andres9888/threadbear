Feature: Searching inside threads from the sidebar
  As someone with hundreds of threads
  I want the thread search to find what was said in them, not only their names
  So I can go straight to the message I remember

  # Experiment archiveSearch (runner/src/experiments/archiveSearch.md;
  # docs/protocol/threads.md, "Searching what was said"). With @said the mock
  # looks in its own demo threads.

  Background:
    Given the app is connected to a runner with the demo threads

  @sidebar.search.inside @said
  Scenario: Threads with the words said in them come under those with the name
    When I search the threads for "build"
    Then the sidebar lists "Why is the build slow on CI?"
    And "Make uploads resume after a crash" is inside threads, said by "Tool"
    And "Why is the build slow on CI?" isn't inside threads
    And its line marks "build"

  @sidebar.search.inside @said
  Scenario: Clicking one opens the thread at the message, its words marked
    When I search the threads for "chunks"
    And I click "Make uploads resume after a crash" inside threads
    Then the thread is open at a message with "chunks" marked in it
    And Go to latest takes me to the end of the thread

  @sidebar.search.inside @said
  Scenario: The down arrow goes from the search into what it found
    When I type "chunks" in the thread search
    And "Make uploads resume after a crash" is inside threads, said by "Agent"
    And I press the down arrow
    Then the thread is open at a message with "chunks" marked in it
    And the Threads panel has the keyboard

  @sidebar.search.inside @said
  Scenario: Return in the search opens the first thread it found
    When I type "chunks" in the thread search
    And "Make uploads resume after a crash" is inside threads, said by "Agent"
    And I press Return in the thread search
    Then the thread is open at a message with "chunks" marked in it

  @sidebar.search.inside @said @slow-said
  Scenario: A row says messages are being searched until they have been
    When I search the threads for "chunks"
    Then the search says it's searching messages
    And "Make uploads resume after a crash" is inside threads, said by "Agent"

  @sidebar.search.inside @said
  Scenario: A search that ran out of time says there may be more
    When I search the threads for "partial chunks"
    Then "Make uploads resume after a crash" is inside threads, said by "Agent"
    And the search says there may be more

  @sidebar.search.inside @said
  Scenario: A search that fails is tried once more
    When I search the threads for "stumble chunks"
    Then "Make uploads resume after a crash" is inside threads, said by "Agent"

  @sidebar.search.inside @said @archive
  Scenario: A thread listed inside threads isn't in the archive's rows too
    When I search the threads for "resume chunk"
    Then "Make uploads resume after a crash" is inside threads, said by "Agent"
    And the archive doesn't list "Make uploads resume after a crash"

  @sidebar.search.inside
  Scenario: With thread search off there's nothing inside threads, and nothing is asked
    When I search the threads for "chunks"
    Then nothing inside threads is shown or asked for

  @sidebar.search.inside @said @long-thread @slow-pages
  Scenario: A page over the thread drops the message it was on its way to
    When I search the threads for "thing3"
    And I click "A very long thread" inside threads
    Then the thread says it's finding the message
    When I open the Projects page
    And the older pages have had time to come in
    And I open the thread "A very long thread"
    Then the view stays at the thread's newest rows, with nothing marked

  @sidebar.search.inside @said
  Scenario: A message that isn't in the thread any more is said to be gone
    When I open "Make uploads resume after a crash" at a message that's gone
    Then the thread says the message isn't there any more

  @sidebar.search.inside @said
  Scenario: A search that can't be made says so
    When I search the threads for "broken chunks"
    Then the search says the messages couldn't be searched

  @sidebar.search.inside @said-off
  Scenario: Switching thread search on in Settings looks for the words there
    Given the runner takes 1500 ms to save a setting
    When I search the threads for "chunks"
    And I open Settings on "advanced"
    And I press "Try Thread search" in Settings
    Then "Make uploads resume after a crash" is inside threads, said by "Agent"

  @sidebar.search.inside @said
  Scenario: The down arrow goes to the message in the thread that's open already
    When I open the thread "Make uploads resume after a crash"
    And I type "atomically" in the thread search
    And "Make uploads resume after a crash" is inside threads, said by "Agent"
    And I press the down arrow
    Then the thread is open at a message with "atomically" marked in it

  @sidebar.search.inside @said
  Scenario: The words half way down a very long reply are brought into view
    When I search the threads for "hinges"
    And I click "Count the stock" inside threads
    Then the thread is open at a message with "hinges" marked in it
    And the view is part of the way down the message

  @sidebar.search.inside @said
  Scenario: The words stay marked when a row above the message opens
    When I search the threads for "walnut"
    And I click "Count the stock" inside threads
    Then the thread is open at a message with "walnut" marked in it
    When I open the work above the message
    Then "walnut" is still marked in it

  @sidebar.search.inside @said @slow-said @archive
  Scenario: Return waits for the messages rather than opening an archive session
    When I type "resume chunk" in the thread search
    And the archive has answered, with the messages still being searched
    And I press Return in the thread search
    Then nothing opens

  @sidebar.search.inside @said @long-thread @slow-pages
  Scenario: A thread deleted on the way to the message says it's gone
    When I search the threads for "thing3"
    And I click "A very long thread" inside threads
    Then the thread says it's finding the message
    When the open thread is deleted elsewhere
    Then the thread says the message isn't there any more

  @sidebar.search.inside @said @slow-pages
  Scenario: The thread's read failing on the way to a message doesn't stop it
    When I open the thread "Make uploads resume after a crash"
    And reading the open thread fails once, after the runner restarts
    And I go to "chunk" in it while it's being read
    Then the thread is open at a message with "chunk" marked in it

  @sidebar.search.inside @said
  Scenario: Scrolling away before a long reply is ready leaves the view there
    When I search the threads for "hinges"
    And I click "Count the stock" inside threads and scroll to the top straight away
    Then the view is still at the top once the reply is ready

  @sidebar.search.inside @said
  Scenario: What comes after a message found at the end is followed
    When I open "Morning brief" at the end of what was said
    And its agent goes on for a while
    Then the view follows it to the end

  @sidebar.search.inside @long-thread
  Scenario: Reading the thread again lets go of a message it hasn't any more
    When the thread "A very long thread" is opened at the result of call "c100"
    Then the work around call "c100" is open and it's marked and on screen
    And Go to latest takes me to the end of the thread
    When the runner restarts
    Then the app is connected again
    And the thread is at its newest rows, with nothing marked

  @sidebar.search.inside @long-thread
  Scenario: A message found in folded work is still there after the runner restarts
    When the thread "A very long thread" is opened at the result of call "c230"
    Then the work around call "c230" is open and it's marked and on screen
    When the runner restarts
    Then the app is connected again
    And nothing older has been read
    And the work around call "c230" is open and it's marked and on screen

  # Before the long reply's text is ready the whole thread fits in the view.
  @sidebar.search.inside @said
  Scenario: A page over a message still being put in place leaves the view alone after
    When I search the threads for "hinges"
    And I click "Count the stock" inside threads and open the Projects page as soon as it's there
    And the older pages have had time to come in
    And I come back from the page to the thread
    Then the view is still at the top once the reply is ready

  # The newest page starts at call c178's result, so the page before it takes
  # that row away: the list is built again, not only added to.
  @sidebar.search.inside @long-thread
  Scenario: An older page coming in doesn't stop a message being put in place
    When the thread "A very long thread" is opened at the result of call "c182"
    Then the work around call "c182" is open and it's marked and on screen
    And the message is part way down, with what came before it over it
