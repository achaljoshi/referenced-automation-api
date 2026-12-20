@api @regression
Feature: The utils contract
  What this package imports from the utils package is still there and wired in, so a utils upgrade that
  renames something fails here with a clear message instead of deep inside a test

  Scenario: The functions the client, fixtures, steps and mocks import exist
    Then the utils functions this package imports are all functions:
      | getPath             |
      | hasPath             |
      | requirePath         |
      | validateSchema      |
      | loadEnv             |
      | getLogger           |
      | getCorrelationId    |
      | newCorrelationId    |
      | useTestCorrelation  |
    And the utils logger and placeholder helpers are wired in

  Scenario: ApiResponse traversal is wired to the utils path lookup
    Then ApiResponse traversal is wired to the utils path lookup
