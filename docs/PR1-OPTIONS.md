# Optional tools

Thanks to [@klee06](https://github.com/klee06) for [PR #1](https://github.com/Asobi-123/memoir/pull/1). These independent implementations draw on the [original feature proposals](https://github.com/Asobi-123/memoir/commit/9af01d75098b1af2647e42498d39007dc56b28eb).

- Skip the opening in new summaries. Save this choice per chat under Automation. Existing drafts and summaries stay unchanged. The displayed opening remains floor 1.
- Preview parent summaries in a character branch in manual mode. Native copies with a different or missing owner are excluded from injection and automation until verified. Confirming replaces the copied baseline with verified blocks. If the copy extends past the branch, retain a backup and clear the copy before importing into the empty branch. Only complete verified leading blocks can be imported. The parent text may itself contain spoilers. Read the preview before accepting. No parent permissions or pending tasks are imported.
- Enable request results for the current page in Settings. The last eight results contain success, elapsed milliseconds and automatic/manual status only. Clearing, disabling or reloading forgets them.
- Enable undo and redo for up to ten unsaved input changes in the summary editor. Saving, resetting, starting fusion, switching chats or reloading ends this history. The existing automatic adoption undo is separate.
