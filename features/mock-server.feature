@api
Feature: Mock server
  The MockServer class itself: answers computed by handler functions, and a server that is
  local only, survives a throwing handler and stops promptly
  (answers written as data are in features/mock-service.feature)

  @smoke
  Scenario: Serves a body computed from the request via a handler function
    Given a mock server is running
    And the mock server handler for GET "/users/:id" returns the path id as a number and the name "Ada"
    When I send a GET request for "/users/42" to the mock server
    Then the mock server response body is exactly JSON:
      """
      { "id": 42, "name": "Ada" }
      """

  @smoke
  Scenario: route() gives full control over status, headers and body computed together
    Given a mock server is running
    And the mock server route for POST "/orders" answers 201 with the header "X-Created" as "true" and merges the request body after an id of 1
    When I send a POST request for "/orders" to the mock server with JSON:
      """
      { "item": "widget" }
      """
    Then the mock server response status is 201
    And the mock server response header "x-created" is "true"
    And the mock server response body is exactly JSON:
      """
      { "id": 1, "item": "widget" }
      """

  @regression
  Scenario: Listens on 127.0.0.1 only - the machine's own network address is refused
    Given a standalone mock server is started
    Then the standalone mock server base URL host is "127.0.0.1"
    When I try to send a GET request for "/x" to the standalone mock server via the machine network address
    Then the network address request is refused with a connection error

  @regression
  Scenario: A handler that throws answers 500 with the message, sync or async, and the server is still fine afterwards
    Given a standalone mock server is started
    And the standalone mock server handler for GET "/boom" throws "handler exploded"
    And the standalone mock server route for POST "/boom-async" throws "async handler exploded" asynchronously
    When I send a GET request for "/boom" to the standalone mock server
    Then the mock server response status is 500
    And the mock server response body is exactly JSON:
      """
      { "error": "Mock handler threw: handler exploded" }
      """
    When I send a POST request for "/boom-async" to the standalone mock server with JSON:
      """
      {}
      """
    Then the mock server response status is 500
    And the mock server response field "error" contains "async handler exploded"
    Given the standalone mock server answers GET "/ok" with the JSON body:
      """
      { "ok": true }
      """
    When I send a GET request for "/ok" to the standalone mock server
    Then the mock server response status is 200

  @regression
  Scenario: stop() does not wait for a request that is still in flight
    Given a standalone mock server is started
    And the standalone mock server handler for GET "/hangs" never answers
    When I start a GET request for "/hangs" to the standalone mock server without waiting for the answer
    And the hanging request has reached the standalone mock server
    And I stop the standalone mock server and measure how long it takes
    Then stopping the standalone mock server took less than 3000 ms
    And the hanging request ends with an error when the server stops

  @regression
  Scenario: stop() is safe to call twice, and a server that is not started stops without error
    Given a standalone mock server is created but not started
    When I stop the standalone mock server
    And I start the standalone mock server
    And I stop the standalone mock server
    And I stop the standalone mock server
    Then no mock server error has occurred

  @regression
  Scenario: start() rejects when the port is taken
    Given a standalone mock server is started
    When I try to start another standalone mock server on the port of the standalone mock server
    Then the other mock server fails to start with a message matching "EADDRINUSE"
