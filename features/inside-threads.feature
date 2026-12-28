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
