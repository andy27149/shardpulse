# Licensing & Third-Party Notices

## Repository License Scope

- **MIT License** ([LICENSE](LICENSE)): Applies to `@shardpulse/playwright` (`packages/playwright-client/`), `billing/`, `benchmark/`, `web/`, and the ShardPulse server core (`server/src/*.mjs`).
- **ShardPulse EE Commercial License** ([server/src/ee/LICENSE](server/src/ee/LICENSE)): Applies to all files inside `server/src/ee/` (`SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial`).

## Third-Party Components Distributed in Docker Images

### Microsoft Playwright Trace Viewer (`playwright-core`)
- **Source:** https://github.com/microsoft/playwright
- **License:** Apache License, Version 2.0 (see `/app/trace-viewer/LICENSE-PLAYWRIGHT.txt` inside the Docker image)
- **Usage:** The ShardPulse Docker build extracts the pre-built static Playwright Trace Viewer assets from `playwright-core` so teams can inspect uploaded `trace.zip` files same-origin inside their own VPC.

## Trademark Disclaimer

ShardPulse is an independent third-party product and is not affiliated with, endorsed by, or sponsored by Microsoft Corporation. Playwright is a trademark of Microsoft Corporation. All other product names, logos, and trademarks are the property of their respective owners.
