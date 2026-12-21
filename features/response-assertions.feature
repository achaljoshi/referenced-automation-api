@api @regression
Feature: Response assertions
  A GraphQL check needs a real GraphQL response, and errors are reported as errors

  Scenario: A good GraphQL response passes the no-errors check
    When I send the GraphQL query:
      """
      query { me }
      """
    Then the GraphQL response has no errors

  Scenario Outline: A response that is not really GraphQL fails the no-errors check
    When I send the GraphQL query "query { me }" to "<path>"
    Then the GraphQL response fails the no-errors check with a message matching "GraphQL"

    Examples:
      | path              |
      | /graphql-html     |
      | /graphql-empty    |
      | /graphql-no-shape |
      | /graphql-null-data |
      | /graphql-json-502 |

  Scenario: GraphQL errors are still reported as errors
    When I send the GraphQL query:
      """
      query { broken }
      """
    Then the GraphQL response fails the no-errors check with a message matching "GraphQL returned 1 error"
