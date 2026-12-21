@api @regression
Feature: Curl converter
  parseCurl, the curl file directives and the feature the converter generates from them

  # ---- parseCurl (9 tests in the old spec) ----

  Scenario: Method, url and headers; the method is inferred from the data
    Given the curl command:
      """
      curl 'https://x.test/a' -H 'Accept: application/json' -H "X-Num: 7"
      """
    When I parse the curl command
    Then the parsed method is "GET"
    And the parsed URL is "https://x.test/a"
    And the parsed headers are:
      """
      [{ "name": "Accept", "value": "application/json" }, { "name": "X-Num", "value": "7" }]
      """
    And parsing the command "curl https://x.test -d a=1" gives the method "POST"
    And parsing the command "curl https://x.test -X DELETE" gives the method "DELETE"
    And parsing the command "curl -I https://x.test" gives the method "HEAD"
    And parsing the command "curl -F a=b https://x.test" gives the method "POST"

  Scenario: Quoting: single, double with escapes, ANSI-C, backslashes, attached values, bundled switches
    Given the curl input:
      """
      curl 'it'\''s' "say \"hi\"" $'tab\there\n' a\ b
      """
    When I tokenize the curl input
    Then the tokens are:
      """
      ["curl", "it's", "say \"hi\"", "tab\there\n", "a b"]
      """
    And parsing the command "curl -XPOST -H'X-A: 1' -d'{\"a\":1}' https://x.test" matches:
      """
      { "method": "POST", "url": "https://x.test" }
      """
    And parsing the command "curl -sSL -k https://x.test" matches:
      """
      { "followRedirects": true, "insecure": true, "url": "https://x.test" }
      """
    And the parsed warnings are empty
    And parsing the command "curl --request=PUT --header='A: b' https://x.test" matches:
      """
      { "method": "PUT", "headers": [{ "name": "A", "value": "b" }] }
      """

  Scenario: Data: pieces are joined, -G moves them to the query, --json implies JSON, @file is kept as a file
    Given the curl input:
      """
      unused
      """
    Then parsing the command "curl https://x.test -d a=1 -d b=2" matches:
      """
      { "body": "a=1&b=2" }
      """
    And parsing the command "curl -G https://x.test -d a=1 --data-urlencode 'q=a b&c'" matches:
      """
      { "url": "https://x.test?a=1&q=a%20b%26c" }
      """
    And parsing the command "curl https://x.test --json '{\"a\":1}'" matches:
      """
      { "method": "POST", "json": true, "body": "{\"a\":1}" }
      """
    And parsing the command "curl https://x.test -d @body.json" matches:
      """
      { "bodyFile": "body.json" }
      """
    And parsing the command "curl https://x.test --data-raw '@not-a-file'" matches:
      """
      { "body": "@not-a-file" }
      """

  Scenario: Auth, cookies, user agent, referer, timeout and form uploads
    Given the curl command:
      """
      curl -u ada:secret -b 'a=b' -A 'agent/1' -e https://ref.test -m 2.5 -F 'name=Ada' -F 'f=@/tmp/x.txt;type=text/plain;filename=y.txt' https://x.test
      """
    When I parse the curl command
    Then the parsed result matches:
      """
      { "basicAuth": { "user": "ada", "password": "secret" } }
      """
    And the parsed cookie is "a=b"
    And the parsed timeout is 2.5 seconds
    And the parsed headers are:
      """
      [{ "name": "User-Agent", "value": "agent/1" }, { "name": "Referer", "value": "https://ref.test" }]
      """
    And the parsed form is:
      """
      [{ "name": "name", "value": "Ada" }, { "name": "f", "value": "/tmp/x.txt", "file": true, "mimeType": "text/plain", "fileName": "y.txt" }]
      """
    And parsing the command "curl --oauth2-bearer tok https://x.test" matches:
      """
      { "headers": [{ "name": "Authorization", "value": "Bearer tok" }] }
      """

  Scenario: $VAR and ${VAR} references are kept as placeholders and listed; single quotes keep them literal
    Given the curl command:
      """
      curl "$BASE/users?k=${API_KEY}" -H 'X: $NOT_A_VAR'
      """
    When I parse the curl command
    Then the parsed URL is "${BASE}/users?k=${API_KEY}"
    And the parsed variables are "BASE, API_KEY"
    And the parsed headers are:
      """
      [{ "name": "X", "value": "$NOT_A_VAR" }]
      """

  Scenario: Options that do not change the request are ignored silently; unknown ones are reported
    Given the curl input:
      """
      unused
      """
    Then parsing the command "curl -s -v -i --compressed -o out.txt --retry 3 --connect-timeout 5 https://x.test" matches:
      """
      { "url": "https://x.test" }
      """
    And the parsed warnings are empty
    And parsing the command "curl --frobnicate https://x.test" matches:
      """
      { "url": "https://x.test" }
      """
    And the parsed warnings are "Unsupported curl option --frobnicate was ignored"

  Scenario: Bad input fails with a clear message
    Given the curl input:
      """
      wget https://x.test
      curl -X GET
      curl 'https://x.test
      curl https://x.test -H
      """
    When I try to parse each line of the input as a curl command
    Then the parse error 1 matches "Not a curl command"
    And the parse error 2 matches "no URL"
    And the parse error 3 matches "Unterminated single quote"
    And the parse error 4 matches "-H needs a value"

  Scenario: Chrome's Copy as cURL (cmd) form (caret escapes) is understood
    Given the curl input:
      """
      curl ^"https://x.test/api^" ^
        -H ^"content-type: application/json^" ^
        --data-raw ^"^{^\^"name^\^":^\^"Ada^\^"^}^"
      """
    When I split the curl input into commands
    And I parse command 1 of the split input
    Then the parsed URL is "https://x.test/api"
    And the parsed method is "POST"
    And the parsed body is "{\"name\":\"Ada\"}"

  Scenario: splitCommands joins continuation lines and keeps quoted newlines inside a command
    Given the curl input:
      """
      # note
      curl https://a.test \
        -H 'X: 1'

      curl https://b.test -d '{
        "a": 1
      }'
      """
    When I split the curl input into commands
    Then the command count is 2
    And the parsed body of command 2 is "{\n  \"a\": 1\n}"

  # ---- parseCurlFile directives (3 tests in the old spec) ----

  Scenario: Every directive is read, flows span the commands after them until "# flow: end"
    Given the curl file:
      """
      # a plain comment is ignored
      # name: Create
      # expect: 201
      # expect-json: name = "Ada"
      # expect-json: tags = ["a","b"]
      # expect-json: id
      # expect-header: content-type ~ json
      # expect-header: x-id = 7
      # expect-body-contains: created
      # expect-max-ms: 800
      # schema: schemas/user.json
      # save: userId = data.id
      # tag: smoke regression
      curl -X POST https://x.test/users -d '{}'

      # flow: Onboarding
      curl https://x.test/a
      curl https://x.test/b
      # flow: end
      curl https://x.test/c
      """
    When I parse the curl file
    Then the file problems are empty
    And the file entry count is 4
    And entry 1 directives match:
      """
      { "name": "Create", "expect": "201", "maxMs": 800, "schema": "schemas/user.json", "save": [{ "variable": "userId", "path": "data.id" }], "tags": ["@smoke", "@regression"], "expectBodyContains": ["created"] }
      """
    And entry 1 expect-json is:
      """
      [{ "path": "name", "value": "Ada", "present": false }, { "path": "tags", "value": ["a", "b"], "present": false }, { "path": "id", "present": true }]
      """
    And entry 1 expect-header is:
      """
      [{ "name": "content-type", "value": "json", "contains": true }, { "name": "x-id", "value": "7", "contains": false }]
      """
    And the entry flows are "none, Onboarding, Onboarding, none"
    And the entry lines are "14, 17, 18, 20"

  Scenario: A bad directive or an unreadable command is reported with its line, and reading continues
    Given the curl file:
      """
      # expect: banana
      curl https://ok.test
      # expect-max-ms: -1
      # save: nope
      curl 'unterminated
      """
    When I parse the curl file
    Then the entry URLs are "https://ok.test"
    And the file problems match "line 1: \"# expect: banana\""
    And the file problems match "line 3: \"# expect-max-ms: -1\""
    And the file problems match "line 4: \"# save: nope\""
    And the file problems match "line 5: Unterminated single quote"

  Scenario: A file with no commands is an error naming the file
    Given the curl file:
      """
      # nothing here
      """
    And the converter options:
      | source | empty.curl |
    When I try to convert the curl input
    Then the conversion error matches "No curl commands found in empty.curl"

  # ---- generated features (17 tests in the old spec) ----

  Scenario: The call maps onto the framework steps: verb, path, query, headers, JSON body; the host moves to API_BASE_URL
    Given the curl input:
      """
      curl -X POST 'https://api.test/v1/users?role=admin&role=dev&page=2' -H 'Content-Type: application/json' -H 'X-Trace: t1' -d '{"name":"Ada","n":3,"ok":true,"nested":{"list":[1,"a"]}}'
      """
    When I convert the curl input
    Then the generated feature contains "When I send a POST request to \"/v1/users?role=admin&role=dev&page=2\" with JSON:"
    And the generated feature contains "\"name\": \"Ada\""
    And the generated feature contains "\"n\": 3"
    And the generated feature contains "\"ok\": true"
    And the generated feature contains "\"list\": ["
    And the generated feature contains "I set the header \"X-Trace\" to \"t1\""
    And the generated feature does not contain "I set the header \"Content-Type\""
    And the generated origins are "https://api.test"
    And the conversion warnings are empty
    And the generated feature contains "API_BASE_URL"

  Scenario: Credentials are NEVER written into the feature: they come from the environment
    Given the curl input:
      """
      curl https://api.test/a -H 'Authorization: Bearer sk-live-123'
      curl https://api.test/b -u ada:basic-pass
      curl https://api.test/c -H 'X-API-Key: key-abc'
      curl https://api.test/d -b 'sid=cookie-secret'
      curl https://api.test/e?access_token=tok-xyz -d '{"user":"ada","password":"hunter2","profile":{"apiKey":"nested-secret"}}' -H 'Content-Type: application/json'
      """
    When I convert the curl input
    Then the generated feature does not contain "sk-live-123"
    And the generated feature does not contain "hunter2"
    And the generated feature does not contain "basic-pass"
    And the generated feature does not contain "cookie-secret"
    And the generated feature does not contain "key-abc"
    And the generated feature does not contain "tok-xyz"
    And the generated feature does not contain "nested-secret"
    And the generated feature contains "Given I am authenticated with the bearer token \"{{env:API_TOKEN}}\""
    And the generated feature contains "Given I am authenticated as \"{{env:API_USER}}\" with the password \"{{env:API_PASSWORD}}\""
    And the generated feature contains "Given I use the API key \"{{env:API_KEY}}\" in the header \"X-API-Key\""
    And the generated feature contains "Given I set the header \"Cookie\" to \"{{env:API_COOKIE}}\""
    And the generated feature contains "\"password\": \"{{env:API_PASSWORD}}\""
    And the generated feature contains "\"apiKey\": \"{{env:API_KEY}}\""
    And the generated feature contains "access_token={{env:API_ACCESS_TOKEN}}"
    And the conversion env vars include "API_TOKEN, API_USER, API_PASSWORD, API_KEY, API_COOKIE, API_ACCESS_TOKEN"

  Scenario: A Basic Authorization header is decoded into Basic auth with env vars - the base64 is not kept either
    Given the curl input:
      """
      curl https://api.test/a -H 'Authorization: Basic YWRhOmxvdmVsYWNl'
      """
    When I convert the curl input
    Then the generated feature does not contain "YWRhOmxvdmVsYWNl"
    And the generated feature contains "Given I am authenticated as \"{{env:API_USER}}\" with the password \"{{env:API_PASSWORD}}\""
    And the conversion warnings match "set API_USER and API_PASSWORD"

  Scenario: --param names more values that must come from the environment
    Given the curl input:
      """
      curl https://api.test/a -H 'X-Tenant: acme-prod' -d '{"accountNumber":"12345678"}' -H 'Content-Type: application/json'
      """
    And the converter options:
      | params | [{"pattern": "tenant", "envVar": "TENANT"}, {"pattern": "^accountNumber$", "envVar": "ACCOUNT"}] |
    When I convert the curl input
    Then the generated feature contains "Given I set the header \"X-Tenant\" to \"{{env:TENANT}}\""
    And the generated feature contains "\"accountNumber\": \"{{env:ACCOUNT}}\""
    And the generated feature does not contain "acme-prod"
    And the generated feature does not contain "12345678"

  Scenario: "# secret: inline" writes deliberately fake credentials into the feature
    Given the curl input:
      """
      # secret: inline
      curl https://api.test/a -H 'Authorization: Bearer not-a-real-token'
      """
    When I convert the curl input
    Then the generated feature contains "Given I am authenticated with the bearer token \"not-a-real-token\""
    And the generated feature does not contain "{{env:"

  Scenario: Shell variables become environment placeholders, including inside bodies and URLs
    Given the curl input:
      """
      curl "https://api.test/users/$USER_ID" -H "X-Region: $REGION" -d "{\"id\":\"$USER_ID\"}" -H 'Content-Type: application/json'
      """
    When I convert the curl input
    Then the generated feature contains "\"/users/{{env:USER_ID}}\""
    And the generated feature contains "Given I set the header \"X-Region\" to \"{{env:REGION}}\""
    And the generated feature contains "\"id\": \"{{env:USER_ID}}\""
    And the conversion env vars are "REGION, USER_ID"

  Scenario: Bodies: form fields, repeated form names, XML, raw text, JSON-without-header (warned), files
    Given the curl input:
      """
      curl https://api.test/f -d 'a=1&b=two%20words'
      """
    When I convert the curl input
    Then the generated feature contains "| a | 1 |"
    And the generated feature contains "| b | two words |"
    Given the curl input:
      """
      curl https://api.test/f -d 'a=1&a=2'
      """
    When I convert the curl input
    Then the generated feature contains "with the raw body \"a=1&a=2\""
    And the conversion warnings match "repeats a field name"
    Given the curl input:
      """
      curl https://api.test/x -H 'Content-Type: application/xml' -d '<a/>'
      """
    When I convert the curl input
    Then the generated feature contains "with XML:"
    And the generated feature contains "<a/>"
    Given the curl input:
      """
      curl https://api.test/x -H 'Content-Type: application/soap+xml' -d '<a/>'
      """
    When I convert the curl input
    Then the generated feature contains "Given I set the header \"Content-Type\" to \"application/soap+xml\""
    Given the curl input:
      """
      curl https://api.test/t -H 'Content-Type: text/plain' -d 'hello'
      """
    When I convert the curl input
    Then the generated feature contains "with the raw body \"hello\""
    Given the curl input:
      """
      curl https://api.test/j -d '{"a":1}'
      """
    When I convert the curl input
    Then the generated feature contains "with JSON:"
    And the conversion warnings match "looks like JSON but the command has no JSON Content-Type"
    Given the curl input:
      """
      curl https://api.test/j -H 'Content-Type: application/json' -d @payload.json
      """
    When I convert the curl input
    Then the conversion warnings match "no BDD step sends a body from a file"
    Given the curl input:
      """
      curl https://api.test/u -F 'a=b' -F 'f=@./x.bin;type=application/zip'
      """
    When I convert the curl input
    Then the generated feature contains "When I upload the file \"./x.bin\" as \"f\" to \"/u\""
    And the conversion warnings match "cannot be expressed by the BDD upload step"

  Scenario: Browser noise headers are dropped (and said so); --keep-all-headers keeps them
    Given the curl input:
      """
      curl https://api.test/a -H 'accept: application/json' -H 'user-agent: Mozilla' -H 'sec-fetch-mode: cors' -H 'accept-language: en' -H 'x-keep: yes'
      """
    When I convert the curl input
    Then the generated feature contains "Given I set the header \"accept\" to \"application/json\""
    And the generated feature contains "I set the header \"x-keep\" to \"yes\""
    And the generated feature does not contain "Mozilla"
    And the conversion warnings match "Dropped 3 header"
    Given the curl input:
      """
      curl https://api.test/a -H 'accept: application/json' -H 'user-agent: Mozilla' -H 'sec-fetch-mode: cors' -H 'accept-language: en' -H 'x-keep: yes'
      """
    And the converter options:
      | keepAllHeaders | true |
    When I convert the curl input
    Then the generated feature contains "Mozilla"

  Scenario: Redirects: -L follows, otherwise a GET is not followed like curl; --follow-redirects overrides
    Given the curl input:
      """
      curl -L https://api.test/a
      """
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"/a\""
    And the generated feature does not contain "without following redirects"
    Given the curl input:
      """
      curl https://api.test/a
      """
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"/a\" without following redirects"
    Given the curl input:
      """
      curl https://api.test/a
      """
    And the converter options:
      | followRedirects | true |
    When I convert the curl input
    Then the generated feature does not contain "without following redirects"

  Scenario: Timeout, insecure TLS, unusual methods and path braces are carried or flagged
    Given the curl input:
      """
      curl -k -m 3 -X PROPFIND 'https://api.test/a/{id}'
      """
    When I convert the curl input
    Then the generated feature contains "When I send a PROPFIND request to \"/a/{id}\""
    And the conversion warnings match "no per-request timeout"
    And the conversion warnings match "IGNORE_HTTPS_ERRORS"
    And the conversion warnings match "not one of the ApiClient's verbs"
    And the conversion warnings match "path contains \{name\}"

  Scenario: More than one host keeps full URLs (API_BASE_URL cannot stand for both); --keep-host forces it
    Given the curl input:
      """
      curl https://one.test/a
      curl https://two.test/b
      """
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"https://one.test/a\""
    And the generated feature contains "When I send a GET request to \"https://two.test/b\""
    And the conversion warnings match "2 different hosts"
    Given the curl input:
      """
      curl https://one.test/a
      """
    And the converter options:
      | keepHost | true |
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"https://one.test/a\""
    Given the curl input:
      """
      curl localhost:3000/a
      """
    When I convert the curl input
    Then the generated origins are "http://localhost:3000"

  Scenario: Assertions from directives: status forms, json, header, body, timing, schema, default 2xx
    Given the curl input:
      """
      # expect: 201
      # expect-json: a.b = 1
      # expect-json: list = [1,2]
      # expect-json: flag = true
      # expect-json: gone = null
      # expect-json: present
      # expect-header: etag ~ W/
      # expect-body-contains: ok
      # expect-max-ms: 250
      # schema: s.json
      curl https://api.test/a
      # expect: 200,204
      curl https://api.test/b
      # expect: 4xx
      curl https://api.test/c
      # expect: 2xx
      curl https://api.test/d
      curl https://api.test/e
      """
    When I convert the curl input
    Then the generated feature contains "Then the response status is 201"
    And the generated feature contains "And the response field \"a.b\" equals 1"
    And the generated feature contains "\"list\": ["
    And the generated feature contains "And the response field \"flag\" is true"
    And the generated feature contains "And the response field \"present\" exists"
    And the generated feature contains "And the response header \"etag\" contains \"W/\""
    And the generated feature contains "And the response body contains \"ok\""
    And the generated feature contains "And the response time is under 250 ms"
    And the generated feature contains "And the response matches the JSON schema \"s.json\""
    And the generated feature contains "Then the response status is one of \"200, 204\""
    And the generated feature contains "Then the response status is between 400 and 499"
    And the generated feature contains "Then the response is successful"
    And the conversion warnings match "expected JSON null"

  Scenario: Flows: saved values flow into later commands; unknown names are flagged; save outside a flow is ignored; titles stay unique
    Given the curl input:
      """
      # flow: Onboarding
      # name: Create
      # save: id = data.id
      curl -X POST https://api.test/users
      # name: Read
      curl "https://api.test/users/{{id}}?x={{nope}}"
      # flow: end
      # save: ignored = a
      curl https://api.test/same
      curl https://api.test/same
      """
    When I convert the curl input
    Then the generated scenario count is 3
    And the generated feature contains "And I remember the response field \"data.id\" as \"id\""
    And the generated feature contains "\"/users/{{id}}?x={{nope}}\""
    And the generated feature contains "When I send a GET request to \"/same\""
    And the conversion warnings match "\{\{nope\}\} is not a variable saved by an earlier"
    And the conversion warnings match "\"# save: ignored\" above the command on line 9 was ignored"
    And the generated feature contains "Scenario: GET /same"
    And the generated feature matches "Scenario: GET /same \(line 10\)"

  Scenario: --flow makes everything one scenario; skip becomes @skip; tags and the title are applied
    Given the curl input:
      """
      # tag: smoke
      # skip: later
      curl https://api.test/a
      curl https://api.test/b
      """
    And the converter options:
      | singleFlow | true |
      | title | My API |
      | tag | @contract |
      | testImport | ./base |
      | apiImport | ./framework |
    When I convert the curl input
    Then the generated scenario count is 1
    And the generated feature contains "Feature: My API"
    And the generated feature contains "@contract @smoke @skip"
    And the generated feature contains "Scenario: My API"
    And the generated feature does not contain "./framework"
    And the generated feature does not contain "./base"

  Scenario: Titles and strings with quotes, backslashes and template markers are escaped
    Given the curl input:
      """
      # name: it's `odd`
      curl https://api.test/a -H 'X-T: a\b ${notvar} `tick`' -d '{"s":"it'\''s"}'
      """
    When I convert the curl input
    Then the generated feature contains "Scenario: it's `odd`"
    And the generated feature contains "Given I set the header \"X-T\" to \"a\\b ${notvar} `tick`\""
    And the generated feature contains "\"s\": \"it's\""

  Scenario: toCurl output is read back by parseCurl to the same request (round trip)
    Given the curl input:
      """
      unused
      """
    When I round-trip the request through toCurl and parseCurl:
      """
      { "method": "POST", "url": "https://x.test/a?b=1", "headers": { "Accept": "application/json", "X-N": "it's" }, "body": "{\"a\":\"it's\"}" }
      """
    Then the parsed result matches:
      """
      { "method": "POST", "url": "https://x.test/a?b=1", "body": "{\"a\":\"it's\"}" }
      """
    And the parsed headers are:
      """
      [{ "name": "Accept", "value": "application/json" }, { "name": "X-N", "value": "it's" }]
      """

  Scenario: The committed generated example is exactly what the converter produces from curl/examples.curl
    Given the curl input:
      """
      unused
      """
    When I convert the committed examples file
    Then the committed generated feature matches what the converter produces for the examples file

  # ---- values live in the scenarios (the old CONSTANTS / ENDPOINTS tests, 7, in feature form) ----

  Scenario: The feature starts with the header comment, then the Feature line, then the scenarios with their values in them
    Given the curl file:
      """
      # name: Create a user
      # expect: 201
      # expect-json: name = Ada
      # expect-header: content-type ~ json
      # expect-body-contains: created
      # expect-max-ms: 800
      curl -X POST 'https://api.test/users?notify=true&tag=a&tag=b' -H 'Content-Type: application/json' -H 'X-Trace: t1' -H 'X-Session-Token: tok-9' -H 'X-Api-Key: key-1' -d '{"name":"Ada","password":"hunter2","roles":["admin"]}'

      # name: Read it back
      # expect: 200,204
      curl 'https://api.test/users'

      # name: Gone
      # expect: 4xx
      curl -X DELETE 'https://api.test/users/9'

      # flow: Chain
      # name: Find
      # save: id = data[0].id
      curl 'https://api.test/users'
      # name: Read one
      curl 'https://api.test/users/{{id}}' -H 'X-Trace: t2'
      """
    When I convert the curl input
    Then the generated feature starts with the header, then the Feature line
    And the generated feature does not contain "CONSTANTS"
    And the generated feature does not contain "ENDPOINTS"
    And the generated scenario count is 4
    And the generated feature contains "When I send a POST request to \"/users?notify=true&tag=a&tag=b\" with JSON:"

  Scenario: What each command sends and expects is written in its scenario, under the command's name
    Given the curl file:
      """
      # name: Create a user
      # expect: 201
      # expect-json: name = Ada
      # expect-header: content-type ~ json
      # expect-body-contains: created
      # expect-max-ms: 800
      curl -X POST 'https://api.test/users?notify=true&tag=a&tag=b' -H 'Content-Type: application/json' -H 'X-Trace: t1' -H 'X-Session-Token: tok-9' -H 'X-Api-Key: key-1' -d '{"name":"Ada","password":"hunter2","roles":["admin"]}'

      # name: Read it back
      # expect: 200,204
      curl 'https://api.test/users'

      # name: Gone
      # expect: 4xx
      curl -X DELETE 'https://api.test/users/9'
      """
    When I convert the curl input
    Then the generated feature contains "Scenario: Create a user"
    And the generated feature contains "I set the header \"X-Trace\" to \"t1\""
    And the generated feature contains "\"name\": \"Ada\""
    And the generated feature contains "\"admin\""
    And the generated feature contains "Then the response status is 201"
    And the generated feature contains "And the response field \"name\" equals \"Ada\""
    And the generated feature contains "And the response header \"content-type\" contains \"json\""
    And the generated feature contains "And the response body contains \"created\""
    And the generated feature contains "And the response time is under 800 ms"
    And the generated feature contains "Then the response status is one of \"200, 204\""
    And the generated feature contains "Then the response status is between 400 and 499"

  Scenario: Secrets are environment placeholders - never values - in the scenarios
    Given the curl file:
      """
      # name: Create a user
      curl -X POST 'https://api.test/users' -H 'Content-Type: application/json' -H 'X-Session-Token: tok-9' -H 'X-Api-Key: key-1' -d '{"name":"Ada","password":"hunter2"}'
      """
    When I convert the curl input
    Then the generated feature does not contain "hunter2"
    And the generated feature does not contain "key-1"
    And the generated feature does not contain "tok-9"
    And the generated feature contains "\"password\": \"{{env:API_PASSWORD}}\""
    And the generated feature contains "I set the header \"X-Session-Token\" to \"{{env:API_X_SESSION_TOKEN}}\""
    And the generated feature contains "Given I use the API key \"{{env:API_KEY}}\" in the header \"X-Api-Key\""

  Scenario: Paths are written in the send steps, however often they are called; the host stays out (API_BASE_URL)
    Given the curl file:
      """
      curl 'https://api.test/users'
      curl -X DELETE 'https://api.test/users/9'
      curl 'https://api.test/users'
      """
    When I convert the curl input
    Then the generated feature contains "\"/users\""
    And the generated feature contains "\"/users/9\""
    And the generated feature does not contain "https://api.test/users"

  Scenario: What only exists while a flow runs is in the scenario: a path built from a saved value
    Given the curl file:
      """
      # flow: Chain
      # name: Find
      # save: id = data[0].id
      curl 'https://api.test/users'
      # name: Read one
      curl 'https://api.test/users/{{id}}' -H 'X-Trace: t2'
      """
    When I convert the curl input
    Then the generated feature contains "And I remember the response field \"data[0].id\" as \"id\""
    And the generated feature contains "\"/users/{{id}}\""

  Scenario: --inline changes nothing in feature output: values are always in the scenarios
    Given the curl file:
      """
      # name: Create a user
      # expect: 201
      curl -X POST 'https://api.test/users' -H 'Content-Type: application/json' -d '{"name":"Ada"}'
      """
    When I convert the curl input
    Then the generated feature does not contain "CONSTANTS"
    And the generated feature contains "When I send a POST request to \"/users\" with JSON:"
    And the generated feature contains "Then the response status is 201"
    Given the curl file:
      """
      # name: Create a user
      # expect: 201
      curl -X POST 'https://api.test/users' -H 'Content-Type: application/json' -d '{"name":"Ada"}'
      """
    And the converter options:
      | inline | true |
    When I convert the curl input
    Then the generated feature does not contain "CONSTANTS"
    And the generated feature contains "When I send a POST request to \"/users\" with JSON:"
    And the generated feature contains "Then the response status is 201"

  Scenario: Two commands with the same title get unique scenario titles (numbered keys in the old spec output)
    Given the curl file:
      """
      # name: Basic auth (credentials come from API_USER)
      # expect-json: ok = true
      curl -u a:b https://api.test/x
      # name: Basic auth
      # expect-json: ok = true
      curl -u a:b https://api.test/y
      """
    When I convert the curl input
    Then the generated feature contains "Scenario: Basic auth (credentials come from API_USER)"
    And the generated feature matches "Scenario: Basic auth\n"

  # ---- the api-curl-to-playwright command (3 tests in the old spec) ----

  Scenario: The CLI writes a feature file, reports what to set, and exits 0
    Given a temporary directory
    And the temporary file "orders.curl" contains:
      """
      # name: List
      curl https://api.test/orders -H 'Authorization: Bearer abc'
      """
    When I run the CLI with arguments "{dir}/orders.curl --out {dir}/out"
    Then the CLI exit code is 0
    And the CLI stderr contains "wrote"
    And the CLI stderr contains "API_TOKEN"
    And the CLI stderr contains "API_BASE_URL should be https://api.test"
    And the written temporary file "out/orders.feature" contains "Scenario: List"
    And the written temporary file "out/orders.feature" does not contain "abc"

  Scenario: The CLI: --stdout, standard input and a folder of files
    Given a temporary directory
    And the CLI standard input is "curl https://api.test/a\n"
    When I run the CLI with arguments "- --stdout"
    Then the CLI exit code is 0
    And the CLI stdout contains "Scenario: GET /a"
    And the CLI stdout contains "When I send a GET request to \"/a\" without following redirects"
    When I run the CLI with arguments "- --stdout --inline"
    Then the CLI stdout contains "When I send a GET request to \"/a\" without following redirects"
    Given the temporary file "a.curl" contains "curl https://api.test/a\n"
    And the temporary file "b.sh" contains "curl https://api.test/b\n"
    And the temporary file "ignored.md" contains "curl https://api.test/c\n"
    When I run the CLI with arguments "{dir} --out {dir}/out"
    Then the CLI exit code is 0
    And the temporary folder "out" contains exactly "a.feature, b.feature"

  Scenario: The CLI: --strict fails when something could not be converted exactly; usage errors say what is wrong
    Given a temporary directory
    And the CLI standard input is "curl --frobnicate https://api.test/a\n"
    When I run the CLI with arguments "- --stdout --strict"
    Then the CLI exit code is 1
    And the CLI stderr contains "--strict"
    When I run the CLI with arguments ""
    Then the CLI stderr contains "Give a curl file"
    When I run the CLI with arguments "x.curl --nope"
    Then the CLI stderr contains "Unknown option --nope"
    When I run the CLI with arguments "x.curl --param broken"
    Then the CLI stderr contains "--param needs <name-regex>=<ENV_VAR>"
    When I run the CLI with arguments "/no/such/file.curl"
    Then the CLI exit code is 1
    When I run the CLI with arguments "--help"
    Then the CLI stdout contains "api-curl-to-playwright"
    Given the CLI standard input is "# nothing\n"
    When I run the CLI with arguments "- --stdout"
    Then the CLI stderr contains "No curl commands found"

  # ---- more secrets are kept out of the generated feature (7 tests in the old spec) ----

  Scenario: pwd, passwd, pin, otp, client_secret, x-api-key and cookie values come from the environment
    Given the curl input:
      """
      curl https://api.test/a -d '{"pwd":"pwd-1","passwd":"passwd-2","pin":"4321","user_otp":"998877","credential":"creds-6","shipping":"keep-me"}' -H 'Content-Type: application/json'
      curl https://api.test/b -d 'client_secret=cs-secret-3&otp=998877&mapping=keep-me-too'
      curl https://api.test/c -H 'X-Api-Key: xk-4' -H 'Set-Cookie: theme=secret-5' -H 'X-Pin: 4321'
      """
    When I convert the curl input
    Then the generated feature does not contain "pwd-1"
    And the generated feature does not contain "passwd-2"
    And the generated feature does not contain "4321"
    And the generated feature does not contain "998877"
    And the generated feature does not contain "cs-secret-3"
    And the generated feature does not contain "xk-4"
    And the generated feature does not contain "theme=secret-5"
    And the generated feature does not contain "creds-6"
    And the generated feature contains "\"pwd\": \"{{env:API_PWD}}\""
    And the generated feature contains "\"passwd\": \"{{env:API_PASSWD}}\""
    And the generated feature contains "\"pin\": \"{{env:API_PIN}}\""
    And the generated feature contains "\"user_otp\": \"{{env:API_USER_OTP}}\""
    And the generated feature contains "| client_secret | {{env:API_CLIENT_SECRET}} |"
    And the generated feature contains "I set the header \"Set-Cookie\" to \"{{env:API_SET_COOKIE}}\""
    And the generated feature contains "\"shipping\": \"keep-me\""
    And the generated feature contains "| mapping | keep-me-too |"
    And the conversion env vars include "API_PWD, API_PIN, API_USER_OTP, API_CLIENT_SECRET"

  Scenario: XML bodies: the text of Password, Secret and Token elements (prefixed too) and secret attributes come from the environment
    Given the curl input:
      """
      curl https://api.test/soap -H 'Content-Type: text/xml' -d '<soap:Envelope><soap:Body><Login><User>ada</User><Password>xml-pass-1</Password><ns:ClientSecret>xml-secret-2</ns:ClientSecret><Token>xml-token-3</Token><Card pin="7788">x</Card></Login></soap:Body></soap:Envelope>'
      """
    When I convert the curl input
    Then the generated feature does not contain "xml-pass-1"
    And the generated feature does not contain "xml-secret-2"
    And the generated feature does not contain "xml-token-3"
    And the generated feature does not contain "7788"
    And the generated feature contains "<User>ada</User>"
    And the generated feature contains "{{env:API_PASSWORD}}"
    And the generated feature contains "{{env:API_CLIENT_SECRET}}"
    And the generated feature contains "{{env:API_TOKEN}}"
    And the generated feature contains "{{env:API_PIN}}"
    And the conversion env vars include "API_PASSWORD, API_CLIENT_SECRET, API_TOKEN, API_PIN"

  Scenario: A raw body that looks like XML is treated the same; "# secret: inline" keeps it as written
    Given the curl input:
      """
      curl https://api.test/x -d '<a><Password>p4ss</Password></a>'
      """
    When I convert the curl input
    Then the generated feature does not contain "p4ss"
    Given the curl input:
      """
      # secret: inline
      curl https://api.test/x -H 'Content-Type: text/xml' -d '<a><Password>p4ss</Password></a>'
      """
    When I convert the curl input
    Then the generated feature contains "p4ss"

  Scenario: A token in the URL path is read from the environment
    Given the curl input:
      """
      curl https://api.test/reset/9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a
      curl https://api.test/users/42/orders/7
      curl https://api.test/session/token/abc1234567/x
      """
    When I convert the curl input
    Then the generated feature does not contain "9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a"
    And the generated feature does not contain "abc1234567"
    And the generated feature contains "\"/reset/{{env:API_RESET_TOKEN}}\""
    And the generated feature contains "\"/session/token/{{env:API_TOKEN_TOKEN}}/x\""
    And the generated feature contains "\"/users/42/orders/7\""
    And the conversion env vars include "API_RESET_TOKEN"
    And the conversion warnings match "URL path segment looks like a token"

  Scenario: A full URL (several hosts, or --keep-host) is sent as a full URL, as the steps allow
    Given the curl input:
      """
      curl https://one.test/a
      curl https://two.test/b
      """
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"https://one.test/a\""
    Given the curl input:
      """
      curl https://one.test/a
      """
    And the converter options:
      | keepHost | true |
    When I convert the curl input
    Then the generated feature contains "When I send a GET request to \"https://one.test/a\""
    Given the curl input:
      """
      curl https://one.test/a
      """
    When I convert the curl input
    Then the generated feature does not contain "https://one.test/a"

  Scenario: The generated header says what is true: recognised secrets are read from the environment, the rest is written
    Given the curl input:
      """
      curl https://api.test/a -H 'Authorization: Bearer abc'
      """
    When I convert the curl input
    Then the generated feature contains "Values recognised as secrets are read from the environment"
    And the generated feature contains "review this file before committing it"
    And the generated feature does not contain "Secrets are never written"

  Scenario: The projectDir option is accepted; feature output carries no env-loading code of its own
    Given the curl input:
      """
      curl https://api.test/a -H 'Authorization: Bearer abc'
      """
    And the converter options:
      | projectDir | ../.. |
    When I convert the curl input
    Then the generated feature contains "{{env:API_TOKEN}}"
    And the generated feature does not contain "loadEnv"
    Given the curl input:
      """
      curl https://api.test/a -H 'Authorization: Bearer abc'
      """
    When I convert the curl input
    Then the generated feature contains "{{env:API_TOKEN}}"
    And the generated feature does not contain "loadEnv"

  # ---- the command does not overwrite a file unless told to (3 tests in the old spec) ----

  Scenario: An existing feature is refused (exit 1, a clear message, file untouched) until --force
    Given a temporary directory
    And the temporary file "a.curl" contains "curl https://api.test/a\n"
    When I run the CLI with arguments "{dir}/a.curl --out {dir}/out"
    Then the CLI exit code is 0
    Given the temporary file "out/a.feature" contains "// my edits\n"
    When I run the CLI with arguments "{dir}/a.curl --out {dir}/out"
    Then the CLI exit code is 1
    And the CLI stderr contains "Not overwriting"
    And the CLI stderr contains "--force"
    And the written temporary file "out/a.feature" contains "// my edits"
    When I run the CLI with arguments "{dir}/a.curl --out {dir}/out --force"
    Then the CLI exit code is 0
    And the written temporary file "out/a.feature" contains "Scenario: GET /a"

  Scenario: With several inputs nothing is written if any target exists
    Given a temporary directory
    And the temporary file "a.curl" contains "curl https://api.test/a\n"
    And the temporary file "b.curl" contains "curl https://api.test/b\n"
    And the temporary file "out/b.feature" contains "// mine\n"
    When I run the CLI with arguments "{dir} --out {dir}/out"
    Then the CLI exit code is 1
    And the temporary folder "out" contains exactly "b.feature"

  Scenario: The written feature carries no project-path env code, inside a project or outside one
    Given a temporary directory
    And an output path inside this repo
    And the temporary file "a.curl" contains "curl https://api.test/a -H 'Authorization: Bearer abc'\n"
    When I run the CLI with arguments "{dir}/a.curl --out {repoOut}"
    Then the CLI exit code is 0
    And the repo output file "a.feature" contains "{{env:API_TOKEN}}"
    And the repo output file "a.feature" does not contain "loadEnv"
    When I run the CLI with arguments "{dir}/a.curl --out {dir}/out"
    Then the CLI exit code is 0
    And the written temporary file "out/a.feature" contains "{{env:API_TOKEN}}"
    And the written temporary file "out/a.feature" does not contain "loadEnv"

  # ---- generated features are EXECUTED, not just read (2 tests in the old spec) ----

  Scenario: Secrets in JSON, XML, headers, cookies and the URL path are sent from the environment and the checks pass
    Given the curl input:
      """
      # name: JSON secrets
      # expect: 201
      # expect-json: pwd = json-pwd-value
      # expect-json: pin = p4321z
      curl -X POST http://x.test/users -H 'Content-Type: application/json' -d '{"name":"Ada","pwd":"json-pwd-value","pin":"p4321z","otp":"998877"}'

      # name: XML secret
      # expect-body-contains: xml-pass-value
      curl -X POST http://x.test/xml-echo -H 'Content-Type: application/xml' -d '<Login><User>ada</User><Password>xml-pass-value</Password></Login>'

      # name: header and cookie secrets
      # expect-json: headers.x-otp = otp-header-value
      # expect-json: headers.cookie = theme=cookie-secret-value
      curl http://x.test/headers-echo -H 'X-Otp: otp-header-value' -H 'Cookie: theme=cookie-secret-value'

      # name: path token
      # expect-json: reset = true
      curl http://x.test/reset/9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a
      """
    When I convert the curl input
    And I execute the generated feature against the test server with environment:
      | API_PWD | json-pwd-value |
      | API_PIN | p4321z |
      | API_OTP | 998877 |
      | API_PASSWORD | xml-pass-value |
      | API_X_OTP | otp-header-value |
      | API_COOKIE | theme=cookie-secret-value |
      | API_RESET_TOKEN | 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a |
    Then the generated run passes 4 scenarios and fails 0
    And the generated feature sends no value "json-pwd-value"
    And the generated feature sends no value "p4321z"
    And the generated feature sends no value "998877"
    And the generated feature sends no value "xml-pass-value"
    And the generated feature sends no value "otp-header-value"
    And the generated feature sends no value "cookie-secret-value"
    And the generated feature sends no value "9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a"

  Scenario: A secret that is not provided fails the generated scenario naming the variable
    Given the curl input:
      """
      curl -X POST http://x.test/users -H 'Content-Type: application/json' -d '{"pwd":"p"}'
      """
    When I convert the curl input
    And I execute the generated feature against the test server with environment:
      | API_PWD | <unset> |
    Then the generated run passes 0 scenarios and fails 1
    And the generated run output contains "API_PWD"
