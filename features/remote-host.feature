Feature: Requests through the remote host
  Every call is sent through RemoteHost.http to the stand-in agent and on to this repo's test server,
  the way a call from the RDP host would be. The real RDP host is out of scope.

  Scenario: GET JSON: the body is parsed and the call went through the agent
    Given a remote client through the stand-in agent
    When I get "/users" through the remote host
    Then the remote response status is 200
    And the remote response field "data[0].name" equals "Ada Lovelace"
    And the remote response header "content-type" contains "json"
    And the agent has processed 1 http call
    And the test server last received "/users"

  Scenario: POST JSON, PUT and DELETE keep their method, body and status
    Given a remote client through the stand-in agent
    When I create a user, update user 7 and delete user 1 through the remote host
    Then the "created" remote response status is 201
    And the "created" remote response body equals JSON:
      """
      { "id": 999, "name": "Remote Ron", "roles": ["a", "b"] }
      """
    And the "updated" remote response body equals JSON:
      """
      { "id": 7, "name": "Seven" }
      """
    And the "deleted" remote response status is 204
    And the remote request methods were "POST,PUT,DELETE"

  Scenario: headers, query parameters, path parameters and a form body arrive as sent
    Given a remote client through the stand-in agent
    When I probe search, headers, a user and a form through the remote host
    Then the "search" remote response field "query" equals '{"a":"1","tags":["x","y"]}'
    And the "echo" remote response field "headers.x-custom" equals "remote-value"
    And the "echo" remote response field "headers.x-correlation-id" is not empty
    And the "user" remote response field "name" equals "Grace Hopper"
    And the "form" remote response body contains "x y"
    And the last remote request has the content type "application/x-www-form-urlencoded"

  Scenario: 4xx and 5xx bodies are returned, not thrown
    Given a remote client through the stand-in agent
    When I get "/users/99" through the remote host as "missing"
    And I get "/always-503" through the remote host as "down"
    Then the "missing" remote response status is 404
    And the "missing" remote response field "error" equals "not found"
    And the "down" remote response status is 503
    And the "down" remote response field "error" equals "down"
    And the "down" remote response is not ok

  Scenario: binary bodies survive base64
    Given a remote client through the stand-in agent
    When I download the bytes through the remote host
    Then the remote bytes are "0,1,2,250,251,252,253,254,255"

  Scenario: several Set-Cookie values joined by the agent are split again, an Expires comma is not a separator
    When I build a remote response with the joined Set-Cookie header
    Then the split cookie values are "a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT" and "b=2; HttpOnly"

  Scenario: failOnStatusCode throws, naming the call
    Given a remote client through the stand-in agent
    When I try to get "/users/99" through the remote host with fail on status code
    Then the remote request fails with a message matching "404 .*GET .*\/users\/99"

  Scenario: HEAD works
    Given a remote client through the stand-in agent
    When I head "/users" through the remote host
    Then the remote response status is 200
    And the remote response header "x-total-count" is "3"

  Scenario: maxRedirects 0 returns the 302 itself; by default the redirect is followed
    Given a remote client through the stand-in agent
    When I get "/redirect" through the remote host with max redirects 0 as "stopped"
    And I get "/redirect" through the remote host as "followed"
    Then the "stopped" remote response status is 302
    And the "stopped" remote response header "location" is "/users/1"
    And remote request 0 has followRedirects false
    And the "followed" remote response status is 200
    And the "followed" remote response field "name" equals "Ada Lovelace"
    And remote request 1 has followRedirects true

  Scenario: ignoreHTTPSErrors becomes ignoreTlsErrors; the host proxy is off by default
    Given a remote client through the stand-in agent
    When I get user 1 three ways with TLS settings and then with the proxy on through the remote host
    Then the remote ignoreTlsErrors flags were "false,true,true"
    And the remote proxy flags were "false,false,false,true"

  Scenario: a per-request timeout ends a call the server never answers, with TIMEOUT named
    Given a remote client through the stand-in agent
    When I try to post to the hanging endpoint through the remote host with a 300 ms timeout
    Then the remote failure code is "TIMEOUT"
    And the remote request fails with a message matching "remote host operation \"http\" timed out"
    And remote request 0 has timeoutMs 300
    And the remote call took less than 4000 ms

  Scenario: bearer: the right token passes, a wrong one is 401
    Given a remote client through the stand-in agent
    When I get "/protected/bearer" through the remote host with bearer token "expected-token" as "good"
    And I get "/protected/bearer" through the remote host with bearer token "nope" as "bad"
    Then the "good" remote response status is 200
    And the "bad" remote response status is 401

  Scenario: API key in a header and in the query
    Given a remote client through the stand-in agent
    When I get "/protected/apikey" through the remote host with API key "expected-key" in the header "X-Api-Key" as "header"
    And I get "/protected/apikey" through the remote host with API key "expected-key" in the query parameter "apiKey" as "query"
    And I get "/protected/apikey" through the remote host with API key "wrong" in the header "X-Api-Key" as "bad"
    Then the "header" remote response status is 200
    And the "query" remote response status is 200
    And the "bad" remote response status is 401

  Scenario: OAuth2 client credentials: the token call goes through the remote host too, and is logged masked
    Given a remote client through the stand-in agent
    When I get the OAuth protected resource through the remote host with the right client secret
    Then the remote response status is 200
    And the remote request paths were "POST /oauth/token,GET /protected/oauth"
    And remote request 0 has the content type "application/x-www-form-urlencoded"
    And the first remote exchange URL contains "/oauth/token"
    And the remote exchange log does not contain "issued-token"
    And the remote exchange log does not contain "client_secret=secret"

  Scenario: a wrong client secret fails the token call with the identity provider status
    Given a remote client through the stand-in agent
    When I try to get the OAuth protected resource through the remote host with the wrong client secret
    Then the remote request fails with a message matching "401|invalid_client"

  Scenario: the exchange log masks credentials in headers and bodies
    Given a remote client through the stand-in agent
    When I post a user with a secret password through the remote host with a bearer token
    Then the remote exchange request header "Authorization" is redacted
    And the remote exchange body does not contain "hunter2-remote"
    And the remote exchange body contains "[REDACTED]"
    And the remote exchange body contains "Mask Me"
    And the remote exchange log does not contain "super-secret-token-value"
    And remote request 0 has the header "Authorization" equal to "Bearer super-secret-token-value"

  Scenario: the retry policy retries a flaky endpoint through the agent
    Given a remote client with a retry policy of 4 attempts and 1 ms backoff
    When I get the flaky endpoint through the remote host with fail count 2
    Then the remote response status is 200
    And the remote response field "calls" equals the number 3
    And the remote exchange statuses were "503,503,200"
    And the agent has processed 3 http calls

  Scenario: without a retry policy a 503 is returned once
    Given a remote client through the stand-in agent
    When I get the flaky endpoint through the remote host with fail count 2
    Then the remote response status is 503
    And the agent has processed 1 http call

  Scenario: polling waits for a job to finish
    Given a remote client through the stand-in agent
    When I poll the job through the remote host until it is done
    Then the remote response field "state" equals "DONE"
    And the agent has processed at least 3 http calls

  Scenario: page-number and cursor pagination collect every item
    Given a remote client through the stand-in agent
    When I collect every page and cursor item through the remote host
    Then the remote page-number ids are "1,2,3,4,5"
    And the remote cursor ids are "1,2,3,4,5"
    And the agent has processed 7 http calls

  Scenario: multipart uploads throw a clear error and never reach the agent
    Given a remote client through the stand-in agent
    When I try to post a multipart upload through the remote host
    Then the remote request fails with a message matching "multipart.*not supported.*Run this call from the test machine"
    And the agent has processed 0 http calls

  Scenario: storageState, client certificates and credentials are refused at construction
    Given a remote client through the stand-in agent
    When I try to build remote contexts with storage state, client certificates and credentials
    Then each remote construction fails naming the option and the test machine

  Scenario: a path without a base URL is refused instead of guessed
    Given a remote client through the stand-in agent
    When I try to get "/users" through a remote context with no base URL
    Then the remote request fails with a message matching "no base URL"

  Scenario: DENIED when REMOTE_ALLOW lacks http names the setting
    When I run a remote harness with only db allowed and try to get users
    Then the denied remote failure code is "DENIED"
    And the denied remote failure message contains "REMOTE_ALLOW must include http"
    And the denied harness processed 0 http calls

  Scenario: AGENT_STALE when the agent stops answering
    When I crash a second remote agent and try to get a user again
    Then the stale remote first response status is 200
    And the stale remote failure code is "AGENT_STALE"
    And the stale remote failure message matches "remote host operation \"http\" failed.*AGENT_STALE"
    And the stale remote failure cause is a RemoteError

  Scenario: API_VIA_REMOTE=true switches apiClient and apiFor to the remote host; REMOTE_API_BASE_URL is the remoteApiClient base
    When I run the nested remote project with API_VIA_REMOTE on and a separate remote base URL
    Then the nested run passed 5 and failed 0

  Scenario: without REMOTE_API_BASE_URL the remoteApiClient uses API_BASE_URL
    When I run the nested remote project without a separate remote base URL
    Then the nested run passed 2, failed 0 and skipped 3

  Scenario: remoteApiClient fails clearly when REMOTE_ENABLED is off
    When I run the nested remote project with the remote host off
    Then the nested run passed 1 and failed 1
    And the nested run summary matches "remoteApiClient needs the remote desktop host, but REMOTE_ENABLED is not true\. Set the REMOTE_\* keys"

  Scenario: API_VIA_REMOTE=true with the remote host disabled fails the apiClient fixture with the same message
    When I run the nested remote project with API_VIA_REMOTE on but the remote host off
    Then the nested run passed 0 and failed 2
    And the nested run summary matches "API_VIA_REMOTE=true needs the remote desktop host, but REMOTE_ENABLED is not true"
