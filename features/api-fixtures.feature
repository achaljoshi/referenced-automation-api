Feature: The apiClient and apiFor fixtures honour the project
  The fixtures must honour the Playwright project they run in: which .env they read, and the project's
  use options. That behaviour only exists in a whole run, so each scenario runs a nested Playwright
  project through the runPlaywright support helper and asserts on its result.

  Scenario: API_BASE_URL comes from the .env.qa next to the Playwright config, whatever the working directory is
    When I run the nested env project from a different working directory
    Then the nested run passed 1 and failed 0

  Scenario: project extraHTTPHeaders reach the server for apiClient and apiFor
    When I run the nested fixture project "project extra HTTP headers"
    Then the nested run passed 2 and failed 0

  Scenario: apiFor keeps the project ignoreHTTPSErrors setting
    When I run the nested fixture project "project ignore HTTP errors"
    Then the nested run passed 1 and failed 0

  Scenario: the apiClient and apiFor clients go through the project proxy
    When I run the nested fixture project "project proxy"
    Then the nested run passed 1 and failed 0

  Scenario: apiFor does not inherit the Authorization header of the main client, only neutral headers
    When I run the nested fixture project "apiFor credential headers"
    Then the nested run passed 1 and failed 0
