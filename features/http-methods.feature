@api
Feature: Every HTTP method
  Each method reaches the service with its body and comes back the way the method promises

  Scenario: A created user is returned with its new id
    When I send a POST request to "/users" with JSON:
      """
      { "name": "New User" }
      """
    Then the response status is 201
    And the response field "name" equals "New User"
    And the response field "id" equals 999

  Scenario: A user is replaced
    When I send a PUT request to "/users/5" with JSON:
      """
      { "name": "Replaced" }
      """
    Then the response field "id" equals 5
    And the response field "name" equals "Replaced"

  Scenario: A user is partly changed
    When I send a PATCH request to "/users/5" with JSON:
      """
      { "name": "Patched" }
      """
    Then the response field "patched" is true
    And the response field "name" equals "Patched"

  Scenario: HEAD answers with headers and no body
    When I send a HEAD request to "/users"
    Then the response status is 200
    And the response header "x-total-count" is "3"

  Scenario: OPTIONS reports which methods are allowed
    When I send a OPTIONS request to "/users"
    Then the response header "allow" is "GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS"

  Scenario: Default headers persist across calls and can be read and removed
    Given I set the header "X-Trace-Id" to "trace-123"
    Then the default header "X-Trace-Id" is "trace-123"
    When I send a GET request to "/headers-echo"
    Then the response field "headers.x-trace-id" equals "trace-123"
    When I remove the default header "X-Trace-Id"
    Then the default header "X-Trace-Id" is not set
    When I send a GET request to "/headers-echo"
    Then the response field "headers.x-trace-id" does not exist

  Scenario: A per-request header overrides without mutating the client defaults
    Given I set the header "X-Env" to "default"
    When I send a GET request to "/headers-echo" with the header "X-Env" set to "override" for this request only
    Then the response field "headers.x-env" equals "override"
    And the default header "X-Env" is "default"

  Scenario: A bearer token can come from a supplier function
    Given I am authenticated with a bearer token from a supplier function returning "expected-token"
    When I send a GET request to "/protected/bearer"
    Then the response field "authenticated" is true

  Scenario: Every request carries a correlation id, minted per request when no test id is active
    When I send two GET requests to "/headers-echo" with no active correlation id
    Then the two correlation ids are distinct UUIDs

  Scenario: The active correlation id is used for every call, so one flow shares one id
    When I send two GET requests to "/headers-echo" with the active correlation id "flow-1234"
    Then the two correlation ids are both "flow-1234" and the active correlation id was "flow-1234"

  Scenario: A correlation header set by the caller is never overwritten
    When I send a GET request to "/headers-echo" with the header "X-Correlation-Id" set to "caller-supplied" for this request only
    Then the response field "headers.x-correlation-id" equals "caller-supplied"

  Scenario: safeUrl masks credential-looking query parameters and keeps the rest
    Then safeUrl of "https://api.example.test/users?page=2&apiKey=live-key&access_token=abc&q=ada" is "https://api.example.test/users?page=2&apiKey=[REDACTED]&access_token=[REDACTED]&q=ada"
    And safeUrl of "/search?signature=zzz&limit=5" is "/search?signature=[REDACTED]&limit=5"

  Scenario: safeUrl leaves a URL with no query string alone
    Then safeUrl of "https://api.example.test/users/42" is "https://api.example.test/users/42"
