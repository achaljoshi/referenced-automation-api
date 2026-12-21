@api @regression
Feature: A base URL with a path (a gateway)
  The path of the base URL is kept, a full URL named in a step reaches the host it names, and query data survives

  Scenario: A path is sent under the gateway prefix
    Given the service is behind the gateway path "/api/v1"
    When I send a GET request to "/users"
    Then the response status is 200
    And the response field "data[0].name" equals "Ada Lovelace"
    And the gateway service last received the request "/api/v1/users"

  Scenario: A trailing slash on the base URL and a path without a leading slash give the same URL
    Given the service is behind the gateway path "/api/v1"
    And the API base URL is "{{gatewayUrl}}/"
    When I send a GET request to "users/2"
    Then the response field "name" equals "Grace Hopper"
    And the gateway service last received the request "/api/v1/users/2"

  Scenario: A negative test gets the application's 404, not the gateway's, because the prefix is really there
    Given the service is behind the gateway path "/api/v1"
    When I send a GET request to "/users/999"
    Then the response status is 404
    And the response field "error" equals "not found"
    Given the API base URL is "{{gatewayOrigin}}"
    When I send a GET request to "/users"
    Then the response status is 404
    And the response field "data" does not exist

  Scenario: Query parameters and a query in the path are both kept
    Given the service is behind the gateway path "/api/v1"
    When I send a GET request to "/search?fixed=1" with query parameters:
      | q | ada |
    Then the response field "query.fixed" equals "1"
    And the response field "query.q" equals "ada"

  Scenario: A signature covers the real path, prefix included
    Given the service is behind the gateway path "/api/v1"
    And I sign every request with the HMAC key "key-1" and secret "hmac-secret"
    When I send a GET request to "/protected/hmac"
    Then the response status is 200

  Scenario: A step that names a full URL reaches that host
    Given another service is running
    When I send a GET request to "{{otherUrl}}/users/1"
    Then the response field "name" equals "Ada Lovelace"
    And the other service last received the request "/users/1"

  Scenario: A path that merely contains a colon is still a path
    Given the service is behind the gateway path "/api/v1"
    When I send a GET request to "/search?next=http://x.test/a"
    Then the response status is 200

  Scenario Outline: joinUrl keeps the base path, uses one slash and keeps the query
    Then joinUrl of "<base>" and "<path>" is "<expected>"

    Examples:
      | base               | path           | expected                     |
      | https://h/api/v1   | /users         | https://h/api/v1/users       |
      | https://h/api/v1/  | /users         | https://h/api/v1/users       |
      | https://h/api/v1   | users          | https://h/api/v1/users       |
      | https://h/api/v1// | //users        | https://h/api/v1/users       |
      | https://h          | /users?x=1#top | https://h/users?x=1#top      |
      | https://h/api      | /              | https://h/api/               |

  Scenario: A full URL in place of a path is refused, and nothing - no auth header either - reaches that host
    Given the service is behind the gateway path "/api/v1"
    And another service is running
    And I am authenticated with the bearer token "live-token"
    When I try to send a GET request directly to the full URL "{{otherUrl}}/headers-echo"
    Then the request fails with a message matching "Refusing to send to the full URL"
    When I try to send a GET request directly to the full URL "//evil.test/x"
    Then the request fails with a message matching "Refusing"
    When I try to send a POST request directly to the full URL "https://evil.test/x" with JSON:
      """
      { "a": 1 }
      """
    Then the request fails with a message matching "absoluteUrl: true"
    And the other service has received 0 requests in total
    And the client exchange log has 0 entries

  Scenario: A placeholder with no value is an error, not a request for the literal path
    Given the service is behind the gateway path "/api/v1"
    And I remember how many requests the gateway service has received
    When I try to send a GET request to "/users/{id}" with no path parameters
    Then the request fails with a message matching "Missing path param \"id\""
    And the gateway service has received no new requests

  Scenario: A missing key among the given path parameters still throws
    Given the service is behind the gateway path "/api/v1"
    When I try to send a GET request to "/users/{id}/orders/{orderId}" with path parameters from JSON:
      """
      { "id": 1 }
      """
    Then the request fails with a message matching "Missing path param \"orderId\""
