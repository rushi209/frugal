"""Harbor agents for the frugal A/B: identical Claude Code installs, frugal installed in both,
hook registered only in FrugalClaudeCode. Usage:
  harbor run -a bench.harbor.frugal_agent:FrugalClaudeCode   --ak version=<pin> ...
  harbor run -a bench.harbor.frugal_agent:BaselineClaudeCode --ak version=<pin> ...
Needs bench/harbor/frugal.tgz (npm pack of this repo) next to this file.
"""
from pathlib import Path

from harbor.agents.installed.claude_code import ClaudeCode

HERE = Path(__file__).resolve().parent
TGZ = HERE / "frugal.tgz"
HOOK = {
    "matcher": "mcp__.*|Bash",
    "hooks": [{"type": "command", "command": "frugal hook tool-output", "timeout": 30}],
}


class _WithFrugalInstalled(ClaudeCode):
    async def install(self, environment) -> None:
        await super().install(environment)
        await self._upload_agent_owned_file(environment, TGZ, "/tmp/frugal.tgz")
        # Global install so the `frugal` command is on PATH for the hook.
        await self.exec_as_root(
            environment,
            command=(
                "set -e; npm install -g --ignore-scripts /tmp/frugal.tgz >/dev/null 2>&1; "
                "frugal --version; mkdir -p /tmp/frugal-cfg/frugal; "
                "echo '{\"ollama\":{\"enabled\":false}}' > /tmp/frugal-cfg/frugal/config.json; "
                "chmod -R a+rwX /tmp/frugal-cfg"
            ),
        )


class BaselineClaudeCode(_WithFrugalInstalled):
    @staticmethod
    def name() -> str:
        return "baseline-claude-code"


class FrugalClaudeCode(_WithFrugalInstalled):
    @staticmethod
    def name() -> str:
        return "frugal-claude-code"

    def _load_base_settings(self):
        settings = super()._load_base_settings() or {}
        hooks = settings.setdefault("hooks", {})
        hooks.setdefault("PostToolUse", []).append(HOOK)
        settings.setdefault("env", {})["XDG_CONFIG_HOME"] = "/tmp/frugal-cfg"
        return settings
