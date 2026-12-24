# Email and Password Authentication with Account Lockout and Password Reset

**Brief:** Email and password login with lockout after 5 failed attempts and a forgot-password reset link

**Summary:** Implement secure login using email and password, enforce a lockout after five consecutive failed attempts, and provide a forgot‑password workflow with a reset link.

## User Stories & Edge Cases

### US-1: As a User, I want to Log in using email and password and be locked out after five consecutive failed attempts
- Edge case: Enter an empty email field
- Edge case: Submit an invalid email format
- Edge case: Provide a correct email with wrong password five times leading to lockout
- Edge case: Attempt login while account is locked out
- Edge case: Login attempt after lockout period expires

### US-2: As a User, I want to Reset a forgotten password via a secure reset link sent to the registered email
- Edge case: Submit a password reset request with an unregistered email
- Edge case: Click a reset link that has expired
- Edge case: Reuse a reset token after successful password change
- Edge case: Submit an empty email for password reset
- Edge case: Exceed rate limit for password reset requests

## Risk & Dependency Flags

- **R1** [HIGH | auth] (Stories: US-1) — Enforce account lockout with secure server‑side counter, reset after timeout, add captcha after threshold and monitor IP to prevent bypass.
- **R2** [HIGH | auth] (Stories: US-2) — Generate single‑use, cryptographically random reset tokens, store hashed token, expire after short period, invalidate after first use.
- **R3** [MEDIUM | auth] (Stories: US-1, US-2) — Return generic error messages for login and reset requests and ensure constant‑time processing to prevent email enumeration.
- **R4** [MEDIUM | performance] (Stories: US-2) — Implement rate limiting per IP and per account with exponential backoff and use efficient caching to avoid overload.
- **R5** [LOW | data-integrity] (Stories: US-1) — Use atomic database operations or transactions when incrementing failed‑login counters to prevent race conditions.

## Prioritized QA Test Matrix

| ID | Story | Type | Title | Expected |
| --- | --- | --- | --- | --- |
| TC-01 | US-1 | happy-path | Successful login with valid email and password | User is authenticated and redirected to dashboard |
| TC-02 | US-1 | negative | Login with empty email field | Validation error indicating email is required |
| TC-03 | US-1 | negative | Login with invalid email format | Validation error indicating email format is invalid |
| TC-04 | US-1 | boundary | Fifth consecutive failed login attempt triggers lockout | Account is locked after fifth failed attempt and lockout message displayed |
| TC-05 | US-1 | negative | Login attempt while account is locked | Login denied with lockout notification |
| TC-06 | US-1 | boundary | Login after lockout period expires | User can login successfully with correct credentials |
| TC-07 | US-2 | happy-path | Password reset request with registered email | Reset email sent with valid token link |
| TC-08 | US-2 | negative | Password reset request with unregistered email | Error message indicating email not found |
| TC-09 | US-2 | negative | Use expired password reset link | Error indicating reset link has expired |
| TC-10 | US-2 | negative | Reuse reset token after successful password change | Token is invalid and password reset is denied |
| TC-11 | US-2 | negative | Submit empty email for password reset | Validation error indicating email is required |
| TC-12 | US-2 | boundary | Exceed rate limit for password reset requests | Rate limit error and request throttled |
| TC-13 | US-1 | boundary | Captcha challenge presented after three consecutive failed login attempts | Captcha is displayed and must be solved before further login attempts are allowed |
| TC-14 | US-2 | negative | Password reset request returns generic message for both registered and unregistered emails | Same generic response message is returned regardless of email existence, preventing enumeration |
| TC-15 | US-1 | boundary | Rate limiting enforced on rapid successive login attempts | Login attempts exceeding limit receive rate-limit error message |
| TC-16 | US-1 | boundary | Concurrent login attempts correctly increment failed-login counter atomically | Failed-login counter reflects total failed attempts without race conditions |

## Evaluator Summary

- **Best Score:** 88/100 (iteration 2 of 2)
- **Passed:** Yes
- **Missing Coverage:** Login attempts with unregistered email should return a generic error message to avoid email enumeration (risk R3); IP‑level monitoring to detect and block lockout‑bypass attempts is not exercised (risk R1); Exponential backoff behavior for rate‑limit enforcement on login and password‑reset requests is not verified (risk R4)
- **Fixes Noted:** Add TC‑17: attempt login with an email that does not exist and assert a generic error response; Add TC‑18: simulate repeated lockout attempts from multiple IPs and verify the system flags and blocks the IPs; Add TC‑19: trigger rapid successive login/reset requests and assert that the delay between allowed attempts grows exponentially

## Telemetry

| Stage | Duration (ms) |
| --- | --- |
| Stage 1 (Spec + Gate) | 1190 |
| Stage 2 (Parallel Risks + QA) | 2005 |
| Stage 3 (Iteration 1) | 4384 |
| Stage 3 (Iteration 2) | 25959 |
| Total | 32135 |
