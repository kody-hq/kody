#!/bin/sh
# Claude Code sources $CLAUDE_ENV_FILE before every shell command, so a setting
# made here lasts for the whole session. See docs/contributing/agent-tooling-evaluation.md.
[ -n "$CLAUDE_ENV_FILE" ] || exit 0

major=$(cat "$CLAUDE_PROJECT_DIR/.nvmrc")
bin=$(ls -d "${NVM_DIR:-$HOME/.nvm}/versions/node/v$major."*/bin 2>/dev/null | sort -V | tail -n 1)
if [ -n "$bin" ]; then
	quoted=$(printf '%s' "$bin" | sed "s/'/'\\\\''/g")
	printf "export PATH='%s':\"\$PATH\"\n" "$quoted" >>"$CLAUDE_ENV_FILE"
fi

# zsh aborts a command when an unquoted glob such as --include=*.ts matches
# nothing. This makes it pass the glob through, as bash does.
printf 'if [ -n "$ZSH_VERSION" ]; then setopt no_nomatch; fi\n' >>"$CLAUDE_ENV_FILE"
