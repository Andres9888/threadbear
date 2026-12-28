Feature: Starting a thread on Cloud
  As someone who wants a thread to go on with my Mac off
  I want picking Cloud to take me through setting it up the first time
  So I never have to go and find how, and can carry on while it's made

  # The mock's Cloud isn't set up at first, and nothing moves on until a step
  # says so (MOCK_CLOUD in its server.mjs).
  Background:
    Given the app is connected to a runner with the demo threads

  @cloud.runs-on @cloud.setup @cloud-start
  Scenario: Set up… opens Cloud's setup, and closing it leaves things as they were
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    And Cloud's setup is closed
    When I pick "Cloud" in Runs on
    Then Cloud's setup is at "What it is" saying "What's a cloud runner?" with "Choose where it runs"
    When I go on to Connect Fly in Cloud's setup
    Then Cloud's setup is at "Connect Fly" saying "Connect your Fly account" with "Back, Connect Fly"
    And Cloud's setup lists "Machine: Small, about 2¢ an hour while it's awake, and US$1.50 a month for its disk."
    When I close Cloud's setup
    Then Cloud's setup is closed
    And Runs on lists "[x] This Mac *"
    And Runs on lists "[ ] Cloud - Set up…"

  @cloud.setup @cloud-start
  Scenario: From Set up… to a thread on Cloud
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And I go on to Connect Fly in Cloud's setup
    And the runner holds Cloud's answers
    And I press "Connect Fly" in Cloud's setup
    Then Cloud's setup is busy with "Connect Fly"
    When the runner lets Cloud's answers through
    Then the browser is sent to "https://fly.io/app/auth/cli/mock"
    And Cloud's setup is at "Connect Fly" saying "Approve Threadbear in your browser" with "Back, Open the page again"
    When Fly says who can pay
    Then Cloud's setup is at "Who pays" saying "Who pays for Cloud?" with "Back, Use Personal"
    And Cloud's setup offers "[x] Personal (sam-lee) - Card on file, [-] Acme (acme) - No card yet, [ ] Personal (sam-old) - Card on file"
    When I choose "Personal (sam-old)" in Cloud's setup
    And I press "Use Personal" in Cloud's setup
    Then Cloud's setup is at "Claude logins" saying "Let Cloud use this Mac's Claude logins?" with "Back, Create without them, Allow and create Cloud"
    And Cloud's setup mentions "sam@example.com and sam@work.example"
    When I press "Allow and create Cloud" in Cloud's setup
    Then Cloud's setup is at "Create" saying "Creating Cloud" with "Cancel and delete it"
    And Cloud's setup lists "[~] Making its machine and disk on Fly"
    And the runner was asked to make Cloud for "org_old" with this Mac's logins
    And Runs on lists "[x] Cloud - Setting up…"
    When Cloud is "booting"
    Then Cloud's setup lists "[~] Installing Claude Code, Codex and GitHub's tools"
    When Cloud is "ready"
    Then Cloud's setup is at "Ready" saying "Cloud is ready" with "Start a thread on Cloud"
    When I press "Start a thread on Cloud" in Cloud's setup
    Then Cloud's setup is closed
    And Runs on lists "[x] Cloud"
    And the note under the box says "Starts in misc on Cloud."
    And I'm still on the new-thread page

  @cloud.setup @cloud-start
  Scenario: I pick how big its machine is, and it opens again where I left it
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And I press "Choose where it runs" in Cloud's setup
    Then Cloud's setup is at "Where it runs" saying "Where should it run?" with "Back, Continue with Fly"
    When I pick the size "Medium" in Cloud's setup
    And I close Cloud's setup
    And I pick "Cloud" in Runs on
    Then Cloud's setup is at "Where it runs" saying "Where should it run?" with "Back, Continue with Fly"
    When I press "Continue with Fly" in Cloud's setup
    Then Cloud's setup lists "Machine: Medium, about 5¢ an hour while it's awake, and US$1.50 a month for its disk."
    When Fly says who can pay
    And I press "Use Personal" in Cloud's setup
    And I press "Allow and create Cloud" in Cloud's setup
    Then Cloud's setup is at "Create" saying "Creating Cloud" with "Cancel and delete it"
    And the runner was asked to make a "medium" Cloud

  @cloud.setup @cloud-start
  Scenario: With a backend that only makes small ones there's no size to pick
    Given the backend can't take a size for Cloud
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And I press "Choose where it runs" in Cloud's setup
    Then Cloud's setup has no sizes to pick

  @cloud.setup @cloud-start
  Scenario: Another provider can be asked for, or added by an agent
    When I start a new thread
    And I type "Fix the flaky move test" in the composer
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And I press "Choose where it runs" in Cloud's setup
    And I press "Request a provider" in Cloud's setup
    Then Cloud's setup is at "Where it runs" saying "Request a provider" with "Back, Open on GitHub"
    When I name the provider "Hetzner & co" in Cloud's setup
    Then Cloud's setup would send "Let Cloud run on Hetzner & co"
    When I press "Open on GitHub" in Cloud's setup
    Then the browser is sent to "https://github.com/mikecann/threadbear/issues/new?title=Let%20Cloud%20run%20on%20Hetzner%20%26%20co&body=I%27d%20like%20to%20run%20Threadbear%27s%20cloud%20runner%20on%20Hetzner%20%26%20co%20instead%20of%20Fly."
    When I press "Back" in Cloud's setup
    And I press "Have an agent add one" in Cloud's setup
    Then Cloud's setup would send "Add Hetzner & co as a place Cloud can run"
    When I press "Open the thread" in Cloud's setup
    Then Cloud's setup is closed
    And I'm still on the new-thread page
    And the composer has both "Fix the flaky move test" and "Add Hetzner & co as a place Cloud can run"
    And Runs on lists "[x] This Mac *"

  @cloud.setup @cloud-start
  Scenario: I can close it while Cloud's made, send, and look in on it again
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And Fly says who can pay
    And I press "Use Personal" in Cloud's setup
    And I press "Allow and create Cloud" in Cloud's setup
    Then Cloud's setup is at "Create" saying "Creating Cloud" with "Cancel and delete it"
    When I close Cloud's setup
    Then the note under the box says "Creating Cloud. Your message goes when it's ready."
    And the note under the box links to "Show setup"
    When I open Cloud's setup from the note under the box
    Then Cloud's setup is at "Create" saying "Creating Cloud" with "Cancel and delete it"
    When I close Cloud's setup
    And I send "Fix the flaky move test" from the new-thread box
    Then the thread is waiting with "Fix the flaky move test"
    And the cloud card says "Creating Cloud" with "Show setup, Run on this Mac"
    When I press "Show setup" on the cloud card
    And Cloud is "ready"
    Then Cloud's setup is at "Ready" saying "Cloud is ready" with "Done"
    When I press "Done" in Cloud's setup
    Then Cloud's setup is closed

  @cloud.runs-on @cloud-start
  Scenario: Cloud can be where new threads start, and is gone from Runs on with its experiment off
    When I start a new thread
    And I make "Cloud" the default in Runs on
    Then Runs on lists "[x] Cloud * - Set up…"
    And the note under the box says "Starts in misc on Cloud once it's set up."
    And the note under the box links to "Set up…"
    When the cloud experiment is turned off
    And I start a new thread
    Then Runs on has no "Cloud"
    And Runs on lists "[x] This Mac"

  @cloud.card @cloud.setup @cloud-start
  Scenario: A thread sent before Cloud's set up waits, with the way to the setup
    When I send "Fix the flaky move test" on Cloud
    Then the runner was asked for a thread on Cloud
    And the thread is waiting with "Fix the flaky move test"
    And the cloud card says "Cloud isn't set up yet" with "Finish setup, Run on this Mac"
    When I press "Finish setup" on the cloud card
    Then Cloud's setup is at "What it is" saying "What's a cloud runner?" with "Choose where it runs"

  @cloud.setup @cloud-start
  Scenario: With no Claude login here it says where to add one
    Given this Mac has no Claude logins for Cloud
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And Fly says who can pay
    And I press "Use Personal" in Cloud's setup
    Then Cloud's setup is at "Claude logins" saying "Create Cloud on Personal (sam-lee)?" with "Back, Create Cloud"
    And Cloud's setup mentions "Settings > Runners"
    When I press "Back" in Cloud's setup
    And I press "Back" in Cloud's setup
    Then Cloud's setup is at "What it is" saying "What's a cloud runner?" with "Choose where it runs"

  @cloud.setup @cloud-start
  Scenario: What went wrong is said in the setup, and can be tried again
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Set up…"
    When I pick "Cloud" in Runs on
    And I go on to Connect Fly in Cloud's setup
    And the runner will refuse Cloud with "Couldn't reach Fly."
    And I press "Connect Fly" in Cloud's setup
    Then the error in Cloud's setup is "Couldn't reach Fly."
    When Cloud failed with "Fly couldn't make the machine."
    Then Cloud's setup is at "Create" saying "Cloud couldn't be set up" with "Try again"
    And Cloud's setup mentions "Fly couldn't make the machine."
    When I press "Try again" in Cloud's setup
    Then Cloud's setup is at "Connect Fly" saying "Approve Threadbear in your browser" with "Back, Open the page again"

  @cloud.setup @cloud-start
  Scenario: Cancelling a machine being made asks first, and new threads go back to this Mac
    Given Cloud is "creating"
    When I start a new thread
    Then Runs on lists "[ ] Cloud - Setting up…"
    When I pick "Cloud" in Runs on
    Then Runs on lists "[x] Cloud - Setting up…"
    When I open Cloud's setup from the note under the box
    And I press "Cancel and delete it" in Cloud's setup
    Then a dialog offers "Keep Going | Stop and Delete"
    When I press "Stop and Delete" in the dialog
    Then Cloud's setup is at "Connect Fly" saying "Cloud is being deleted" with "Try again"
    And Runs on lists "[x] This Mac *"

  @cloud.card @cloud-start
  Scenario: Two threads waiting share one setup
    When I send "Fix the flaky move test" on Cloud
    And I start a new thread
    And I send "Port the usage chart" on Cloud
    And Cloud is "booting"
    Then the cloud card says "Creating Cloud" with "Show setup, Run on this Mac"
    When I open the thread "Fix the flaky move test"
    Then the cloud card says "Creating Cloud" with "Show setup, Run on this Mac"

  @cloud.card @cloud-start
  Scenario: Cloud signs in to GitHub with a code
    Given Cloud is "ready"
    When I send "Fix the flaky move test" on Cloud
    Then the cloud card says "Starting on Cloud" with ""
    When the waiting threads are at "github"
    Then the cloud card says "Cloud needs GitHub to fetch acme/website" with "Connect GitHub, Run on this Mac"
    When I press "Connect GitHub" on the cloud card
    Then the cloud card shows the code "WDJB-MJHT"
    When I press "Copy code and open GitHub" on the cloud card
    Then the browser is sent to "https://github.com/login/device"
    When the waiting threads are at "failed"
    Then the cloud card says "This didn't start on Cloud" with "Try again, Run on this Mac"
    When I press "Try again" on the cloud card
    Then the cloud card says "Starting on Cloud" with ""

  @cloud.card @cloud-start
  Scenario: Run on this Mac starts the thread here
    When I send "Fix the flaky move test" on Cloud
    And I press "Run on this Mac" on the cloud card
    Then there's no cloud card
    And "Fix the flaky move test" has started here, its message there once

  @cloud.moved @cloud-start
  Scenario: Once it's on Cloud the thread there takes this one's place, with what I was typing
    Given Cloud is "ready"
    When I send "Fix the flaky move test" on Cloud
    And I type "and the one after it" in the composer
    And the waiting threads start on Cloud
    Then the open thread is the one on Cloud, and never went blank
    And the composer says "and the one after it"
    And there's no cloud card

  @cloud.moved @cloud-start
  Scenario: A thread I'm not looking at moves without taking me to it
    Given Cloud is "ready"
    When I send "Fix the flaky move test" on Cloud
    And I type "and the one after it" in the composer
    And I start a new thread
    And the waiting threads start on Cloud
    Then the row "Fix the flaky move test" is on the runner "On Cloud"
    And I'm still on the new-thread page
    When I open the thread "Fix the flaky move test"
    Then the composer says "and the one after it"

  @cloud.moved @cloud-start
  Scenario: A thread in a panel of its own stays in its panel
    Given Cloud is "ready"
    When I send "Fix the flaky move test" on Cloud
    And I open "Fix the flaky move test" in a new panel
    And the waiting threads start on Cloud
    Then "Fix the flaky move test" is in one panel of its own, on Cloud

  @cloud.settings @cloud-start
  Scenario: Settings says how Cloud is, and deletes it once I've said yes
    Given Cloud is "ready"
    When I open Settings on "runners"
    Then Settings says Cloud is "Ready" with "Delete Cloud…"
    And Settings has Cloud's "Paid for by: Personal on Fly, Region: London (lhr)"
    When I click "Delete Cloud…" in Settings
    And I click "Delete Cloud" in Settings
    Then Settings says Cloud is "Being deleted" with ""
    When Fly won't delete Cloud
    Then Settings' Cloud mentions "Delete the app threadbear-5f0c2a9b71de4c3aa812 on fly.io"
    When I click "I've deleted it" in Settings
    Then Settings has no Cloud

  @cloud.settings @cloud-start
  Scenario: A Cloud that's still there can be deleted with the experiment off
    Given Cloud is "ready"
    When the cloud experiment is turned off
    And I open Settings on "runners"
    Then Settings says Cloud is "On Fly" with "Delete Cloud…"
