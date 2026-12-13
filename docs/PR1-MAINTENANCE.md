# Summary maintenance

Thanks to [@klee06](https://github.com/klee06) for proposing [floor conversion, batch verification and block repair/deletion](https://github.com/Asobi-123/memoir/pull/1). These controls were independently implemented for the 1.4.1 storage format.

- **Verify saved sources** compares existing fingerprints and reports missing, changed or invalid entries. It never accepts changed content.
- **Preview heading repair** converts recognized zero-based headings to one-based display labels after source verification. Message indices and body text remain unchanged.
- **Preview block deletion** removes one verified block, including an unwanted duplicate, and renumbers the others. Hidden or excluded source messages block deletion. Use the existing clear action for a final block.

Changes require a saved, idle manual chat without an active recovery or undo operation. Confirming starts a download of the previous private summary and range metadata and replaces the reset baseline. Keep the file private. A browser can block downloads. Keep a separate chat backup before editing. If saving cannot be confirmed, reload and check the stored summary before retrying.
