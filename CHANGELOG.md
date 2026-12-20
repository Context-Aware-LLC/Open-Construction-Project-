# Changelog

All notable changes, newest first. Format follows [Keep a Changelog](https://keepachangelog.com/).

## [2026-12-20]

### Added
- A web desk at `/desk/`: sign in as the owner and review the evening (what needs you, what's ready to bill, odd punches).
- Billing in the desk: open a draft, edit its lines, notes, due date and photos, issue it, mark it sent, paid, unpaid or void, and delete a draft.
- Invoice and report PDFs, previewed and downloaded from the desk. An issued document keeps the look it was first printed with.
- "Issued, not sent" now shows on the review until you mark a document sent.
- Agents can fetch a document's PDF link and mark a document as sent.

### Changed
- Sign-ups are closed: only the owner the installer creates can have an account.
- The installer deploys and checks the new `document` function. Installs from before today need the installer run again.

### Fixed
- Undo of a change no longer fails on columns added after the change was recorded.
