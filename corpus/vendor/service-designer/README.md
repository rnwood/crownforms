# Service Designer (`service-designer/`)

`process-case.json` is an authored (non-council) Service Designer process/case export fixture for
the CrownForms converter. It is not copied from a live Granicus tenant and contains no personal
data.

It exercises the process/case conversion slice:

- a `process` wrapper bundle with a `forms` reference map and an `AF-Process-…` id
- form stages from a referenced form, an inline `form` tree and inline `sections`/`fields`
- a condition stage with routes and translated `{Field} is '…'` expressions
- a parallel stage with ordered branches
- a task stage with `setsStatus`, a timer stage and an integration action stage
- a confirmation stage
- `case` settings (queue, priority, SLA, status mapping, initial tasks, reminder/breach escalations)
- top-level task with an overdue escalation, plus process-level integrations/scripts that must be
  preserved with warnings and never executed
- a duplicate field `dataName` across two stages (`FullName`) to exercise key renaming and
  expression rewriting

Tests using this fixture:

- `packages/core/test/process-case.test.ts`
- `packages/host/test/process-case.test.ts`

See [`docs/form-format.md`](../../../docs/form-format.md) and
[`docs/host.md`](../../../docs/host.md) for the conversion and host case automation contract.
