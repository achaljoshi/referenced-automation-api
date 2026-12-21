@api @regression
Feature: Record and replay API traffic
  recordApiTraffic captures real traffic into a named recording and playApiRecording
  answers later requests from that recording, with no live backend (plan §5a)

  Scenario: Records traffic from the test server and saves it as the recording "users-session"
    Given a recording test server is running
    When I start recording the test server traffic for "/users" as the recording "users-session"
    And I open the test server path "/users" in the page
    Then the opened page body contains "Ada Lovelace"
    When I save the API recording
    Then the saved recording has 1 entries
    And the saved recording entry 1 is a GET for the test server path "/users" with status 200
    When the recording test server is stopped

  Scenario: Replays the recording "users-session" and answers requests from it
    Given the API recording "users-session" is replayed
    When I open the recorded URL in the page
    Then the opened page status was 200
    And the opened page body equals the recorded response body
    And the opened page body contains "Ada Lovelace"
    And the replay has no unmatched requests

  Scenario: An unmatched request inside the pattern fails by default and never reaches the live server
    Given a recording test server is running
    When I start recording test server traffic matching "/users"
    And I open the test server path "/users" in the page
    And I save the API recording
    And I replay the saved recording matching "/**"
    And I try to open the test server path "/users/1" in the page
    Then opening the test server page fails with a message matching "ERR_FAILED"
    And the live server received no requests since the replay started
    And the replay unmatched requests are exactly the request "GET /users/1"

  Scenario: onMiss continue sends an unmatched request to the real network
    Given a recording test server is running
    When I start recording test server traffic matching "/users"
    And I open the test server path "/users" in the page
    And I save the API recording
    And I replay the saved recording matching "/**" letting unmatched requests continue to the network
    And I open the test server path "/users/1" in the page
    Then the opened page status was 200
    And the opened page body matches JSON:
      """
      { "id": 1, "name": "Ada Lovelace" }
      """

  Scenario: Credentials are redacted when the traffic is recorded - nothing secret is in the file
    Given a recording test server is running
    When I start recording test server traffic matching "/me-secrets*"
    And I open the test server path "/me-secrets?access_token=live-query-token&page=1" in the page
    Then the opened page body contains "hunter2-live"
    When I save the API recording
    Then the saved recording does not contain any of the secrets:
      """
      hunter2-live
      live-access-token
      live-api-key-value
      live-session-cookie
      live-query-token
      """
    And the saved recording entry has no "set-cookie" header
    And the saved recording entry header "x-api-key" is "[REDACTED]"
    And the saved recording entry URL contains "access_token=[REDACTED]"
    And the saved recording entry body matches JSON:
      """
      { "name": "Ada", "password": "[REDACTED]", "access_token": "[REDACTED]" }
      """
    When the recording test server is stopped
    And I replay the saved recording matching "/me-secrets*"
    And I open the test server path "/me-secrets?access_token=another-token&page=1" in the page
    Then the opened page status was 200
    And the replay has no unmatched requests

  Scenario: A volatile query parameter does not stop a replay from matching when it is ignored
    Given a recording test server is running
    When I start recording test server traffic matching "/search*"
    And I open the test server path "/search?q=ada&_=111" in the page
    And I save the API recording
    And I replay the saved recording matching "/search*" as the strict replay
    And I try to open the test server path "/search?q=ada&_=222" in the page
    Then opening the test server page fails with a message matching "ERR_FAILED"
    And the strict replay has 1 unmatched request
    When I remove the page route for test server traffic matching "/search*"
    And I replay the saved recording matching "/search*" as the lenient replay ignoring volatile query parameters
    And I open the test server path "/search?q=ada&_=333&ts1=9" in the page
    Then the opened page status was 200
    And the lenient replay has no unmatched requests
