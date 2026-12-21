@api @smoke
Feature: Route mocking
  mockApiRoute mocks a page's API calls through page.route - a *.invalid host is used
  throughout, so a passing scenario proves the mock intercepted the request: that host
  can never resolve on a real network

  Scenario: Fulfills a matching request with a static JSON body, no network involved
    When I mock the API route "**/users" for GET requests with the JSON body:
      """
      { "data": [{ "id": 1, "name": "Mocked Ada" }] }
      """
    And I open "http://api.invalid/users" in the page
    Then the page body is exactly JSON:
      """
      { "data": [{ "id": 1, "name": "Mocked Ada" }] }
      """

  Scenario: Supports a dynamic body function and a custom status
    When I mock the API route "**/users/*" with status 201 and a body computed from the request path id and the name "Dynamic"
    And I open "http://api.invalid/users/42" in the page
    Then the page response status was 201
    And the page body is exactly JSON:
      """
      { "id": 42, "name": "Dynamic" }
      """

  Scenario: Only intercepts the configured method - other methods fall through unmocked
    Given the page is blank
    When I mock the API route "http://api.invalid/users" for GET requests with the header "Access-Control-Allow-Origin" as "*" and the JSON body:
      """
      { "data": ["mocked-get"] }
      """
    And I fetch "http://api.invalid/users" in the page
    Then the fetched body is exactly JSON:
      """
      { "data": ["mocked-get"] }
      """
    When I try to fetch "http://api.invalid/users" in the page with the method POST
    Then the POST fetch in the page is rejected
