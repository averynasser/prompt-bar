# prompt-bar

A Claude Code mod that adds one bar above the prompt box, in the terminal and in the Desktop app.

- **Ctx / 5h / 7d rings**: how full the context window is, and how much of the 5-hour and 7-day usage limits is used, with the time until each limit resets (`↻ 2h8m`). The ring is blue under 50%, orange under 80%, red from 80%. The 5h and 7d rings only fill on a Pro or Max subscription.
- **Cache**: `Warm 41m 98% hit` while the prompt cache is alive, its ring draining as the time runs out, or `Cold 180k to re-read` once it has expired. The TTL (5 minutes or 1 hour) is read from Claude Code, not assumed.
- **Sharpen** (`s`): rewrites the draft in the prompt box so it states the goal, what "done" means, missing constraints from the recent conversation, and the questions to settle first. It does not widen the scope.
- **Elevate** (`e`): rewrites the draft into a more ambitious version of the same task: higher quality bar, edge cases, tests.
- **Undo** (`u`): appears after a rewrite and puts your original draft back.

The bar reads Claude Code's own figures and makes no model calls. Only a press of Sharpen or Elevate calls the model (Sonnet, one request, counted in `/cost`). The rewrite goes back into the prompt box; nothing is sent until you press Enter.

In the terminal, focus the bar with `ctrl+x` then `tab` and press its letter.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install prompt-bar --marketplace averynasser/prompt-bar
```

Or from a shell:

```
claude plugin install prompt-bar --marketplace averynasser/prompt-bar
```

Answer `y` to add the marketplace, then pick the user scope. The bar shows in every new session, in the terminal and in the Desktop app.

In the Desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `averynasser/prompt-bar`, then Add plugin.

Remove it with `claude plugin uninstall prompt-bar`. Tested on Claude Code 2.1.336.

## Test

```
claude plugin test .
```

## License

MIT. See [LICENSE](LICENSE).
