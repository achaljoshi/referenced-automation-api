@api @regression
Feature: Framework compliance
  The configuration reference and the Windows documentation agree with the code (the old envDocs and windowsDocs guards)

  # ---- configuration reference: .env.example, README table and the code agree (10 tests in the old envDocs spec) ----

  Scenario: Discovery is not vacuous: every source yields keys, and the known ones are found
    Given the repository files as committed
    Then the configuration discovery is not vacuous

  Scenario: (a) every variable this repo reads is documented in .env.example
    Given the repository files as committed
    Then every variable this repo reads is documented in .env.example

  Scenario: (b) every variable the shared utils code reads on this repo's behalf is documented in .env.example
    Given the repository files as committed
    Then every variable the shared utils code reads on this repo behalf is documented in .env.example

  Scenario: (c) .env.example documents nothing that nothing reads
    Given the repository files as committed
    Then .env.example documents nothing that nothing reads

  Scenario: A derived name in PASS_THROUGH is produced by the curl converter (the rule behind it is real)
    Given the repository files as committed
    Then a derived name in PASS_THROUGH is produced by the curl converter

  Scenario: (d) every variable block has a purpose, Read from, Values, Default, Required, Secret and an Example for itself
    Given the repository files as committed
    Then every variable block in .env.example is complete

  Scenario: (e) the README Configuration reference table lists exactly the variables of .env.example, with the same Secret marks
    Given the repository files as committed
    Then the README configuration table matches .env.example exactly

  Scenario: (f) .env.local.example has an entry for every Secret: YES key, only placeholders, nothing else
    Given the repository files as committed
    Then .env.local.example holds only secret placeholders and the gitignore rules hold

  Scenario: (g) the dotenv quoting TIP appears exactly once in .env.example
    Given the repository files as committed
    Then the dotenv quoting TIP appears exactly once in .env.example

  Scenario: The committed .env files hold no secret key and only documented keys
    Given the repository files as committed
    Then the committed env files hold no secret key and only documented keys

  # ---- configuration reference negative controls (7 tests in the old envDocs spec) ----

  Scenario: Negative control (a): a key the code reads but the example lacks is reported; comments and look-alikes are not reads
    Given the repository files as committed
    Then the code-reads negative control reports exactly the synthetic keys

  Scenario: Negative control: scripts and pipeline reads are found, a script's own variables, comments and builtins are not
    Given the repository files as committed
    Then the script and feature reads negative control reports exactly the synthetic keys

  Scenario: Negative control (c): a documented key that nothing reads is reported, unless it is read by shared code or listed with a reason
    Given the repository files as committed
    Then the documented-but-unread negative control reports the synthetic key

  Scenario: Negative control (d): a block missing a metadata line is reported, and Secret / Required are read from the Default line
    Given the repository files as committed
    Then the metadata negative control reports each removed line

  Scenario: Negative control (e): a name or a Secret mark that differs between the README table and the example is reported
    Given the repository files as committed
    Then the table-difference negative control reports synthetic mismatches

  Scenario: Negative control (f): a secret without a template entry, a plain key and a real-looking value are reported
    Given the repository files as committed
    Then the local-example negative control reports synthetic problems

  Scenario: Negative control (g): the TIP count is exact: the check would see a second copy
    Given the repository files as committed
    Then the TIP-count negative control counts a second copy

  # ---- working inside the repo on Windows (8 tests in the old windowsDocs spec) ----

  Scenario: package.json: curl-to-tests runs the converter, and every bin has an npm script that runs it
    Given the repository files as committed
    Then package.json runs every bin through an npm script

  Scenario: No document shows npx of an own bin unless it says the form is for a project that depends on this package
    Given the repository files as committed
    Then no document shows npx of an own bin without saying where it works

  Scenario: README has a "Windows first run" section with the install, build, test and the common first errors
    Given the repository files as committed
    Then the README has the Windows first run section with the promised contents

  Scenario: The clean script is the Windows-safe one that the first-run table promises
    Given the repository files as committed
    Then the clean script is the Windows-safe one

  Scenario: No document selects a Playwright test file with a backslash path
    Given the repository files as committed
    Then no document selects a Playwright test file with a backslash path

  Scenario: README and docs: every bash-only example has a PowerShell form next to it
    Given the repository files as committed
    Then every bash-only example in the README and docs has a PowerShell form next to it

  Scenario: The setup scripts tell people to type the PowerShell form and show the registry in PowerShell form
    Given the repository files as committed
    Then the setup scripts show the PowerShell forms

  Scenario: npm run curl-to-tests -- --help starts the converter from the repo root
    Given the repository files as committed
    Then the converter starts through its npm script

  # ---- Windows docs negative controls (5 tests in the old windowsDocs spec) ----

  Scenario: Negative control: npx of an own bin is flagged without an explanation, accepted with one close above, flagged when it is too far above
    Given the repository files as committed
    Then the npx-of-own-bin negative control flags and accepts the synthetic lines

  Scenario: Negative control: a backslash test path after playwright test is flagged; forward slashes, titles and other lines are not
    Given the repository files as committed
    Then the backslash-path negative control flags and accepts the synthetic lines

  Scenario: Negative control: a bash-only example is flagged without a PowerShell twin and accepted with one
    Given the repository files as committed
    Then the POSIX-only negative control flags and accepts the synthetic lines

  Scenario: Negative control: a cmd-only script invocation is flagged; the dot-slash form, call lines and cmd.exe notes are not
    Given the repository files as committed
    Then the cmd-only negative control flags and accepts the synthetic lines

  Scenario: Negative control: the bin-to-script rule detects a bin without an alias
    Given the repository files as committed
    Then the bin-to-script negative control detects a bin without an alias
