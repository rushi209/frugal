"""Harbor agents for the frugal A/B: identical Claude Code installs (frugal installed in both),
both started with a --settings file; only FrugalClaudeCode's settings register the hook.
Usage:
  harbor run -a bench.harbor.frugal_agent:FrugalClaudeCode   --ak version=<pin> ...
  harbor run -a bench.harbor.frugal_agent:BaselineClaudeCode --ak version=<pin> ...
Needs bench/harbor/frugal.tgz (npm pack of this repo) next to this file.

Evidence per trial (copied back by Harbor from /logs/agent):
  frugal-hook-calls.log  one line per hook invocation (proves the hook ran)
  frugal-data/frugal/metrics.jsonl  bytes in/out for every output frugal changed
"""
from pathlib import Path
from typing import Any

from harbor.agents.installed.claude_code import ClaudeCode

HERE = Path(__file__).resolve().parent
TGZ = HERE / "frugal.tgz"
HOOK_CMD = "sh -c 'echo call >> /logs/agent/frugal-hook-calls.log; exec frugal hook tool-output'"


class _WithFrugalInstalled(ClaudeCode):
    async def install(self, environment) -> None:
        await super().install(environment)
        await self._upload_agent_owned_file(environment, TGZ, "/tmp/frugal.tgz")
        await self.exec_as_root(
            environment,
            command=(
                "set -e; npm install -g --ignore-scripts /tmp/frugal.tgz >/dev/null 2>&1; "
                "frugal --version; mkdir -p /tmp/frugal-cfg/frugal; "
                "echo '{\"ollama\":{\"enabled\":false}}' > /tmp/frugal-cfg/frugal/config.json; "
                "chmod -R a+rwX /tmp/frugal-cfg"
            ),
        )

    def _variant_settings(self) -> dict[str, Any]:
        return {}

    @property
    def config_source(self):
        # Always a dict (never None) so Harbor passes --settings in both variants.
        base = super().config_source
        settings: dict[str, Any] = dict(base) if isinstance(base, dict) else {}
        for k, v in self._variant_settings().items():
            if k == "hooks":
                hooks = settings.setdefault("hooks", {})
                for event, groups in v.items():
                    hooks.setdefault(event, []).extend(groups)
            elif k == "env":
                settings.setdefault("env", {}).update(v)
            else:
                settings[k] = v
        return settings


class BaselineClaudeCode(_WithFrugalInstalled):
    @staticmethod
    def name() -> str:
        return "baseline-claude-code"


class FrugalClaudeCode(_WithFrugalInstalled):
    @staticmethod
    def name() -> str:
        return "frugal-claude-code"

    def _variant_settings(self) -> dict[str, Any]:
        return {
            "hooks": {
                "PostToolUse": [
                    {"matcher": "mcp__.*|Bash", "hooks": [{"type": "command", "command": HOOK_CMD, "timeout": 30}]}
                ]
            },
            "env": {"XDG_CONFIG_HOME": "/tmp/frugal-cfg", "XDG_DATA_HOME": "/logs/agent/frugal-data"},
        }
