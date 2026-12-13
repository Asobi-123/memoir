# Memoir contributions

## Unreleased

Thanks to [@klee06](https://github.com/klee06) for [PR #1](https://github.com/Asobi-123/memoir/pull/1). The following entries trace the [original changes](https://github.com/Asobi-123/memoir/commit/9af01d75098b1af2647e42498d39007dc56b28eb) to the parts included here.

| Contribution | How Memoir uses it | Destination |
| --- | --- | --- |
| Summary block headings | Adapted the heading pattern to retain the original text and one-based labels | src/services/summary-blocks.js |
| Duplicate text comparison | Adapted the character and line diff algorithm with a limit for large inputs | src/ui/diff-util.js |
| Copying individual blocks | Inspired the read-only copy controls | src/ui/summary-inspector.js |
| Health checks and duplicate review | Inspired the interval scan and side-by-side review | src/services/health-check-service.js, src/ui/summary-inspector.js |
| Floating control and mobile layout | Inspired viewport bounds and responsive inspection controls | src/ui/panel.js |
| Opening message exclusion | Inspired chat-specific selection before hashing and generation | src/services/automation-policy.js, src/ui/draft-panel.js |
| Branch memory | Inspired verified prefix import and review of native copies | src/services/branch-memory-service.js |
| Request log | Inspired opt-in, page-local request timings and outcomes | src/services/request-log-service.js |
| Undo and redo | Inspired temporary history of unsaved text edits | src/services/summary-history.js |
| Floor conversion | Inspired verified display-heading repair with unchanged source indices | src/services/summary-maintenance.js |
| Batch recheck | Inspired read-only source verification | src/services/summary-maintenance.js |
| Summary repair and deletion | Inspired previews, individual deletion and renumbering | src/ui/summary-maintenance-ui.js |

### Code provenance

- [Original heading grammar](https://github.com/Asobi-123/memoir/blob/9af01d75098b1af2647e42498d39007dc56b28eb/src/services/summary-blocks.js) by [@klee06](https://github.com/klee06) — adapted in `parseSummaryBlocks` in commit `19a9639`.
- [Original comparison algorithm](https://github.com/Asobi-123/memoir/blob/9af01d75098b1af2647e42498d39007dc56b28eb/src/ui/diff-util.js) by [@klee06](https://github.com/klee06) — reused the longest-common-subsequence algorithm, tokenization and segment assembly, and adapted `diffText` in commit `19a9639`.

The remaining entries credit design ideas implemented independently. See [optional tools](PR1-OPTIONS.md) and [maintenance](PR1-MAINTENANCE.md) for scope and limitations.
