---
name: reference
description: Compare rendered design references for the Zalo briefing dashboard and verify the redesigned journey.
---

Read AGENTS.md first. The next task is to redesign Bản tin for a Vietnamese reader who wants to catch up quickly and check the original message. Keep the four existing pages and the Claude handoff.

1. Render web/index.html with synthetic Vietnamese messages. Compare the current screen with a shipped news digest and a chat thread on the same task. Look at what leads, how readers find a source, and how they return to the briefing. Record which interaction to borrow and why.
2. Make the briefing easy to scan. Keep source chips linked to the correct conversation. Trace avatar() and the image rendering in web/index.html through src/dashboard.ts to ingestion. Use actual group or sender photos and relevant message images when available. If missing or expired, keep the name readable and omit decorative placeholders. Avoid fake logos and unrelated stock photos.
3. Compare before and after at desktop and phone widths. Exercise empty, populated and failed-image states, source drawer and back navigation. Use fixtures in cloud tests. Leave live Zalo data and credentials on the owner's Mac.
4. With Node 22.13+ run npm ci, npm run build, npm test and npm run pack. Return the generated zalo-mcp.mcpb separately from source and flag any live avatar checks remaining.
