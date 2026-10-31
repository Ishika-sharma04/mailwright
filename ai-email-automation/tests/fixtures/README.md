# Test fixtures

`test-smtp-cert.pem` / `test-smtp-key.pem` are a self-signed certificate for **localhost only**, used by
`tests/helpers/fake-smtp.ts` so the SMTP tests can run a local encrypted mail server. They are not
secrets and are never used by the app itself (the client only trusts them when a test passes them in).
