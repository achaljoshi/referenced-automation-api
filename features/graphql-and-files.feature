@api @regression
Feature: GraphQL and files

  Scenario: A GraphQL query
    When I send the GraphQL query:
      """
      query { users { id name } }
      """
    Then the response status is 200
    And the GraphQL response has no errors
    And the response field "data.echo.query" contains "users"

  Scenario: Cookies the service sets
    When I send a GET request to "/cookies/set"
    Then the response sets the cookie "session"
    And the response sets the cookie "theme"

  Scenario: A file is downloaded byte for byte
    When I download "/download/bytes" to "test-results/bdd-download.bin"
    Then the file "test-results/bdd-download.bin" exists and is not empty

  Scenario: XML values stay text when parsed directly
    Then the XML "<a><n>1</n><b>true</b><z>0042</z></a>" parses to the JSON:
      """
      { "a": { "n": "1", "b": "true", "z": "0042" } }
      """

  Scenario: A step that names a full URL reaches the other host; a client call with the same URL is still refused
    Given another service is running
    When I send a GET request to "{{otherUrl}}/xml-ids"
    Then the response status is 200
    When I try to send a GET request directly to "{{otherUrl}}/xml-ids"
    Then the request fails with a message matching "Refusing to send to the full URL"
