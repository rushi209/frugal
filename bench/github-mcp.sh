#!/bin/sh
# GitHub's official MCP server, read-only, issues/PRs/repos toolsets.
# Needs GITHUB_PERSONAL_ACCESS_TOKEN in the environment (e.g. from `gh auth token`).
exec docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN -e GITHUB_READ_ONLY=1 \
  -e GITHUB_TOOLSETS=issues,pull_requests,repos \
  ghcr.io/github/github-mcp-server@sha256:f8ee4dedc7d5c8cb32854ab91cc92a31c55a8a5510708cf8742e9f9427588ca6 stdio
