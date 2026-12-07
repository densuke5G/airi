# Phase 10 desktop draft

## Mode and execution

Use Antigravity gemini-3.8-flash-high with high effort. Use the supplied session launcher without a sandbox.
Deliver one initial implementation only. Do not commit, publish, delegate, change settings, or run another session.
Codex owns integration, acceptance, and repairs. This task adds two independent desktop boundaries. It does not change the existing UI.

## Read

Read AGENTS.md and its TypeScript, Vitest, and simple-english skills.
Read docs/ai/metrodoros/10-desktop-contract.md and the existing main/services/airi/metrodoros/index.ts.
Read packages/stage-ui/src/services/memory/contracts.ts and owner.ts for the existing identity and token ownership.
Use existing Electron and Node dependencies. Add no package.

## Allowed files

- apps/stage-tamagotchi/src/main/services/airi/metrodoros/credential-store.ts
- apps/stage-tamagotchi/src/main/services/airi/metrodoros/credential-store.test.ts
- apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-launcher.ts
- apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-launcher.test.ts

All other files are protected. Existing tests, this document, the contract, package files, and acceptance scripts stay unchanged.

## Acceptance

Implement the public contract in the reference document. Reject plaintext credential storage, changed endpoints, invalid settings, symlinks, duplicate launches, and unsafe shutdown ownership.
Exercise the public classes with real temporary files. Mock Electron safeStorage, spawn, fetch, and clocks at their external boundary where needed.
Do not return a token in public status. Never log secrets. Unavailable encryption stays unavailable.
The launcher must not run setup, migration, or a shell. Existing listeners stay untouched. Child exit and timeout have finite safe errors.

## Self-check

Run from this workspace:

```powershell
node node_modules/vitest/vitest.mjs run apps/stage-tamagotchi/src/main/services/airi/metrodoros/credential-store.test.ts apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-launcher.test.ts
node node_modules/eslint/bin/eslint.js apps/stage-tamagotchi/src/main/services/airi/metrodoros/credential-store.ts apps/stage-tamagotchi/src/main/services/airi/metrodoros/credential-store.test.ts apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-launcher.ts apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-launcher.test.ts
```

Report changed files, checks, and unresolved failures. A failed check does not authorize a protected-file change.
