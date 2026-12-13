# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.5.0] - 2026-12-12

### Added

Thanks to [@klee06](https://github.com/klee06) for [PR #1](https://github.com/Asobi-123/memoir/pull/1). See the [contribution record](docs/CONTRIBUTORS.md).

- Adapted summary heading recognition for one-based summaries.
- Adapted character and line comparisons for duplicate summaries.
- Added per-block copying inspired by the PR.
- Added read-only range checks and duplicate review inspired by the PR.
- Improved floating control positioning and mobile review layout inspired by the PR.

The following independently implemented features also draw on [@klee06’s proposals in PR #1](https://github.com/Asobi-123/memoir/pull/1).

- Per-chat opening message exclusion for new summaries.
- Verified parent summary previews in character branches. Newly copied parent memory is held for review before injection.
- Optional, temporary request diagnostics with duration and outcome.
- Optional undo and redo for unsaved summary edits.
- Preview of zero-based heading corrections without changing message indices.
- Batch source verification that preserves existing fingerprints.
- Preview and removal of individual verified blocks, including duplicates, with backup download and renumbering.

### Fixed

- A branch can now verify copied summaries even when SillyTavern copied a parent task journal. Conflicting tasks owned by the branch still block writes.

## [1.4.1] - 2026-11-30

### Added

- In-app reminders for summaries awaiting review, enabled by default, with a shortcut to the workspace.
- A configurable cumulative-summary token threshold for fusion reminders. `0` disables them; View opens Summaries without running fusion.
- Bounded account/chat reminder deduplication in browser-local storage, with same-origin tab coordination and session fallback.

### Fixed

- Automatic checks wait for observed native saving and perform bounded read-only verification, avoiding false stale-page pauses after streamed replies. Incomplete batches wait without comparing an unsaved reply to disk; genuine conflicts still block writes.
- Normal chat activity can cancel a background request without permanently pausing future checks. Explicit pauses and interrupted adoption journals retain their protection.
- Native abort errors are classified before numeric error codes. Changing reminder preferences does not invalidate a running summary request.
- Summary token counts share cached work across UI refreshes and invalidate on text/tokenizer changes. Unavailable counts do not trigger fusion reminders.

## [1.4.0] - 2026-11-26

### Added

- Optional per-chat automation with draft review or automatic adoption, configurable batch size and a recent-message reserve. New chats remain semi-automatic; automatic generation currently requires an independent API and browser Web Locks.
- Separate opt-in source hiding after verified summary persistence, interrupted-operation reconciliation, and conditional undo of the latest automatic adoption.
- Same-origin tab coordination, chat-scoped pending drafts, and localized task status and pause controls.
- A bilingual, read-only usage guide beside the Automation heading, covering trigger timing, the 65-message example, editing/fusion recovery, hiding, undo and pause reasons. It supports keyboard navigation and narrow viewports while preserving unsaved form values.

### Changed

- Documented one-batch-per-trigger scheduling: “Completed” refers to the last batch, and a later complete character reply checks the next eligible range. Enabling automation does not continuously drain existing history.
- Manual editing and summary fusion pause automation. Resuming appends to the edited cumulative summary while preserving covered history; later changes invalidate older undo snapshots.
- Documentation now distinguishes the Memoir panel from the SillyTavern browser tab: closing the panel does not stop automation, while closing the tab does not leave a server background job running.
- Existing installations can be upgraded in place without clearing settings or chat data. New chats remain semi-automatic, while existing per-chat automation rules are retained.

### Fixed

- Fusion now rejects gaps, invalid floor headings and stale source content, preserves automatic task provenance through repeated merges, and retains protection against clearing summaries of still-hidden history.
- Fullscreen summary edits cannot cross chat boundaries; a rejected application keeps the text available for copying.
- Draft validation detects source or visibility edits made while asynchronous hashing is pending.
- Source fingerprints now distinguish text/swipe changes from visibility changes and normalize the host's implicit original swipe. Legacy fingerprints are migrated only after verification.
- Manual summary operations coordinate with automatic tasks, preserve unsaved editor text during refreshes, and reject results belonging to another chat.

## [1.3.0] - 2026-09-04

### Added

- **Automatic chat-layer placement** - Chat-layer injection can now automatically place approved summaries immediately before the first visible message after a continuously hidden, summarized prefix. The position updates as messages are added or hidden.
- **Chat floor numbering guidance** - Automatic placement now explains the difference between SillyTavern's zero-based `/hide` floors and Memoir's one-based floor display.

### Fixed

- **Preset-aware character-layer injection** - Memoir now disables the character-layer option when the active Chat Completion preset cannot support it, preventing summaries from silently failing to inject.
- **Live hidden-state updates** - The status panel and automatic chat-layer position now refresh immediately after `/hide` or `/unhide`, without reopening the chat or refreshing SillyTavern.

## [1.2.0] - 2026-07-04

### Added

- **Fusion prompt save/reset** - The Fusion Prompt settings card now has its own `Save Edits` and `Restore Default` buttons, matching the mature-content and fanfic patch cards. Editing the fusion system prompt or user template can be saved directly from the card, and the built-in defaults can be restored in one click without touching the global save button.

## [1.1.1] - 2026-06-20

### Fixed

- **Mobile panel layering** - The floating panel now opens through the browser's native `dialog.showModal()` top layer instead of relying on a fixed-position overlay and z-index. This prevents SillyTavern mobile UI or third-party stacking contexts from covering the Memoir panel.
- **Tablet viewport fit** - The panel now uses dynamic viewport height (`dvh`), safe-area-aware padding, and constrained-height layout rules so tablet browsers with visible address bars do not cut off the panel header or controls.

## [1.1.0] - 2026-06-04

### Added

- **Mature content archive compatibility** - Added an editable mature-content archive compatibility patch, enabled by default, to keep fictional narrative summaries stable when source text contains high-intensity violence, intimate/reproductive actions, or physiological descriptions. Users can edit, reset, or disable this patch from Settings.
- **Empty-response recovery** - Added automatic retry handling for summary generation and Merge & Compress when the provider returns empty content or a filter-like empty result.
- **Manual preservation fallback** - Added a final Merge & Compress fallback that preserves the selected original summaries as manual-revision text if the provider still returns no usable merged output.
- **Visible recovery status** - Added summary and fusion status messages so users can see when Memoir retried a request or preserved content through a fallback path.

### Changed

- **Panel close behavior** - The floating panel no longer closes from a backdrop click or a second launcher click. Use the close button when you intentionally want to close the panel.
- **Panel theme isolation** - Memoir's floating panel now uses plugin-owned theme variables instead of SillyTavern native theme variables, improving readability across both light and dark Memoir panel themes.
- **Summary status display** - The Summary tab status range display now uses quieter text and badges, with changed ranges highlighted more clearly.

## [1.0.2] - 2026-04-05

### Changed

- **Workspace copy clarified** - The floor-range fields in the Workspace tab now use more natural wording and include a short explanation that "floor" means chat message order, reducing confusion for first-time users.
- **Mobile launcher default placement** - The floating trigger now uses a mobile-specific initial position strategy based on the top bar and safe-area inset instead of relying only on a fixed bottom offset, reducing first-load drift on narrow screens.

## [1.0.1] - 2026-04-04

### Fixed

- **Summary generation in non-secure browser contexts** - Memoir no longer hard-fails on `Cannot read properties of undefined (reading 'digest')` when `crypto.subtle` is unavailable under some HTTP / non-secure SillyTavern deployments. Message range hashing now falls back to a pure JavaScript SHA-256 implementation so summary generation and changed-range tracking still work.

## [1.0.0] - 2026-04-04

First public release.

### Added

- Manual segment summarization workflow with floor range selection, draft preview, human review, confirm/discard, and approved-range tracking.
- Relative injection strategy controls for prompt layer, layer depth, message role, and optional wrapper tags.
- Merge & Compress flow for consolidating approved summaries without deleting source chat messages.
- Shared API and independent OpenAI-compatible API modes, including model list fetching from `/v1/models`.
- Built-in original story archive prompt assets with editable presets, style patches, fanfic patching, and custom prompt profiles.
- Floating panel UI with fullscreen text editing, summary search, theme switching, mobile-friendly layout, and bilingual i18n.

### Changed

- Simplified the summary token UI for the 1.0.0 release so the Summary tab focuses on current summary length instead of budget-style warning concepts.
- Reframed injection controls as a relative strategy rather than an absolute insertion point, clarifying same-depth ordering behavior inside SillyTavern.
