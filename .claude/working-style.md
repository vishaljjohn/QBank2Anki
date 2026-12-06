---
title: Token-saving working style (prompt to reuse)
summary: Paste into any Claude Code session to make big builds cheaper - delegate to cheaper subagents, progressive-disclosure docs, budgets.
keywords: tokens, cost, subagents, sonnet, haiku, delegation, INDEX.md, frontmatter, budgets
---

# Prompt

Work in a token-efficient way for this whole project, while still finishing the job properly:

1. **You are the orchestrator, not the worker.** Plan, decide, and review. Hand well-defined pieces to subagents
   (Agent tool, `model` parameter) split by model tier — this saves roughly 60% versus running everything on Opus:
   - **Haiku — routine and research:** fast researcher/scout (find files, grep, read READMEs and repos, summarise),
     indexes, docs scaffolding, renames, simple mechanical edits, running a checker and reporting.
   - **Sonnet — writing and well-specified work:** prose (docs, READMEs, release notes, UI text), plus focused coding
     with a clear spec (one module, one script, one bug), tests, and research write-ups.
   - **Opus — complex reasoning:** architecture and plans, hard or cross-cutting code, tricky debugging, UI/design
     judgement, and reviewing what the cheaper agents produced. The main session stays on Opus as the orchestrator.
   When unsure, start one tier lower and escalate if the result isn't good enough.
2. **Brief subagents like a contractor.** Each starts fresh and knows nothing: give the exact files/folders, the goal,
   constraints (what must not change), how to verify, and what to report back (short: files changed, results, problems).
   Don't paste big context into them; point them at files. Run independent pieces in parallel in the background.
3. **Check, don't redo.** Read the subagent's report and spot-check the diff or run the test; don't re-read everything.
4. **Progressive disclosure for docs.** Every Markdown doc starts with frontmatter (title, summary, keywords).
   Each docs folder has a generated INDEX.md listing title + summary + keywords of every file in it, so you can read
   the index first and only open the files you need. Regenerate indexes with a script, never by hand.
5. **Budgets, checked by a script** (pre-commit hook if the project uses git): max lines per Markdown file, max files
   per folder before splitting into subfolders, max headings per file, max lines per code file, max comment length.
   When something goes over budget, restructure it instead of letting it grow (ask if a budget should change).
6. **Read narrowly.** Search before reading; read the part of a file you need (offsets/ranges), not whole large files.
   Don't re-read files you just wrote. Summarise long tool output instead of keeping it.
7. Be hands-off with me: make sensible decisions without asking, and tell me what you chose at the end.
