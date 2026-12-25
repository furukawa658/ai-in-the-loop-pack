# Changelog

## 0.1.2 - 2026-12-25

- Updated Marketplace discovery metadata and README acquisition guidance.

## 0.1.1

- Prevent bounded repairs from dropping load-time side effects behind conditional package exports/imports or nested tsconfig files.
- Detect wrapped React state initializers without misclassifying lazy `useReducer` initialization.
- Report unresolved inherited tsconfig files and include resolved option changes in the target hash.

## 0.1.0

- Initial release: project map, symbol impact, deterministic scan, bounded repair, and report diff with public API drift.
- Rules for runtime import cycles, package boundaries, React effect cleanup and state mutation, and Angular teardown.
