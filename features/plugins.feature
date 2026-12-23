Feature: Plugins
  As someone whose repos come with their own buttons and panels
  I want to see what a plugin adds and what it can reach before I turn it on
  So a new one never does more than I agreed to

  # The Plugins page (docs/protocol/plugins.md, the `plugins` experiment): the
  # GPUI app only. The mock's plugins (TB_MOCK_PLUGINS, seeded with @plugins):
  # Walkies suggests Walkies stats and Storybook, and Threadbear Release tools
  # (Full access). Added already: Rust checks, whose 1.4.0 wants to reach more;
  # Worktrees, which updated itself to 2.0.2; Tandem (Full access); and Dev
  # server, a folder that has never been turned on.

  Background:
    Given the app is connected to a runner with the demo threads

  @plugins.page @plugins
  Scenario: The page lists what your repos suggest and what you've added
    When I open the Plugins page
    Then the sidebar shows the "plugins" view
    And the Plugins page is on "Installed"
    And the Plugins list reads "Needs you: Rust checks | On: Worktrees, Tandem | Off: Dev server"
    And the plugin "Rust checks" is listed as "1.3.0 → 1.4.0" and "Wants to reach something new"
    And the plugin "Tandem" is listed as "3.1.0 · Full access" and "Up to date"
    And the plugin "Dev server" is listed as "0.1.0" and "Not turned on yet"
    And 3 plugins are counted as suggested
    When I click the Plugins tab "Suggested"
    Then the Plugins list reads "Walkies suggests: Walkies stats, Storybook | Threadbear suggests: Release tools"
    And no plugin in the list has a dot

  @plugins.detail @plugins
  Scenario: A suggested plugin says what it can reach, and is turned on for its repo in one press
    When I open the Plugins page
    And I click the Plugins tab "Suggested"
    And I pick the plugin "Walkies stats"
    Then the plugin's page is titled "Turn on Walkies stats?"
    And the plugin's page says "in the Walkies repo at tools/walkies-stats"
    And the plugin's page lists under "It adds":
      | A side panel, Walkies stats                                         |
      | A button, Website                                                   |
      | Something this Threadbear doesn't know, Walk map                    |
    And the plugin's page lists under "It can":
      | Run, by itself, npx convex run --prod stats:overview     |
      | See the thread's title                                   |
      | Open, when you press Website, https://walkies.example/   |
    And the plugin's page has "It can't"
    And the plugin's page says it keeps itself up to date
    When I press "Turn on" on the plugin's page
    Then the Plugins page is on "Installed"
    And the plugin's page is titled "Walkies stats"
    And the plugin is on for "/Users/alex/dev/walkies"
    And the plugin's switch is on
    And the Plugins list reads "Needs you: Rust checks | On: Worktrees, Tandem, Walkies stats | Off: Dev server"
    And 2 plugins are counted as suggested

  @plugins.updates @plugins
  Scenario: One that wants to reach more waits for you, and Allow and update clears its dot
    Then the activity bar's "Plugins" button has the accent dot
    When I open the Plugins page
    Then the plugin's page is titled "Rust checks wants to reach more"
    And the plugin's page says "You still have 1.3.0, and it works."
    And the plugin's page lists under "New":
      | + Show links to github.com            |
      | + Run, by itself, cargo audit --json  |
    And the plugin's page lists under "Same as before":
      | Run, by itself, cargo clippy --message-format=json |
    When I press "Stay on 1.3.0" on the plugin's page
    Then no plugin is picked
    And the activity bar's "Plugins" button has the accent dot
    When I pick the plugin "Rust checks"
    And I press "Allow and update" on the plugin's page
    Then the plugin's page is titled "Rust checks"
    And the plugin's versions read "1.4.0, you allowed it | 1.3.0, you turned it on"
    And the activity bar's "Plugins" button has no accent dot
    And the Plugins list reads "On: Rust checks, Worktrees, Tandem | Off: Dev server"

  @plugins.updates @plugins
  Scenario: Going back to the version before, and using the new one again
    When I open the Plugins page
    And I pick the plugin "Worktrees"
    Then the plugin's versions read "2.0.2, went in by itself | 2.0.1, you turned it on"
    When I press "Go back" beside version "2.0.1"
    Then the plugin's versions start with "2.0.1, you went back to it"
    And the plugin's page says "You went back from 2.0.2"
    When I press "Use again" beside version "2.0.2"
    Then the plugin's versions start with "2.0.2, you went back to it"
    And the plugin's page doesn't say "You went back from"

  @plugins.detail @plugins
  Scenario: A plugin that works in a project's folder can't be turned on without a project
    When I open the Plugins page
    And I pick the plugin "Dev server"
    Then the plugin's page is titled "Turn on Dev server?"
    And "Turn on" on the plugin's page is held back by "Pick at least one project first"
    When I press "Turn on" on the plugin's page
    Then the plugin's page is titled "Turn on Dev server?"
    When I give the plugin the project "/Users/alex/dev/walkies"
    Then "Turn on" on the plugin's page can be pressed
    When I give the plugin the project "/Users/alex/code/threadbear"
    And I press "Turn on" on the plugin's page
    Then the plugin's page is titled "Dev server"
    And the plugin is on for "/Users/alex/dev/walkies, /Users/alex/code/threadbear"
    And the plugin's switch is on
    When I take the plugin off "walkies"
    Then the plugin is on for "/Users/alex/code/threadbear"

  @plugins.detail @plugins
  Scenario: A project can be picked from the ones you work in
    When I open the Plugins page
    And I pick the plugin "Dev server"
    And I press "Add a project" on the plugin's page
    And I choose "/Users/alex/code/threadbear" in the menu
    Then "Turn on" on the plugin's page can be pressed

  @plugins.detail @plugins
  Scenario: A Full access suggestion is only added, and trusted on its own page
    When I open the Plugins page
    And I click the Plugins tab "Suggested"
    And I pick the plugin "Release tools"
    Then the plugin's page is titled "Add Release tools?"
    And the plugin's page warns of Full access
    And the plugin's page lists under "Skills it gives your agents":
      | Cut a release |
    And the plugin's page has no "It can't"
    And the plugin's page doesn't say it keeps itself up to date
    When I press "Add" on the plugin's page
    Then the Plugins page is on "Installed"
    And the plugin's page is titled "Turn on Release tools?"
    And the Plugins list reads "Needs you: Rust checks | On: Worktrees, Tandem | Off: Dev server, Release tools"
    And the plugin's page warns of Full access
    When I press "Trust" on the plugin's page
    Then the plugin's page is titled "Release tools"
    And the plugin's switch is on

  @plugins.updates @plugins
  Scenario: One trusted for its skills before wants your OK for what it adds
    When the plugin "tandem" was trusted before its buttons were seen
    And I open the Plugins page
    And I pick the plugin "Tandem"
    Then the Plugins list reads "Needs you: Rust checks, Tandem | On: Worktrees | Off: Dev server"
    And the plugin's page is titled "Tandem wants to add to your threads"
    And the plugin's page says "Its buttons and panels aren't on yet. Everything else in it works as before."
    When I press "Trust" on the plugin's page
    Then the plugin's page is titled "Tandem"
    And the Plugins list reads "Needs you: Rust checks | On: Worktrees, Tandem | Off: Dev server"

  @plugins.detail @plugins
  Scenario: One that changed since you read it is refused in the runner's words
    When I open the Plugins page
    And I click the Plugins tab "Suggested"
    And I pick the plugin "Storybook"
    And the plugin "Storybook"'s files change
    And I press "Turn on" on the plugin's page
    Then the Plugins page says no with "The plugin changed since it was shown. Look at it again."
    And the plugin's page is titled "Turn on Storybook?"
    When I press "Turn on" on the plugin's page
    Then the plugin's page is titled "Storybook"

  @plugins.detail @plugins
  Scenario: Switching one off, and removing it after being asked
    When I open the Plugins page
    And I pick the plugin "Worktrees"
    And I switch the plugin off
    Then the Plugins list reads "Needs you: Rust checks | On: Tandem | Off: Worktrees, Dev server"
    When I press "Remove" on the plugin's page
    And I press "Remove" in the dialog
    Then the Plugins list reads "Needs you: Rust checks | On: Tandem | Off: Dev server"
    And no plugin is picked

  @plugins.page @plugins
  Scenario: Adding a folder shows it before anything runs
    When I open the Plugins page
    And I add the plugin folder "/Users/alex/plugins/not-one"
    Then the plugin's page is titled "Turn on not-one?"
    When I add the plugin folder "/Users/alex/photos"
    Then the Plugins page says no with "No plugin.json in that folder."

  @plugins.page @plugins-off
  Scenario: With no Plugins page on the runner there's no button and no page
    When I ask for the Plugins page
    Then the sidebar shows the "inbox" view
    And the activity bar has no "Plugins" button
