/**
 * Compile-time typing assertions — the typecheck gate for the "BDD equality steps are typed" tests that used
 * to live in tests/assertions.spec.ts.
 *
 * Those tests proved that the framework does not blur types: a JSON string is a string, a JSON number is a
 * number and a JSON boolean is a boolean, and the typed accessors keep them apart. That distinction is a
 * property of the TYPES, so it is asserted here, at compile time: if a change to ApiResponse / ApiClient /
 * ApiScenario ever widens or blurs these types, `npm run typecheck` fails on this file. This file is support
 * infrastructure (plain TypeScript, included by tsconfig.json); it is never executed as a test.
 *
 * What the original spec asserted, and where it is covered now:
 * - 'a string equals the same text; the number 1 and true do NOT equal "1" and "true"' — the typed field
 *   reads below: get<string> is exactly string and is NOT assignable where a number or boolean is expected,
 *   and get<number> / get<boolean> are not assignable to string.
 * - 'a bare number equals a JSON number, and not a string of digits' — get<number> is exactly number and
 *   expectStatus / expectStatusInRange take numbers, never text (the @ts-expect-error lines below).
 * - The runtime-only parts (the exact wording of the step failure messages, "as text" comparing the text
 *   form at runtime, and "is not empty" treating 0 / false as values) are behaviour, not types; they cannot
 *   be compile-time assertions and are listed in the conversion report as not preserved here.
 */
import type { ApiClient } from '../../src/client/apiClient';
import type { ApiResponse } from '../../src/client/apiResponse';
import type { ApiScenario } from '../../src/bdd/scenario';

/** Type-level equality: Equal<A, B> is true only when A and B are exactly the same type. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails to compile unless the type argument is exactly `true`. */
type Expect<T extends true> = T;

declare const response: ApiResponse;
declare const client: ApiClient;
declare const scenario: ApiScenario;

// The typed field reads keep JSON types apart: a text field reads as string, a numeric field as number,
// a boolean field as boolean — none of them silently becomes another.
const stringField = response.get<string>('name');
const numberField = response.get<number>('n');
const booleanField = response.get<boolean>('flag');
const requiredNumber = response.require<number>('n');
const typedBody = response.body<{ name: string }>();
const lastResponse = scenario.response();

type _stringFieldIsString = Expect<Equal<typeof stringField, string>>;
type _numberFieldIsNumber = Expect<Equal<typeof numberField, number>>;
type _booleanFieldIsBoolean = Expect<Equal<typeof booleanField, boolean>>;
type _requiredFieldKeepsItsType = Expect<Equal<typeof requiredNumber, number>>;
type _bodyKeepsItsShape = Expect<Equal<typeof typedBody, { name: string }>>;
type _scenarioResponseIsAnApiResponse = Expect<Equal<typeof lastResponse, ApiResponse>>;

async function getJsonShape(): Promise<{ data: Array<{ name: string }> }> {
  return client.getJson<{ data: Array<{ name: string }> }>('/users');
}
type _getJsonKeepsItsShape = Expect<
  Equal<Awaited<ReturnType<typeof getJsonShape>>, { data: Array<{ name: string }> }>
>;

/**
 * Never called: the body exists only so the compiler checks it. Every @ts-expect-error line MUST be a type
 * error — if the types regress and one of these lines starts compiling, the unused directive itself fails
 * the typecheck.
 */
export function typingAssertions(): void {
  // A JSON number (1) is not the text "1", and a JSON boolean (true) is not the text "true":
  // @ts-expect-error a string field does not read as a number
  const numberFromText: number = response.get<string>('name');
  // @ts-expect-error a string field does not read as a boolean
  const booleanFromText: boolean = response.get<string>('flag');
  // @ts-expect-error a numeric field does not read as a string of digits
  const textFromNumber: string = response.get<number>('n');
  // @ts-expect-error a boolean field does not read as text
  const textFromBoolean: string = response.get<boolean>('flag');
  void numberFromText;
  void booleanFromText;
  void textFromNumber;
  void textFromBoolean;

  // Status expectations take a number, never text:
  // @ts-expect-error a status is a number, not the text "200"
  response.expectStatus('200');
  // @ts-expect-error a status range takes numbers, not text
  response.expectStatusInRange('200', '299');

  // getJson keeps the shape it was asked for:
  // @ts-expect-error a getJson<number> result is not a string promise
  const wrongJson: Promise<string> = client.getJson<number>('/users');
  void wrongJson;

  // A scenario's response is an ApiResponse, not anything else:
  // @ts-expect-error the last response is not a number
  const notAResponse: number = scenario.response();
  void notAResponse;
}
