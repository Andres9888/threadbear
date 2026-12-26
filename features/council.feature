Feature: A running council over the message box
  As someone who asked several models one question
  I want to see each of them at work behind the message box
  So I know where the council is up to, and can cut it short

  Background:
    Given the app is connected to a runner with the demo threads
    And I open the thread "Morning brief"

  @composer.council
  Scenario: A bear for each model does what its model is doing
    When a council in "Morning brief" is at "attacks" with:
      | Claude | attacking the others' claims | arguing |
      | Codex  | running Evidence 1           | writing |
      | Grok   | ran short                    | asleep  |
    Then the bears are "claude arguing, codex writing, grok asleep"
    And the council's lit stage is "Attacks"

  @composer.council
  Scenario: The chair sits in the middle to decide
    When a council in "Morning brief" is at "chair" with:
      | Claude | held its position | holding |
      | Codex  | changed position  | sitting |
      | Grok   | held its position | holding |
      | Claude | deciding          | judging |
    Then the bears are "claude holding, codex sitting, claude judging, grok holding"
    And the council's lit stage is "Chair"

  @composer.council
  Scenario: Stop says so at once, and the bears leave when it's over
    When a council in "Morning brief" is at "alone" with:
      | Claude | writing its answer | writing |
      | Codex  | writing its answer | writing |
    And I press Stop on the council
    Then the council says "Stopping…"
    When the council in "Morning brief" ends
    Then no council shows over the message box
