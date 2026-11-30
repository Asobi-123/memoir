# Manual Testing Checklist

## Save Timing And Reminders

1. With batch 20/reserve 10, delay the native save after a streamed reply by 350ms, 1s and 3s. Each must adopt once without pausing. An incomplete batch must wait without preflight readback; a save held beyond five seconds must return to waiting without writing/generating.
2. Hold a background request and send a normal message. The old request must abort; the next complete reply may check again, adopting once. Explicit pause must remain paused. Adoption interruptions must preserve the recovery journal instead of repeating it.
3. Recheck stale-page and changed-permission protection, hiding, undo and multi-member group idleness. The saving fix must never overwrite another page's newer data.
4. With Memoir closed, produce a persisted pending result. Check its review notice, View, dismissal and reload; compare automation state before/after navigation. Unsaved or automatically adopted results must not produce a review notice. Already visible drafts must not be announced later.
5. Set a fusion threshold below the saved count with at least two blocks. View must open Summaries without a provider call or metadata change. Above-threshold appends must not repeat it; returning below, successful fusion and rule changes must rearm it. One block, missing counts and unsaved edits must not trigger it.
6. Verify multi-tab deduplication, safe chat switching, foreground return, generation/editing deferral and rejected stale token/readback results.
7. Check English/Chinese, keyboard access and 320/390px widths after toast entrance animations. Reminder settings must persist across refreshes and must not cancel an in-flight summary.

This checklist is for release validation before publishing a new Memoir version.
## Optional automation acceptance

Use disposable single and group chats with known fixture messages. Do not use an active story for visibility/undo tests. Record the host version and whether provider responses are fixtures or live model calls.

1. Confirm new and copied chats default to semi-automatic without an API call.
2. With batch 20/reserve 10, check thresholds at 29, 30, 49 and 50 messages. Already covered ranges must not be summarized again.
3. Generate an automatic draft, wait for saving to finish, reload and approve it. Human approval must not hide source messages. Discard a second draft and confirm automation pauses.
4. Enable automatic adoption and hiding with usable injection. Confirm persisted summary/task ID before hidden flags change. Check actual outgoing prompt assembly: the summary and recent source messages are present; hidden originals are absent. Verify automatic depth after new replies.
5. Undo after appending new tail messages. Source visibility must be restored before the summary disappears. Editing or fusion must prevent an old undo snapshot from overwriting newer text.
6. Fuse consecutive approved summaries, resume automation and confirm the next uncovered batch appends to the fused text. Fusion must reject gaps, mismatched headings and changed source messages without calling the provider or overwriting the summary. Repeat fusion, unhide only the latest batch and confirm earlier automatically hidden history still blocks clearing.
7. Open the cumulative summary fullscreen editor in chat A, type unsaved text, switch to chat B and apply. Application must be rejected, B must retain its own text, and the fullscreen text must remain available for copying. Same-chat fullscreen application must still work.
6. Force empty provider responses twice. The fallback remains reviewable, with no automatic adoption or hiding. Test a provider error and cancellation without repeated requests.
7. Fail a native chat save while allowing readback. A resolved native saver must not produce success. Restore connectivity, reconcile, then confirm no duplicate adoption or hidden source without its summary.
8. Open two same-origin pages. Hold one summary request; the second must be blocked by the lock. Once the first commits, the old page must not overwrite its result. Check unavailable Web Locks and unsupported state versions fail closed.
9. Change chats, edit/swipe/delete sources and change saved settings during generation. Results must not be committed into another chat or an invalid source range. Check unsaved and fullscreen summary edits survive background UI refreshes.
10. Test normal and streamed replies in a group with multiple members. No summary may run between members while the group is still generating. Verify group save/readback independently of single chats.
11. Confirm disabled/incompatible injection or an invalid automatic boundary blocks hiding. Check manual-depth and automatic-depth configurations separately.
12. Check English/Chinese, keyboard controls, narrow width and a short viewport. No new page exceptions, duplicate controls, lost input or horizontal panel overflow.

Simulation tests additionally cover save/undo intermediate phases and source-hash migration. Browser checks must exercise the actual host imports, visibility, persistence and request assembly; intercepted model responses do not validate model summary quality.


## Preconditions

- SillyTavern loads without extension initialization errors.
- At least one test chat has enough messages to summarize.
- Shared API can complete a normal reply, or the independent API endpoint is reachable.
- Test at least one desktop viewport and one narrow/mobile viewport.

## 1. Shared API Summary Generation

Steps:

1. Open a chat with enough history.
2. In `Workspace`, choose a floor range.
3. Generate a summary in shared API mode.
4. Review the draft and confirm it.

Expected:

- A draft is generated for the selected range.
- Confirming the draft appends text into the cumulative summary.
- A new approved range appears in the Summary tab.
- The Workspace copy makes it clear that "floor" means chat message order.

## 2. Independent API Mode

Steps:

1. Switch summary generation to `Independent API`.
2. Fill `API URL`, `Model`, and `API Key` if required.
3. Click `Fetch Models` or type a model manually.
4. Generate a summary.

Expected:

- `Fetch Models` returns a usable list when the endpoint supports `/v1/models`.
- Summary generation succeeds through the independent provider.
- If `API URL` or `Model` is missing, Memoir falls back to shared API instead of hard failing.

## 3. Confirm, Edit, And Reset Summary Text

Steps:

1. Confirm at least one generated draft.
2. Open the Summary tab.
3. Edit the cumulative summary text.
4. Use the reset/restore path if available in your workflow.

