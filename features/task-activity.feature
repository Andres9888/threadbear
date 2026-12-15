Feature: Task activity inside a thread
  A reply keeps the changes made then, and the thread title lists work still open now.
  The activity count and chevron are quiet grey. A completed task has a green
  checkmark in the reply, the task list and the details drawer.
  In the header menu, a long title shortens to fit beside its status.
  The whole title and status remain available to screen readers.

  Background:
    Given the app is connected to a runner with the demo threads

  @projects.tasks @task-workspace
  Scenario: Open work is reachable from the thread title
    When I open the thread "Compare SQLite and plain files for the runner"
    Then the thread has 1 task control named "Show open tasks in this thread"
    When I press the control "Show open tasks in this thread"
    Then exactly one context menu offers "#6  Compare SQLite and plain files  ·  To do"
    When I choose "#6  Compare SQLite and plain files" in the menu
    Then the thread has 1 task control named "Close task details (Esc)"

  @projects.tasks @task-workspace
  Scenario: Changes in one reply expand without leaving the thread
    When I open the thread "Compare SQLite and plain files for the runner"
    Then the thread has 1 task control named "Changes in this reply"
    When I press the control "Changes in this reply"
    Then the thread has 2 task controls named "Open #6 Compare SQLite and plain files · To do"
    When I press the control "Changes in this reply"
    And I press the control "Open #6 Compare SQLite and plain files · To do"
    Then the thread has 1 task control named "Close task details (Esc)"
    When I comment "Keep the files readable" in the task drawer
    Then the comparison task has one comment from me saying "Keep the files readable"

  @projects.tasks
  Scenario: Project tasks alone do not add a badge or inline changes
    When I open the thread "Compare SQLite and plain files for the runner"
    Then the thread has 0 task controls named "Changes in this reply"
    And the thread has 0 task controls named "Show open tasks in this thread"
