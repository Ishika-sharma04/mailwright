# Sample data

- `contacts-sample.csv` — 10 rows that deliberately include problems so you can see the import review:
  an invalid address (`julia.novak@example`), a missing email, a duplicate (`HANNAH.LEE@…` differs only in case),
  a row with no name, a row with no company, a custom column (`Region` → `{{region}}`), and a note containing a
  prompt-injection attempt (it is treated as data and ignored by the AI).
- `contacts-test-failures.csv` — addresses that trigger the **simulated** sender's failure modes:
  `@bounce.test` (permanent bounce → suppressed), `@fail-temp.test` (temporary failure → retries with backoff,
  then fails), `@flaky.test` (fails once, then succeeds on retry).

All addresses use reserved test domains (`example.com`, `.test`) that cannot receive real email.