Expected:

- Summary text can be edited without breaking the approved ranges list.
- The visible summary length updates after edits.
- Restoring baseline content returns to the last approved state.

## 4. Injection Strategy

Steps:

1. Open the collapsible `Injection Strategy` card.
2. Switch between `Top Layer`, `Character Layer`, and `Chat Injection Layer`.
3. Change `Layer Depth`, `Message Role`, and wrapper tag.
4. With a compatible Chat Completion preset selected, verify that `Character Layer` remains available.
5. Switch to a preset that does not support the Character Layer and verify that the option is disabled and any prior Memoir character-layer injection is removed.
6. Confirm a summary for an initial message range, hide that complete range in SillyTavern, then select `Chat Injection Layer` and `Automatic` depth.
7. Use `/hide` and `/unhide` on a message and verify that the panel state and automatic depth change without reopening the chat.

Expected:

- The card stays collapsed by default and can be expanded when needed.
- Changes save correctly and persist after refresh.
- Wrapper tags appear around injected summary text when configured.
- Chat-layer injection behaves as a relative position, not an absolute final slot.
- Automatic depth places the summary before the first visible message only when the preceding hidden prefix is fully summarized.
- The automatic-depth note explains that SillyTavern `/hide` starts at message 0 while Memoir floors start at 1.

## 5. Merge & Compress

Steps:

1. Confirm multiple summary ranges.
2. Run `Merge & Compress`.
3. Review the merged result.
4. If possible, test with a provider or prompt case that can return empty content.

Expected:

- The merged result combines prior approved content.
- Approved ranges and cumulative summary remain coherent after merge.
- No source chat messages are deleted by the extension.
- Empty or filter-like provider output triggers a visible retry/fallback notice.
- If the provider still returns no usable text, Memoir preserves the selected original summaries as editable manual-revision text.
- The Fusion Prompt card's `Save Edits` button persists edits to the fusion system prompt and user template across reload, and `Restore Default` returns both fields to the built-in defaults and persists that change.

## 6. Mature Content Archive Compatibility

Steps:

1. Open Settings.
2. Verify the mature-content archive compatibility patch is visible and enabled by default.
3. Edit the patch text, save settings, reload, and confirm the edited text persists.
4. Use the reset control and confirm the default patch is restored.
5. Disable the patch, generate a normal summary, then trigger or simulate an empty-response recovery path if possible.

Expected:

- The compatibility patch can be edited, saved, reset, and disabled.
- Disabling the patch affects the first normal request.
- Empty-response recovery can still temporarily force compatibility instructions for the retry path.
- Generated drafts and retry notices remain user-visible and editable.

## 7. Prompt Presets And Custom Templates

Steps:

1. Switch between built-in prompt presets and style patches.
2. Edit the system prompt and user template.
3. Save a custom prompt profile.
4. Reload the page and reopen the extension.

Expected:

- Preset switching restores the associated prompt configuration.
- Custom prompt profiles persist across reload.
- Custom prompt profiles preserve their mature-content compatibility setting.
- The user template still works when `{{start_floor}}`, `{{end_floor}}`, and `{{chat_history}}` are preserved.

## 8. Language And Copy Review

Steps:

1. Open the extension with Chinese UI.
2. Open the extension with English UI.
3. Check Summary and Settings tabs.

Expected:

- Both locales render without missing i18n keys.
- Injection wording matches the agreed "relative injection strategy" terminology.
- Removed budget-style wording does not appear in token or length UI.
- Summary/fusion retry and fallback notices are understandable in both locales.

## 9. Responsive UI

Steps:

1. Open the panel on desktop width.
2. Repeat on a narrow/mobile width.
3. Repeat on a tablet-sized viewport, including a browser with the address bar visible if available.
4. Open fullscreen editors for long text fields.
5. Click outside the panel while a draft or edited text exists.
6. Press Escape or trigger the browser dialog cancel path on desktop.
7. Click the floating launcher again while the panel is open.
8. Close the panel with the close button.

Expected:

- The panel remains usable on both widths.
- On mobile and tablet, the panel appears above SillyTavern UI instead of behind headers, input bars, drawers, or other extension layers.
- Tablet browsers do not cut off the panel header, tabs, or Workspace controls.
- Fullscreen editors open correctly.
- Long summary text remains editable and searchable in fullscreen.
- On mobile, the floating trigger starts in a stable visible position near the top bar instead of drifting too low or off-screen.
- Backdrop clicks do not close the panel.
- Escape/cancel does not close the panel.
- A second launcher click does not close the panel.
- The close button still closes the panel.

## 10. Panel Theme Readability

Steps:

1. Switch through at least one dark Memoir panel theme and one light Memoir panel theme.
2. Check text inputs, textareas, selects, placeholders, focused fields, disabled fields, and select options.
3. Check Summary tab status floor display, including `(none)` and changed ranges.

Expected:

- Form controls remain readable in both dark and light panel themes.
- Memoir panel styling does not depend on SillyTavern native theme variables.
- `(none)` uses subdued text, normal ranges use badges, and changed ranges are visually distinct.

## Release Gate

Before tagging a release:

- `manifest.json` version is `1.3.0`.
- `README.md` and `README_EN.md` point to the correct repository URL.
- `CHANGELOG.md` contains the release entry and date.
- JavaScript syntax check passes.
- Chinese and English i18n key sets match.
- CSS checks show no Memoir panel dependency on SillyTavern native theme variables.
