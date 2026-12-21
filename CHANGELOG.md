# Changelog

All notable changes, newest first. Format follows [Keep a Changelog](https://keepachangelog.com/).

## [2026-12-21]

### Added
- The rest of the web desk, all in the menu and usable on a phone or by keyboard:
  - **Calendar:** a week view where you book, move and cancel visits.
  - **Customers and jobs:** search, open, edit, archive, and delete when nothing depends on them. A record that is still in use says why and offers Archive.
  - **Time and Expenses:** find and fix punches and receipts by date range, with totals and the receipt photo.
  - **Activity:** everything your agents and the app changed, filtered by who did it, with undo.
  - **Agents:** see each connected agent, change what it may do, or disconnect it.
  - **Settings:** business details, rates, tax, terms, payment methods and appearance.
  - **Connect a phone:** a one-time code and QR code, good for an hour.
  - **Export:** download all your books and files as one zip. It restarts if the books change while it runs, and names any file it can't find.
- The agents page now lives in the desk. The old `/connections` address takes you there.

### Fixed
- The export tool no longer crashes on startup under Node 24.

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
