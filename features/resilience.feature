@api @regression
Feature: Background work and flaky services
  The framework waits for slow things and survives brief outages, without a sleep in the feature

  Scenario: Wait for a background job to finish
    Given I generate a random uuid called "jobId"
    When I wait until a GET request to "/jobs/{{jobId}}" returns "state" equal to "DONE" within 10 seconds
    Then the response field "state" equals "DONE"
    And the response field "reads" equals 3

  Scenario: A brief outage is retried
    Given I generate a random uuid called "key"
    And I retry throttled and unavailable responses up to 3 times
    When I send a GET request to "/flaky/{{key}}"
    Then the response status is 200
    And the response field "ok" is true
    And the response field "calls" equals 3
    And the call was attempted 3 times with the answers "503, 503, 200"

  Scenario: Without a retry policy the failure is visible
    Given I generate a random uuid called "key"
    When I send a GET request to "/flaky/{{key}}"
    Then the response status is 503

  Scenario: A call that needed retries is noted in the test report
    Given I generate a random uuid called "key"
    And I retry throttled and unavailable responses up to 3 times
    When I send a GET request to "/flaky/{{key}}?fail=2"
    Then the response status is 200
    And the test report carries 1 retry note
    And the retry note reads like "GET .*/flaky/.*: 2 retries \(503, 503, 200\)"

  Scenario: A call that did not need a retry adds no note
    Given I retry throttled and unavailable responses up to 3 times
    When I send a GET request to "/users"
    Then the response status is 200
    And the test report carries 0 retry notes

  Scenario: Retries that end in a network error are noted too
    Given the API base URL is "http://127.0.0.1:1"
    And I retry throttled and unavailable responses up to 1 times
    When I try to send a GET request to "/x"
    Then the request fails
    And the retry note reads like "1 retry \(network error, network error\)"

  Scenario: On poll timeout the error carries the last response, so the failure shows what the system said
    Given I generate a random uuid called "jobId"
    When I try to poll a GET request to "/jobs/{id}?after=1000" with the path parameter "id" set to "{{jobId}}" until "state" equals "DONE" within 500 ms
    Then the attempted failure is a poll timeout error
    And the request fails with a message matching "Poll timed out waiting for the job to finish"
    And the request fails with a message matching "last response: 200 .*PENDING"
    And the poll made more than 1 attempt

  Scenario: The default poll limit leaves room before the test timeout
    When I poll for a condition that never happens with the default poll timeout
    Then the default poll timeout is at most 80 percent of the test timeout
    And the poll failed with its own timeout message before the test timeout

  Scenario: pollUntil works for any async value, and mapConcurrent limits how many run at once
    When I poll a counter until it reaches 3
    Then the counter poll returned 3
    When I map the values "1,2,3,4,5,6" through mapConcurrent with a limit of 2
    Then the concurrent results are "[10,20,30,40,50,60]"
    And the peak concurrency was 2

  Scenario: getJson returns the typed body and throws readably on a failure
    When I fetch the JSON body of "/users"
    Then the fetched JSON field "data[0].name" equals "Ada Lovelace"
    When I try to fetch the JSON body of "/users/999"
    Then the request fails with a message matching "Expected status in \[200, 299\] but got 404"

  Scenario: getText returns the raw text
    When I fetch the text body of "/users"
    Then the fetched text contains "Ada Lovelace"

  Scenario: Download returns the exact bytes and can save them
    When I download "/download/bytes" to a fresh temporary file
    Then the downloaded bytes are "0,1,2,250,251,252,253,254,255"
    And the downloaded file contains exactly the downloaded bytes

  Scenario: Scoped clients share the connection and exchange log but not headers or auth
    Given I set the header "X-Parent" to "1"
    When I create a scoped client with the header "X-Child" set to "2"
    And I send a GET request to "/headers-echo" through the scoped client
    Then the response field "headers.x-parent" equals "1"
    And the response field "headers.x-child" equals "2"
    When I send a GET request to "/headers-echo"
    Then the response field "headers.x-child" does not exist
    And the client exchange log has 2 entries
    Given I am authenticated with the bearer token "expected-token"
    When I send a GET request to "/protected/bearer" through a scoped client without auth
    Then the response status is 401

  Scenario: The response helpers accept the users response and reject wrong expectations
    When I send a GET request to "/users"
    Then the response header helper accepts "content-type" matching "json", rejects a missing header and the value "text/plain"
    And the response content type helper accepts "JSON" and rejects "xml"
    And the response body helper accepts "Ada" and rejects "Nobody"
    And the response subset helper accepts the subset:
      """
      { "data": [{ "name": "Ada Lovelace" }, { "name": "Grace Hopper" }, { "id": 3 }] }
      """
    And the response subset helper rejects the subset with a message matching "\$\.data\[0\]\.name: expected \"Wrong\", got \"Ada Lovelace\"":
      """
      { "data": [{ "name": "Wrong" }, {}, {}] }
      """
    And the response array length helper accepts 3 items in "data" and rejects 2
    And the response time helper accepts 10000 ms, the duration is not negative and a negative limit is rejected

  Scenario: The response bytes are the raw payload and the cookies are parsed
    When I send a GET request to "/cookies/set"
    Then the response sets the cookies "session" and "theme" with the documented attributes

  Scenario: snapshotText is stable: sorted keys, volatile fields masked
    When I send a POST request to "/users" with JSON:
      """
      { "name": "Z", "createdAt": "now", "id": 7 }
      """
    Then the response snapshot masking "id" and names ending in "At" is exactly:
      """
      {
        "createdAt": "<masked>",
        "id": "<masked>",
        "name": "Z"
      }
      """

  Scenario: subsetDifferences and maskFields on their own
    Then subsetDifferences and maskFields give the documented results

  Scenario: The custom matchers pass and fail with messages that say what the service answered
    When I send a POST request to "/users" with JSON:
      """
      { "name": "Ada", "roles": ["admin"] }
      """
    Then the custom matchers accept the created user response
    And the custom matchers reject wrong expectations with readable messages
    When I send a GET request to "/users/999"
    Then the custom matchers accept the response as unsuccessful and reject it as successful

  Scenario: Every call is recorded in the exchange log with credentials masked, bodies included
    Given I am authenticated with the bearer token "super-secret-token"
    And I set the query parameter "apiKey" to "qk-123"
    And I set the query parameter "page" to "1"
    When I send a POST request to "/users" with JSON:
      """
      { "name": "Ada", "password": "hunter2" }
      """
    Then the exchange log records the call with the credentials masked

  Scenario: onExchange is called as calls complete and stops when unsubscribed
    When I subscribe to the exchange log, send a GET request to "/users", unsubscribe and send it again
    Then the exchange listener saw only "GET 200"
    When I clear the exchange log
    Then the client exchange log has 0 entries

  Scenario: The redaction helpers mask credentials wherever they appear
    Then the redaction helpers mask credentials in headers, fields and bodies
    And numeric and object secrets are masked by the redaction helpers

  Scenario: toCurl produces a pasteable command with credentials masked and quotes escaped
    Then toCurl renders a masked pasteable command and can include credentials when redaction is off

  Scenario: A cleanup registry runs undo steps newest first, keeps going after a failure, then reports every failure
    When I run a cleanup registry whose second step fails
    Then the cleanup ran the steps newest first and reported the one failure
    And the cleanup registry is empty and running it again does nothing

  Scenario: XML element values are masked by name in the exchange log, request and response, SOAP prefixes included
    When I send a POST request to "/xml-echo" with XML:
      """
      <Login><User>ada</User><Password>hunter2</Password><soap:Token>tok-777</soap:Token><Card secret="4321">x</Card></Login>
      """
    Then the exchange log masks the XML credentials in the request
    When I clear the exchange log
    And I send a POST request to "/login-xml" with XML:
      """
      <Login/>
      """
    Then the exchange log masks the XML token and the session cookie in the response

  Scenario: Response headers are stored masked: Set-Cookie is not kept in the exchange
    When I send a GET request to "/cookies/set"
    Then the response sets the cookie "session"
    And the exchange log stores the Set-Cookie response header masked

  Scenario: A token in the URL path is masked in the exchange and the log URL
    When I send a GET request to "/reset/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"
    And I send a GET request to "/users/1"
    Then the exchange log masks the long token in the first URL and keeps the second URL readable
    When I try to send a GET request to "/session/token/abc12345678/x?apiKey=live-key-99" through a client for the dead host "http://127.0.0.1:1"
    Then the dead host exchanges contain neither "abc12345678" nor "live-key-99"

  Scenario: safeUrl keeps ordinary ids and endpoints readable
    Then safeUrl of "https://h/users/42" is "https://h/users/42"
    And safeUrl of "https://h/users/5f1d7f3e9b1a4c2d8e6f7a8b" is "https://h/users/5f1d7f3e9b1a4c2d8e6f7a8b"
    And safeUrl of "https://h/users/3f2504e0-4f89-11d3-9a0c-0305e82c3301" is "https://h/users/3f2504e0-4f89-11d3-9a0c-0305e82c3301"
    And safeUrl of "https://h/auth/login" is "https://h/auth/login"
    And safeUrl of "https://h/token/refresh" is "https://h/token/refresh"
    And safeUrl of "https://h/x/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln" is "https://h/x/[REDACTED]"
    And safeUrl of "/tokens/abcdef123456" is "/tokens/[REDACTED]"
